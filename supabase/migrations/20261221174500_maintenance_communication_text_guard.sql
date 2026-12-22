begin;
-- Read/send route checks are not sufficient when reassignment can happen
-- between authorization and INSERT. Use the same job lock as open/accept.
create function public.guard_maintenance_message_insert()
returns trigger language plpgsql set search_path = '' as $$
declare
  t public.dm_threads%rowtype;
  b public.maintenance_communication_bindings%rowtype;
  job public.maintenance_requests%rowtype;
begin
  select * into t from public.dm_threads where id=new.thread_id;
  if not found or t.kind <> 'maintenance' then return new; end if;
  if current_user not in ('service_role','postgres') or t.is_archived is distinct from false
     or new.estate_id is distinct from t.estate_id or new.home_id is distinct from t.home_id
     or new.sender_id is null or new.sender_id not in (t.user_a_id,t.user_b_id)
     or new.message_type is distinct from 'text' or new.metadata is distinct from '{}'::jsonb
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
  return new;
end;
$$;
-- The trigger keeps the invoking role (not SECURITY DEFINER).
revoke all on function public.guard_maintenance_message_insert() from public, anon, authenticated;
create trigger guard_maintenance_message_insert
  before insert on public.dm_messages for each row
  execute function public.guard_maintenance_message_insert();
commit;
