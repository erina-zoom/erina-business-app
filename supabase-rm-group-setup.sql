-- ERINA BUSINESS: unlimited referral tree, member code and ancestor order access
-- Re-runnable migration. This preserves existing profile rows, orders and parent links.
-- Run once in Supabase SQL Editor (or apply as a Supabase migration).

begin;

create table if not exists public.erina_member_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  member_code char(5),
  display_name text not null default '',
  rank text not null default '',
  member_number text not null default '',
  manager_user_id uuid null references public.erina_member_profiles(user_id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.erina_member_profiles add column if not exists member_code char(5);
alter table public.erina_member_profiles add column if not exists display_name text not null default '';
alter table public.erina_member_profiles add column if not exists rank text not null default '';
alter table public.erina_member_profiles add column if not exists member_number text not null default '';
alter table public.erina_member_profiles add column if not exists manager_user_id uuid null references public.erina_member_profiles(user_id) on delete set null;
alter table public.erina_member_profiles add column if not exists created_at timestamptz not null default now();
alter table public.erina_member_profiles add column if not exists updated_at timestamptz not null default now();

create unique index if not exists erina_member_profiles_member_code_uidx
  on public.erina_member_profiles(member_code);
create index if not exists erina_member_profiles_manager_idx
  on public.erina_member_profiles(manager_user_id);

create or replace function public.create_erina_member_profile_for_user(p_user_id uuid)
returns void language plpgsql security definer set search_path=public,pg_temp
as $$
declare v_code text; v_attempt integer; v_exists boolean;
begin
  if p_user_id is null then return; end if;
  select exists(select 1 from public.erina_member_profiles where user_id=p_user_id) into v_exists;
  if not v_exists then
    for v_attempt in 1..1000 loop
      v_code := (10000 + floor(random()*90000)::integer)::text;
      begin
        insert into public.erina_member_profiles(user_id,member_code) values(p_user_id,v_code);
        return;
      exception when unique_violation then
        if exists(select 1 from public.erina_member_profiles where user_id=p_user_id) then return; end if;
      end;
    end loop;
    raise exception '5桁コードを発行できませんでした。';
  end if;
  if exists(select 1 from public.erina_member_profiles where user_id=p_user_id and nullif(btrim(member_code),'') is null) then
    for v_attempt in 1..1000 loop
      v_code := (10000 + floor(random()*90000)::integer)::text;
      begin
        update public.erina_member_profiles set member_code=v_code,updated_at=now()
        where user_id=p_user_id and nullif(btrim(member_code),'') is null;
        if found then return; end if;
      exception when unique_violation then
        -- Try another unused code.
      end;
    end loop;
    raise exception '5桁コードを発行できませんでした。';
  end if;
end;
$$;

do $$
declare v_user record;
begin
  for v_user in select id from auth.users loop
    perform public.create_erina_member_profile_for_user(v_user.id);
  end loop;
end;
$$;

alter table public.erina_member_profiles alter column member_code set not null;
alter table public.erina_member_profiles drop constraint if exists erina_member_profiles_code_format;
alter table public.erina_member_profiles add constraint erina_member_profiles_code_format check (btrim(member_code) ~ '^[0-9]{5}$');
alter table public.erina_member_profiles drop constraint if exists erina_member_profiles_rank_check;
alter table public.erina_member_profiles add constraint erina_member_profiles_rank_check
  check (rank = '' or rank in ('ホワイト','イエロー','グリーン','アンバー','MIT Jr.','MIT','DM','RM','SM'));
alter table public.erina_member_profiles drop constraint if exists erina_member_profiles_not_own_manager;
alter table public.erina_member_profiles add constraint erina_member_profiles_not_own_manager
  check (manager_user_id is null or manager_user_id <> user_id);

alter table public.erina_member_profiles enable row level security;
drop policy if exists "erina_member_profiles_select_own" on public.erina_member_profiles;
create policy "erina_member_profiles_select_own" on public.erina_member_profiles
  for select to authenticated using (user_id=auth.uid());
grant select on public.erina_member_profiles to authenticated;

create or replace function public.handle_erina_auth_user_created()
returns trigger language plpgsql security definer set search_path=public,pg_temp
as $$
begin
  perform public.create_erina_member_profile_for_user(new.id);
  return new;
end;
$$;
drop trigger if exists on_erina_auth_user_created on auth.users;
create trigger on_erina_auth_user_created after insert on auth.users
  for each row execute function public.handle_erina_auth_user_created();

create or replace function public.get_my_member_profile()
returns jsonb language sql security definer set search_path=public,pg_temp
as $$
  select to_jsonb(p) from public.erina_member_profiles p where p.user_id=auth.uid() limit 1;
$$;

create or replace function public.update_my_member_profile(p_display_name text,p_rank text,p_member_number text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp
as $$
declare v_profile public.erina_member_profiles%rowtype;
begin
  if auth.uid() is null then raise exception 'ログインが必要です。'; end if;
  if coalesce(trim(p_display_name),'')='' or coalesce(trim(p_member_number),'')='' then
    raise exception '氏名・会員番号を入力してください。';
  end if;
  if p_rank not in ('ホワイト','イエロー','グリーン','アンバー','MIT Jr.','MIT','DM','RM','SM') then
    raise exception 'ランクを選択してください。';
  end if;
  update public.erina_member_profiles
  set display_name=trim(p_display_name),rank=p_rank,member_number=trim(p_member_number),updated_at=now()
  where user_id=auth.uid() returning * into v_profile;
  if not found then raise exception '会員プロフィールが見つかりません。'; end if;
  return to_jsonb(v_profile);
end;
$$;

create or replace function public.join_referral_tree(p_referral_code text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp
as $$
declare v_self public.erina_member_profiles%rowtype; v_parent public.erina_member_profiles%rowtype; v_would_cycle boolean;
begin
  if auth.uid() is null then raise exception 'ログインが必要です。'; end if;
  if coalesce(trim(p_referral_code),'') !~ '^[0-9]{5}$' then raise exception '紹介者の5桁コードを入力してください。'; end if;
  perform pg_advisory_xact_lock(731904281);
  select * into v_self from public.erina_member_profiles where user_id=auth.uid() for update;
  if not found or coalesce(v_self.rank,'')='' then
    raise exception '先に氏名・ランク・会員番号を登録してください。';
  end if;
  select * into v_parent from public.erina_member_profiles where btrim(member_code)=trim(p_referral_code) for update;
  if not found or coalesce(v_parent.rank,'')='' then
    raise exception '紹介コードが見つからないか、相手の会員登録が完了していません。';
  end if;
  if v_parent.user_id=auth.uid() then raise exception '自分自身のコードは登録できません。'; end if;
  if v_self.manager_user_id=v_parent.user_id then
    return jsonb_build_object('linked',true,'already_linked',true,'parent_user_id',v_parent.user_id);
  end if;
  with recursive descendants(user_id,visited) as (
    select child.user_id,array[auth.uid(),child.user_id]::uuid[]
    from public.erina_member_profiles child where child.manager_user_id=auth.uid()
    union all
    select child.user_id,d.visited||child.user_id
    from public.erina_member_profiles child join descendants d on child.manager_user_id=d.user_id
    where not child.user_id=any(d.visited)
  )
  select exists(select 1 from descendants where user_id=v_parent.user_id) into v_would_cycle;
  if v_would_cycle then
    raise exception '自分の傘下にいる人を紹介者にはできません。紹介ツリーが循環してしまいます。';
  end if;
  update public.erina_member_profiles set manager_user_id=v_parent.user_id,updated_at=now()
  where user_id=auth.uid();
  return jsonb_build_object('linked',true,'already_linked',false,'parent_user_id',v_parent.user_id,'parent_name',v_parent.display_name,'parent_rank',v_parent.rank);
end;
$$;

-- Keep the old RPC name for older app versions.
create or replace function public.join_rm_group(p_rm_code text)
returns jsonb language sql security definer set search_path=public,pg_temp
as $$ select public.join_referral_tree(p_rm_code); $$;

create or replace function public.leave_referral_tree()
returns boolean language plpgsql security definer set search_path=public,pg_temp
as $$
begin
  if auth.uid() is null then raise exception 'ログインが必要です。'; end if;
  update public.erina_member_profiles set manager_user_id=null,updated_at=now() where user_id=auth.uid();
  return found;
end;
$$;

create or replace function public.leave_rm_group()
returns boolean language sql security definer set search_path=public,pg_temp
as $$ select public.leave_referral_tree(); $$;

create or replace function public.get_my_rm_manager()
returns jsonb language sql security definer set search_path=public,pg_temp
as $$
  select to_jsonb(parent_profile)-'member_code'
  from public.erina_member_profiles member_profile
  join public.erina_member_profiles parent_profile on parent_profile.user_id=member_profile.manager_user_id
  where member_profile.user_id=auth.uid() limit 1;
$$;

drop function if exists public.get_my_rm_group_members();
create function public.get_my_rm_group_members()
returns table(member_user_id uuid,display_name text,member_rank text,member_number text,parent_user_id uuid,manager_name text,depth integer)
language plpgsql security definer set search_path=public,pg_temp
as $$
begin
  if auth.uid() is null or not exists(
    select 1 from public.erina_member_profiles where user_id=auth.uid()
      and coalesce(rank,'')<>'' and coalesce(display_name,'')<>''
  ) then
    raise exception '会員情報を登録してから紹介ツリーを確認してください。';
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
    where not child.user_id=any(d.visited)
  )
  select d.user_id,d.display_name,d.rank,d.member_number,d.manager_user_id,d.parent_name,d.level
  from descendants d order by d.level,d.parent_name,d.display_name;
end;
$$;

create or replace function public.can_rm_read_order(p_order_user_id uuid)
returns boolean language sql security definer set search_path=public,pg_temp
as $$
  with recursive ancestors(ancestor_id,visited) as (
    select p.manager_user_id,array[p_order_user_id,p.manager_user_id]::uuid[]
    from public.erina_member_profiles p
    where p.user_id=p_order_user_id and p.manager_user_id is not null
    union all
    select parent.manager_user_id,a.visited||parent.manager_user_id
    from ancestors a
    join public.erina_member_profiles parent on parent.user_id=a.ancestor_id
    where parent.manager_user_id is not null
      and not parent.manager_user_id=any(a.visited)
  )
  select exists(select 1 from ancestors where ancestor_id=auth.uid());
$$;

revoke all on function public.create_erina_member_profile_for_user(uuid) from public,anon,authenticated;
revoke all on function public.handle_erina_auth_user_created() from public,anon,authenticated;
revoke all on function public.get_my_member_profile() from public,anon;
revoke all on function public.update_my_member_profile(text,text,text) from public,anon;
revoke all on function public.join_referral_tree(text) from public,anon;
revoke all on function public.join_rm_group(text) from public,anon;
revoke all on function public.leave_referral_tree() from public,anon;
revoke all on function public.leave_rm_group() from public,anon;
revoke all on function public.get_my_rm_manager() from public,anon;
revoke all on function public.get_my_rm_group_members() from public,anon;
revoke all on function public.can_rm_read_order(uuid) from public,anon;

grant execute on function public.get_my_member_profile() to authenticated;
grant execute on function public.update_my_member_profile(text,text,text) to authenticated;
grant execute on function public.join_referral_tree(text) to authenticated;
grant execute on function public.join_rm_group(text) to authenticated;
grant execute on function public.leave_referral_tree() to authenticated;
grant execute on function public.leave_rm_group() to authenticated;
grant execute on function public.get_my_rm_manager() to authenticated;
grant execute on function public.get_my_rm_group_members() to authenticated;
grant execute on function public.can_rm_read_order(uuid) to authenticated;

alter table public.orders enable row level security;
drop policy if exists "orders_select_owner_or_rm_group" on public.orders;
create policy "orders_select_owner_or_rm_group" on public.orders
  for select to authenticated
  using (user_id=auth.uid() or public.can_rm_read_order(user_id));
grant select on public.orders to authenticated;

create index if not exists orders_order_date_user_id_idx
  on public.orders(order_date,user_id);

commit;
