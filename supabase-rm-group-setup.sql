-- ERINA BUSINESS: member codes, profile setup and RM group sharing
-- Run this full setup in Supabase SQL Editor. It can be run again after updates to refresh the policies and functions.

create table if not exists public.erina_member_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  member_code char(5) not null unique,
  display_name text not null default '',
  rank text not null default '',
  member_number text not null default '',
  manager_user_id uuid null references public.erina_member_profiles(user_id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint erina_member_profiles_code_format check (member_code ~ '^[0-9]{5}$'),
  constraint erina_member_profiles_rank_check check (
    rank = '' or rank in ('ホワイト','イエロー','グリーン','アンバー','MIT Jr.','MIT','DM','RM')
  ),
  constraint erina_member_profiles_not_own_manager check (
    manager_user_id is null or manager_user_id <> user_id
  )
);

alter table public.erina_member_profiles
  drop constraint if exists erina_member_profiles_rank_check;
alter table public.erina_member_profiles
  add constraint erina_member_profiles_rank_check
  check (rank = '' or rank in ('ホワイト','イエロー','グリーン','アンバー','MIT Jr.','MIT','DM','RM','SM'));

create index if not exists erina_member_profiles_manager_idx
  on public.erina_member_profiles(manager_user_id);

alter table public.erina_member_profiles enable row level security;

drop policy if exists "erina_member_profiles_select_own" on public.erina_member_profiles;
create policy "erina_member_profiles_select_own"
  on public.erina_member_profiles
  for select to authenticated
  using (user_id = auth.uid());

grant select on public.erina_member_profiles to authenticated;

-- Allocate a unique five-digit code to every existing and future account.
create or replace function public.create_erina_member_profile_for_user(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_code text;
  v_attempt integer;
begin
  if p_user_id is null then return; end if;
  if exists (select 1 from public.erina_member_profiles where user_id = p_user_id) then return; end if;

  for v_attempt in 1..500 loop
    v_code := lpad((10000 + floor(random() * 90000)::integer)::text, 5, '0');
    begin
      insert into public.erina_member_profiles(user_id, member_code)
      values (p_user_id, v_code)
      on conflict (user_id) do nothing;
      return;
    exception when unique_violation then
      if exists (select 1 from public.erina_member_profiles where user_id = p_user_id) then return; end if;
    end;
  end loop;
  raise exception '5桁コードを発行できませんでした。もう一度お試しください。';
end;
$$;

create or replace function public.handle_erina_auth_user_created()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.create_erina_member_profile_for_user(new.id);
  return new;
end;
$$;

drop trigger if exists on_erina_auth_user_created on auth.users;
create trigger on_erina_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_erina_auth_user_created();

-- Backfill accounts that already existed before this SQL was installed.
do $$
declare
  v_user record;
begin
  for v_user in select id from auth.users loop
    perform public.create_erina_member_profile_for_user(v_user.id);
  end loop;
end;
$$;

create or replace function public.get_my_member_profile()
returns jsonb
language sql
security definer
set search_path = public
as $$
  select to_jsonb(p)
  from public.erina_member_profiles p
  where p.user_id = auth.uid()
  limit 1;
$$;

create or replace function public.update_my_member_profile(
  p_display_name text,p_rank text,p_member_number text
)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare
  v_profile public.erina_member_profiles%rowtype;
  v_parent_rank text;
  v_has_children boolean;
begin
  if auth.uid() is null then raise exception 'ログインが必要です。'; end if;
  select * into v_profile from public.erina_member_profiles where user_id=auth.uid() for update;
  if not found then raise exception '会員プロフィールが見つかりません。'; end if;
  if coalesce(trim(p_display_name),'')='' or coalesce(trim(p_member_number),'')='' then raise exception '氏名・会員番号を入力してください。'; end if;
  if p_rank not in ('ホワイト','イエロー','グリーン','アンバー','MIT Jr.','MIT','DM','RM','SM') then raise exception 'ランクを選択してください。'; end if;
  v_has_children:=exists(select 1 from public.erina_member_profiles where manager_user_id=auth.uid());
  if v_has_children and p_rank<>v_profile.rank then raise exception '傘下メンバーが所属しているため、ランクを変更できません。'; end if;
  v_parent_rank:=null;
  if v_profile.manager_user_id is not null then
    select rank into v_parent_rank from public.erina_member_profiles where user_id=v_profile.manager_user_id;
  end if;
  if p_rank='SM' and v_profile.manager_user_id is not null then
    raise exception 'SMは最上位ランクです。上位グループには所属できません。';
  elsif p_rank='RM' and v_profile.manager_user_id is not null and v_parent_rank<>'SM' then
    raise exception 'RMが所属できる上位グループはSMのみです。';
  elsif p_rank not in ('RM','SM') and v_profile.manager_user_id is not null and v_parent_rank<>'RM' then
    raise exception 'RMグループに所属してから会員ランクを登録してください。';
  end if;
  update public.erina_member_profiles
  set display_name=trim(p_display_name),rank=p_rank,member_number=trim(p_member_number),updated_at=now()
  where user_id=auth.uid() returning * into v_profile;
  return to_jsonb(v_profile);
end;
$$;

create or replace function public.join_rm_group(p_rm_code text)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare
  v_profile public.erina_member_profiles%rowtype;
  v_target public.erina_member_profiles%rowtype;
begin
  if auth.uid() is null then raise exception 'ログインが必要です。'; end if;
  if coalesce(trim(p_rm_code),'') !~ '^[0-9]{5}$' then raise exception '5桁コードを入力してください。'; end if;

  select * into v_profile
  from public.erina_member_profiles
  where user_id=auth.uid()
  for update;
  if not found then raise exception '自分の会員プロフィールを先に登録してください。'; end if;
  if v_profile.rank='' then raise exception '先に自分の会員ランクを登録してください。'; end if;

  select * into v_target
  from public.erina_member_profiles
  where trim(member_code)=trim(p_rm_code)
  for update;
  if not found then raise exception 'コードが見つかりません。'; end if;
  if v_target.user_id=auth.uid() then raise exception '自分自身のグループには参加できません。'; end if;

  -- SM can add multiple RM accounts. Each RM remains the parent of their own team.
  if v_profile.rank='SM' then
    if v_target.rank<>'RM' then
      raise exception 'SMにはRM本人の5桁コードを入力してください。';
    end if;
    if v_target.manager_user_id is not null and v_target.manager_user_id<>auth.uid() then
      raise exception 'このRMは既に別のSMの管理対象です。';
    end if;
    update public.erina_member_profiles
    set manager_user_id=auth.uid(),updated_at=now()
    where user_id=v_target.user_id;
    return jsonb_build_object(
      'joined',true,
      'added_rm_user_id',v_target.user_id,
      'manager_user_id',auth.uid(),
      'manager_rank','SM'
    );
  end if;

  -- An RM joins one SM. Other ranks join one RM.
  if v_profile.rank='RM' and v_target.rank<>'SM' then
    raise exception 'RMはSMの5桁コードを入力してください。';
  elsif v_profile.rank not in ('RM','SM') and v_target.rank<>'RM' then
    raise exception 'RM以外のランクはRMの5桁コードを入力してください。';
  end if;

  if v_profile.manager_user_id is not null and v_profile.manager_user_id<>v_target.user_id then
    raise exception '既に別のグループに所属しています。先に現在のグループを退出してください。';
  end if;
  update public.erina_member_profiles
  set manager_user_id=v_target.user_id,updated_at=now()
  where user_id=auth.uid();
  return jsonb_build_object(
    'joined',true,
    'manager_user_id',v_target.user_id,
    'manager_rank',v_target.rank
  );
end;
$$;

create or replace function public.leave_rm_group()
returns boolean language plpgsql security definer set search_path=public
as $$
declare v_profile public.erina_member_profiles%rowtype;
begin
  if auth.uid() is null then raise exception 'ログインが必要です。'; end if;
  select * into v_profile from public.erina_member_profiles where user_id=auth.uid() for update;
  if not found then raise exception '会員プロフィールが見つかりません。'; end if;
  if exists(select 1 from public.erina_member_profiles where manager_user_id=auth.uid()) then
    raise exception '傘下メンバーがいるため退出できません。先に傘下メンバーを別のグループへ移動してください。';
  end if;
  if v_profile.rank='SM' then raise exception 'SMは最上位ランクのため、上位グループから退出する必要はありません。'; end if;
  update public.erina_member_profiles set manager_user_id=null,updated_at=now() where user_id=auth.uid();
  return true;
end;
$$;

create or replace function public.get_my_rm_manager()
returns jsonb
language sql
security definer
set search_path = public
as $$
  select to_jsonb(manager_profile) - 'member_code'
  from public.erina_member_profiles member_profile
  join public.erina_member_profiles manager_profile
    on manager_profile.user_id = member_profile.manager_user_id
  where member_profile.user_id = auth.uid()
  limit 1;
$$;

drop function if exists public.get_my_rm_group_members();
create function public.get_my_rm_group_members()
returns table(member_user_id uuid,display_name text,member_rank text,member_number text,parent_user_id uuid,manager_name text,depth integer)
language plpgsql security definer set search_path=public
as $$
begin
  if auth.uid() is null or not exists(select 1 from public.erina_member_profiles where user_id=auth.uid() and rank in ('RM','SM')) then
    raise exception 'RMまたはSMアカウントのみグループ情報を確認できます.';
  end if;
  return query
  with recursive descendants as (
    select child.user_id,child.manager_user_id,child.display_name,child.rank,child.member_number,
      parent.display_name as parent_name,1 as level,array[auth.uid(),child.user_id]::uuid[] as visited
    from public.erina_member_profiles child
    join public.erina_member_profiles parent on parent.user_id=child.manager_user_id
    where child.manager_user_id=auth.uid()
    union all
    select child.user_id,child.manager_user_id,child.display_name,child.rank,child.member_number,
      parent.display_name as parent_name,d.level+1,d.visited||child.user_id
    from public.erina_member_profiles child
    join descendants d on child.manager_user_id=d.user_id
    join public.erina_member_profiles parent on parent.user_id=child.manager_user_id
    where d.level<2 and not child.user_id=any(d.visited)
  )
  select d.user_id,d.display_name,d.rank,d.member_number,d.manager_user_id,d.parent_name,d.level
  from descendants d order by d.level,d.parent_name,d.display_name;
end;
$$;

-- This SECURITY DEFINER predicate lets the orders RLS policy check membership
-- without exposing other users' profile rows through the profile table itself.
create or replace function public.can_rm_read_order(p_order_user_id uuid)
returns boolean language sql security definer set search_path=public
as $$
  with recursive ancestors(manager_user_id,depth) as (
    select p.manager_user_id,1 from public.erina_member_profiles p
    where p.user_id=p_order_user_id and p.manager_user_id is not null
    union all
    select parent.manager_user_id,a.depth+1
    from ancestors a join public.erina_member_profiles parent on parent.user_id=a.manager_user_id
    where parent.manager_user_id is not null and a.depth<2
  )
  select exists(
    select 1 from ancestors a
    join public.erina_member_profiles manager_profile on manager_profile.user_id=a.manager_user_id
    where manager_profile.user_id=auth.uid()
      and ((manager_profile.rank='RM' and a.depth=1) or (manager_profile.rank='SM' and a.depth<=2))
  );
$$;

grant execute on function public.get_my_member_profile() to authenticated;
grant execute on function public.update_my_member_profile(text,text,text) to authenticated;
grant execute on function public.join_rm_group(text) to authenticated;
grant execute on function public.leave_rm_group() to authenticated;
grant execute on function public.get_my_rm_manager() to authenticated;
grant execute on function public.get_my_rm_group_members() to authenticated;
grant execute on function public.can_rm_read_order(uuid) to authenticated;

-- SM can register multiple RMs; each RM remains over their own single group.
-- A regular member belongs to only one RM, and an RM can belong to at most one SM.
-- Existing owner-only orders policies remain. This adds read-only access for the
-- RM that the member explicitly joined. Inserts/updates/deletes remain owner-only.
alter table public.orders enable row level security;
drop policy if exists "orders_select_owner_or_rm_group" on public.orders;
create policy "orders_select_owner_or_rm_group"
  on public.orders
  for select to authenticated
  using (user_id = auth.uid() or public.can_rm_read_order(user_id));

grant select on public.orders to authenticated;
