-- ERINA BUSINESS: member codes, profile setup and RM group sharing
-- Run this file once in Supabase SQL Editor before using the RM sharing UI.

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
  p_display_name text,
  p_rank text,
  p_member_number text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.erina_member_profiles%rowtype;
begin
  if auth.uid() is null then raise exception 'ログインが必要です。'; end if;
  select * into v_profile
  from public.erina_member_profiles
  where user_id = auth.uid()
  for update;
  if not found then raise exception '会員プロフィールが見つかりません。'; end if;

  if coalesce(trim(p_display_name), '') = '' or coalesce(trim(p_member_number), '') = '' then
    raise exception '氏名・会員番号を入力してください。';
  end if;
  if p_rank not in ('ホワイト','イエロー','グリーン','アンバー','MIT Jr.','MIT','DM','RM') then
    raise exception 'ランクを選択してください。';
  end if;
  if p_rank = 'RM' and v_profile.manager_user_id is not null then
    raise exception '他のRMグループに所属中のため、RMには変更できません。先にグループを退出してください。';
  end if;
  if p_rank <> 'RM' and exists (
    select 1 from public.erina_member_profiles where manager_user_id = auth.uid()
  ) then
    raise exception 'グループメンバーが所属しているため、RMランクを変更できません。';
  end if;

  update public.erina_member_profiles
  set display_name = trim(p_display_name),
      rank = p_rank,
      member_number = trim(p_member_number),
      updated_at = now()
  where user_id = auth.uid()
  returning * into v_profile;

  return to_jsonb(v_profile);
end;
$$;

create or replace function public.join_rm_group(p_rm_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.erina_member_profiles%rowtype;
  v_rm_user_id uuid;
begin
  if auth.uid() is null then raise exception 'ログインが必要です。'; end if;
  if coalesce(trim(p_rm_code), '') !~ '^[0-9]{5}$' then
    raise exception 'RMの5桁コードを入力してください。';
  end if;

  select * into v_profile
  from public.erina_member_profiles
  where user_id = auth.uid()
  for update;
  if not found then raise exception '自分の会員プロフィールを先に登録してください。'; end if;
  if v_profile.rank = 'RM' then
    raise exception 'RMランクのアカウントは他のRMグループに参加できません。';
  end if;

  select user_id into v_rm_user_id
  from public.erina_member_profiles
  where trim(member_code) = trim(p_rm_code) and rank = 'RM'
  limit 1;
  if v_rm_user_id is null then raise exception 'コードが見つからないか、RMとして登録されていません。'; end if;
  if v_rm_user_id = auth.uid() then raise exception '自分自身のグループには参加できません。'; end if;
  if v_profile.manager_user_id is not null and v_profile.manager_user_id <> v_rm_user_id then
    raise exception '既に別のRMグループに所属しています。先に退出してください。';
  end if;

  update public.erina_member_profiles
  set manager_user_id = v_rm_user_id, updated_at = now()
  where user_id = auth.uid();
  return jsonb_build_object('joined', true, 'manager_user_id', v_rm_user_id);
end;
$$;

create or replace function public.leave_rm_group()
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then raise exception 'ログインが必要です。'; end if;
  update public.erina_member_profiles
  set manager_user_id = null, updated_at = now()
  where user_id = auth.uid() and rank <> 'RM';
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

create or replace function public.get_my_rm_group_members()
returns table (
  member_user_id uuid,
  display_name text,
  member_rank text,
  member_number text
)
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or not exists (
    select 1 from public.erina_member_profiles
    where user_id = auth.uid() and rank = 'RM'
  ) then
    raise exception 'RMアカウントのみグループ情報を確認できます。';
  end if;

  return query
  select p.user_id, p.display_name, p.rank, p.member_number
  from public.erina_member_profiles p
  where p.manager_user_id = auth.uid()
  order by p.display_name;
end;
$$;

-- This SECURITY DEFINER predicate lets the orders RLS policy check membership
-- without exposing other users' profile rows through the profile table itself.
create or replace function public.can_rm_read_order(p_order_user_id uuid)
returns boolean
language sql
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.erina_member_profiles member_profile
    join public.erina_member_profiles manager_profile
      on manager_profile.user_id = member_profile.manager_user_id
    where member_profile.user_id = p_order_user_id
      and manager_profile.user_id = auth.uid()
      and manager_profile.rank = 'RM'
  );
$$;

grant execute on function public.get_my_member_profile() to authenticated;
grant execute on function public.update_my_member_profile(text,text,text) to authenticated;
grant execute on function public.join_rm_group(text) to authenticated;
grant execute on function public.leave_rm_group() to authenticated;
grant execute on function public.get_my_rm_manager() to authenticated;
grant execute on function public.get_my_rm_group_members() to authenticated;
grant execute on function public.can_rm_read_order(uuid) to authenticated;

-- Existing owner-only orders policies remain. This adds read-only access for the
-- RM that the member explicitly joined. Inserts/updates/deletes remain owner-only.
alter table public.orders enable row level security;
drop policy if exists "orders_select_owner_or_rm_group" on public.orders;
create policy "orders_select_owner_or_rm_group"
  on public.orders
  for select to authenticated
  using (user_id = auth.uid() or public.can_rm_read_order(user_id));

grant select on public.orders to authenticated;
