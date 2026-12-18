-- Additive, server-only; v1 continues to handle historical/unknown duration.
create function public.append_verified_thread_voice_history_v2(
  p_id uuid, p_thread uuid, p_estate uuid, p_home uuid, p_operator uuid,
  p_resident uuid, p_caller uuid, p_outcome text, p_ended_at timestamptz, p_duration_seconds integer
) returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if p_duration_seconds is null or p_duration_seconds not between 0 and 300
    or p_outcome is null or p_outcome not in ('accepted','interrupted') then return false; end if;
  if not public.append_verified_thread_voice_history_v1(
    p_id,p_thread,p_estate,p_home,p_operator,p_resident,p_caller,p_outcome,p_ended_at
  ) then return false; end if;
  update public.dm_messages
    set metadata = pg_catalog.jsonb_set(metadata, '{call,durationSeconds}', pg_catalog.to_jsonb(p_duration_seconds))
    where id = p_id and thread_id = p_thread and estate_id = p_estate and home_id = p_home;
  -- Enforce atomic append + duration; do not leave a misleading legacy row
  -- if an unexpected permission/policy denies the update.
  if not found then raise exception 'verified voice duration could not be appended'; end if;
  return true;
end;
$$;
revoke all on function public.append_verified_thread_voice_history_v2(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,timestamptz,integer) from public, anon, authenticated;
grant execute on function public.append_verified_thread_voice_history_v2(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,timestamptz,integer) to service_role;
