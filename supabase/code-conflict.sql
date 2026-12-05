-- Return HTTP 409 for collaboration conflicts instead of a generic server error.
begin;
create or replace function orbit_private.save_collab(p_id uuid,p_board jsonb,p_revision bigint) returns bigint language plpgsql security definer set search_path='' as $$
declare next_revision bigint; caller uuid=auth.uid();
begin
 if caller is null then raise insufficient_privilege;end if;
 update public.orbit_collab_boards b set board=p_board,revision=b.revision+1,updated_at=now()
 where b.id=p_id and b.enabled and b.revision=p_revision
 and (b.owner_id=caller or exists(select 1 from public.orbit_collab_members m where m.owner_id=b.owner_id and m.user_id=caller)) returning b.revision into next_revision;
 if next_revision is null then raise exception 'Board changed or access revoked' using errcode='PT409';end if;
 return next_revision;
end $$;
commit;
