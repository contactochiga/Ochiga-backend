begin;
-- Read/send route checks are not sufficient when reassignment can happen
-- between authorization and INSERT. Use the same job lock as open/accept.
create or replace function public.guard_maintenance_message_insert()
returns trigger language plpgsql set search_path = '' as $$
declare
  t public.dm_threads%rowtype;
  b public.maintenance_communication_bindings%rowtype;
  job public.maintenance_requests%rowtype;
  terminal boolean;
begin
  select * into t from public.dm_threads where id=new.thread_id;
  if not found or t.kind <> 'maintenance' then return new; end if;
  -- Terminal rows can only originate from the separate privileged RPC.
  -- Direct PostgREST INSERT by service_role remains text-only.
  terminal := new.message_type='system_call' and current_user='postgres'
    and new.sender_id is null and new.metadata->'call'->>'kind'='voice'
    and new.metadata->'call'->>'mode'='standard'
    and new.metadata->'call'->>'outcome' in ('missed','cancelled','declined','accepted','interrupted');
  if current_user not in ('service_role','postgres') or t.is_archived is distinct from false
     or new.estate_id is distinct from t.estate_id or new.home_id is distinct from t.home_id
     or (terminal is not true and (new.sender_id is null or new.sender_id not in (t.user_a_id,t.user_b_id)
       or new.message_type is distinct from 'text' or new.metadata is distinct from '{}'::jsonb))
     or new.body is null or char_length(btrim(new.body)) not between 1 and 2000 then
    raise exception 'Job message is no longer authorized' using errcode='42501';
  end if;
  select * into b from public.maintenance_communication_bindings where thread_id=t.id;
  if not found then raise exception 'Job message is no longer authorized' using errcode='42501'; end if;
  select * into job from public.maintenance_requests
    where id=b.request_id and estate_id=t.estate_id and home_id=t.home_id for update;
  if not found or coalesce(job.status::text,'') not in ('accepted','in_progress','blocked','overdue') then
    raise exception 'Job message is no longer authorized' using errcode='42501';
  end if;
  -- Re-read after acquiring the same lock as reassignment. Initial SELECT can
  -- observe the prior binding if a writer is still committing.
  select * into b from public.maintenance_communication_bindings
    where thread_id=t.id and request_id=job.id and estate_id=t.estate_id and home_id=t.home_id
      and resident_id=job.resident_id and resident_id=t.user_a_id
      and technician_id::text=job.assigned_to::text and technician_id=t.user_b_id and revoked_at is null;
  if not found
     or not exists(select 1 from public.users where id=b.resident_id and account_status='active')
     or not exists(select 1 from public.users where id=b.technician_id and account_status='active')
     or not exists(select 1 from public.home_memberships where home_id=t.home_id and user_id=b.resident_id and status='active')
     or not exists(select 1 from public.estate_memberships where estate_id=t.estate_id and user_id=b.technician_id and status='active'
       and role::text in ('owner','admin','manager','estate_admin','facility_manager','maintenance_operator'))
     or not exists(select 1 from public.dm_thread_members where thread_id=t.id and estate_id=t.estate_id and home_id=t.home_id
       and user_id=b.resident_id and is_active=true)
     or not exists(select 1 from public.dm_thread_members where thread_id=t.id and estate_id=t.estate_id and home_id=t.home_id
       and user_id=b.technician_id and is_active=true)
     or exists(select 1 from public.dm_thread_members where thread_id=t.id and user_id=new.sender_id
       and (muted_until>now() or is_active=false)) then
    raise exception 'Job message is no longer authorized' using errcode='42501';
  end if;
  if terminal is true and (
       new.metadata->'call'->>'maintenanceRequestId' is distinct from b.request_id::text
       or new.metadata->'call'->>'assignmentId' is distinct from b.assignment_id::text
       or coalesce(new.metadata->'call'->>'callerId','') not in (b.resident_id::text,b.technician_id::text)
     ) then raise exception 'Job call history is no longer authorized' using errcode='42501'; end if;
  return new;
end;
$$;
-- Existing trigger is retained (CREATE OR REPLACE preserves identity).
revoke all on function public.guard_maintenance_message_insert() from public, anon, authenticated;

create function public.append_maintenance_voice_terminal_history(
  p_id uuid,p_thread uuid,p_estate uuid,p_home uuid,p_request uuid,p_assignment uuid,
  p_operator uuid,p_resident uuid,p_caller uuid,p_outcome text,p_ended_at timestamptz,p_duration_seconds int
) returns boolean language plpgsql security definer set search_path='' as $$
declare label text; inserted uuid; locked_job public.maintenance_requests%rowtype; active_count int; call_meta jsonb;
begin
  label := case p_outcome when 'missed' then 'Missed voice call' when 'cancelled' then 'Voice call cancelled'
    when 'declined' then 'Voice call declined' when 'accepted' then 'Voice call answered'
    when 'interrupted' then 'Voice call interrupted' end;
  if label is null or p_id is null or p_ended_at is null or p_operator is null or p_resident is null or p_operator=p_resident
     or p_caller is null or p_caller not in (p_operator,p_resident)
     or p_ended_at>pg_catalog.now()+interval '30 seconds' or p_ended_at<pg_catalog.now()-interval '15 minutes'
     or (p_duration_seconds is not null and (p_duration_seconds not between 0 and 300 or p_outcome not in ('accepted','interrupted'))) then return false; end if;
  select * into locked_job from public.maintenance_requests where id=p_request and estate_id=p_estate and home_id=p_home for update;
  if not found or locked_job.resident_id is distinct from p_resident or locked_job.assigned_to::text is distinct from p_operator::text
    or coalesce(locked_job.status::text,'') not in ('accepted','in_progress','blocked','overdue') then return false; end if;
  perform 1 from public.maintenance_communication_bindings where assignment_id=p_assignment and request_id=p_request
    and thread_id=p_thread and estate_id=p_estate and home_id=p_home and resident_id=p_resident and technician_id=p_operator
    and revoked_at is null and opened_at is not null and accepted_at<=p_ended_at and opened_at<=p_ended_at for share;
  if not found then return false; end if;
  perform 1 from public.dm_threads where id=p_thread and estate_id=p_estate and home_id=p_home and kind='maintenance'
    and is_archived=false and user_a_id=p_resident and user_b_id=p_operator for update;
  if not found then return false; end if;
  perform 1 from public.homes where id=p_home and estate_id=p_estate for update;
  if not found then return false; end if;
  select count(*) into active_count from (select id from public.users where id in (p_resident,p_operator)
    and account_status='active' for share) scoped;
  if active_count<>2 then return false; end if;
  select count(*) into active_count from (select user_id from public.dm_thread_members where thread_id=p_thread and is_active=true for share) scoped;
  if active_count<>2 or (select count(distinct user_id) from public.dm_thread_members where thread_id=p_thread and estate_id=p_estate
    and home_id=p_home and is_active=true and user_id in (p_operator,p_resident))<>2 then return false; end if;
  select count(*) into active_count from (select user_id from public.estate_memberships where estate_id=p_estate
    and status='active' and user_id in (p_operator,p_resident) and (user_id=p_resident or lower(role::text) in ('owner','admin','manager','estate_admin','facility_manager','maintenance_operator'))
    and (permissions->'support.read') is distinct from 'false'::jsonb and (permissions->'community.read') is distinct from 'false'::jsonb
    and (permissions->'community.write') is distinct from 'false'::jsonb for share) scoped;
  if active_count<>2 then return false; end if;
  perform 1 from public.home_memberships where home_id=p_home and user_id=p_resident and status='active'
    and lower(role::text) in ('owner','admin','resident','member') and (permissions->'support.read') is distinct from 'false'::jsonb
    and (permissions->'community.read') is distinct from 'false'::jsonb and (permissions->'community.write') is distinct from 'false'::jsonb for share;
  if not found or exists(select 1 from public.home_memberships where home_id=p_home and user_id=p_operator) then return false; end if;
  call_meta:=pg_catalog.jsonb_build_object('kind','voice','mode','standard','callerId',p_caller,'outcome',p_outcome,
    'endedAt',p_ended_at,'maintenanceRequestId',p_request,'assignmentId',p_assignment);
  if p_duration_seconds is not null then call_meta:=call_meta||pg_catalog.jsonb_build_object('durationSeconds',p_duration_seconds); end if;
  insert into public.dm_messages(id,thread_id,estate_id,home_id,sender_id,body,message_type,metadata,created_at,updated_at)
    values(p_id,p_thread,p_estate,p_home,null,label,'system_call',pg_catalog.jsonb_build_object('call',call_meta),p_ended_at,p_ended_at)
    on conflict(id) do nothing returning id into inserted;
  if inserted is null then return false; end if;
  update public.dm_threads set last_message_at=greatest(last_message_at,p_ended_at),updated_at=greatest(updated_at,p_ended_at) where id=p_thread;
  return true;
end;
$$;
revoke all on function public.append_maintenance_voice_terminal_history(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,timestamptz,int) from public,anon,authenticated,service_role;
grant execute on function public.append_maintenance_voice_terminal_history(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,timestamptz,int) to service_role;
commit;
