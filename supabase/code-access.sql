-- Code credentials never leave the server except the owner's explicitly revealed code.
begin;
create schema if not exists orbit_private;
revoke all on schema orbit_private from public,anon;
grant usage on schema orbit_private to authenticated,service_role;
create table public.orbit_access_codes (
 user_id uuid primary key references auth.users(id) on delete cascade,
 code_hash text unique not null,
 prefix text unique not null check(prefix ~ '^[0-9]{4}$'),
 code_cipher text not null,
 created_at timestamptz not null default now()
);
alter table public.orbit_access_codes enable row level security;
revoke all on public.orbit_access_codes from public,anon,authenticated;
grant all on public.orbit_access_codes to service_role;
create table public.orbit_code_limits(key text primary key, hits integer not null, resets_at timestamptz not null);
alter table public.orbit_code_limits enable row level security;
revoke all on public.orbit_code_limits from public,anon,authenticated;
grant all on public.orbit_code_limits to service_role;
create function public.orbit_code_rate(p_key text,p_limit integer,p_seconds integer) returns boolean language plpgsql security invoker set search_path='' as $$
declare n integer;
begin
 delete from public.orbit_code_limits where resets_at < now()-interval '1 day';
 insert into public.orbit_code_limits as r values(p_key,1,now()+make_interval(secs=>p_seconds))
 on conflict(key) do update set hits=case when r.resets_at<=now() then 1 else r.hits+1 end,
 resets_at=case when r.resets_at<=now() then now()+make_interval(secs=>p_seconds) else r.resets_at end returning hits into n;
 return n<=p_limit;
end $$;
revoke all on function public.orbit_code_rate(text,integer,integer) from public,anon,authenticated;
grant execute on function public.orbit_code_rate(text,integer,integer) to service_role;
create table public.orbit_collab_members (
 owner_id uuid not null references auth.users(id) on delete cascade,
 user_id uuid not null references auth.users(id) on delete cascade,
 primary key(owner_id,user_id)
);
create index orbit_collab_members_user on public.orbit_collab_members(user_id,owner_id);
alter table public.orbit_collab_members enable row level security;
revoke all on public.orbit_collab_members from public,anon,authenticated;
grant select on public.orbit_collab_members to authenticated;
grant all on public.orbit_collab_members to service_role;
create policy "Read own memberships" on public.orbit_collab_members for select to authenticated using(user_id=(select auth.uid()));
create table public.orbit_collab_boards (
 id uuid primary key default gen_random_uuid(),
 owner_id uuid not null references auth.users(id) on delete cascade,
 source_id text not null,
 enabled boolean not null default false,
 board jsonb not null,
 revision bigint not null default 1,
 updated_at timestamptz not null default now(),
 unique(owner_id,source_id),
 constraint collab_size check(octet_length(board::text)<=10485760),
 constraint collab_shape check(coalesce(jsonb_typeof(board)='object' and jsonb_typeof(board->'nodes')='array' and jsonb_typeof(board->'edges')='array' and jsonb_typeof(board->'name')='string' and jsonb_array_length(board->'nodes')<=1000,false))
);
alter table public.orbit_collab_boards enable row level security;
revoke all on public.orbit_collab_boards from public,anon,authenticated;
grant select on public.orbit_collab_boards to authenticated;
grant all on public.orbit_collab_boards to service_role;
create policy "Read owned or joined boards" on public.orbit_collab_boards for select to authenticated using(owner_id=(select auth.uid()) or enabled and exists(select 1 from public.orbit_collab_members m where m.owner_id=orbit_collab_boards.owner_id and m.user_id=(select auth.uid())));
-- Definer implementation stays outside the exposed schema; the public wrapper is invoker.
create function orbit_private.save_collab(p_id uuid,p_board jsonb,p_revision bigint) returns bigint language plpgsql security definer set search_path='' as $$
declare next_revision bigint; caller uuid=auth.uid();
begin
 if caller is null then raise insufficient_privilege;end if;
 update public.orbit_collab_boards b set board=p_board,revision=b.revision+1,updated_at=now()
 where b.id=p_id and b.enabled and b.revision=p_revision
 and (b.owner_id=caller or exists(select 1 from public.orbit_collab_members m where m.owner_id=b.owner_id and m.user_id=caller)) returning b.revision into next_revision;
 if next_revision is null then raise exception 'Board changed or access revoked' using errcode='40001';end if;
 return next_revision;
end $$;
revoke all on function orbit_private.save_collab(uuid,jsonb,bigint) from public,anon;
grant execute on function orbit_private.save_collab(uuid,jsonb,bigint) to authenticated;
create function public.orbit_save_collab(p_id uuid,p_board jsonb,p_revision bigint) returns bigint language sql security invoker set search_path='' as $$select orbit_private.save_collab(p_id,p_board,p_revision)$$;
revoke all on function public.orbit_save_collab(uuid,jsonb,bigint) from public,anon;
grant execute on function public.orbit_save_collab(uuid,jsonb,bigint) to authenticated;
insert into storage.buckets(id,name,public,file_size_limit) values('orbit-collab-files','orbit-collab-files',false,20971520);
create policy "Read joined board files" on storage.objects for select to authenticated using(bucket_id='orbit-collab-files' and exists(select 1 from public.orbit_collab_boards b where b.id::text=(storage.foldername(name))[1] and (b.owner_id=(select auth.uid()) or b.enabled and exists(select 1 from public.orbit_collab_members m where m.owner_id=b.owner_id and m.user_id=(select auth.uid())))));
create policy "Upload joined board files" on storage.objects for insert to authenticated with check(bucket_id='orbit-collab-files' and exists(select 1 from public.orbit_collab_boards b where b.id::text=(storage.foldername(name))[1] and (b.owner_id=(select auth.uid()) or b.enabled and exists(select 1 from public.orbit_collab_members m where m.owner_id=b.owner_id and m.user_id=(select auth.uid())))));
-- Existing legacy shared records and policies remain unchanged.
commit;
