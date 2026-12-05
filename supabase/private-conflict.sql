-- Preserve workspace CAS and ownership checks; report conflicts as HTTP 409.
begin;
create or replace function public.orbit_save_workspace(p_workspace jsonb, p_expected_revision bigint)
returns bigint language plpgsql security definer set search_path = '' as $$
declare owner_id uuid := auth.uid(); next_revision bigint;
begin
 if owner_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
 if p_expected_revision = 0 then
  insert into public.orbit_workspaces(user_id, workspace) values(owner_id,p_workspace)
   on conflict (user_id) do nothing returning revision into next_revision;
 else
  update public.orbit_workspaces set workspace=p_workspace, revision=revision+1, updated_at=now()
   where user_id=owner_id and revision=p_expected_revision returning revision into next_revision;
 end if;
 if next_revision is null then raise exception 'Workspace changed on another device' using errcode = 'PT409'; end if;
 return next_revision;
end;
$$;
commit;
