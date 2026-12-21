begin;

alter table public.dm_threads drop constraint dm_threads_kind_chk;
alter table public.dm_threads add constraint dm_threads_kind_chk
  check (kind in ('direct','group','maintenance'));

-- Separate from generic direct-pair uniqueness: the same resident and technician
-- may have several jobs. Only one current acceptance per job is possible.
create table public.maintenance_communication_bindings (
  assignment_id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.maintenance_requests(id) on delete cascade,
  estate_id uuid not null,
  home_id uuid not null,
  resident_id uuid not null,
  technician_id uuid not null,
  accepted_at timestamptz not null default clock_timestamp(),
  revoked_at timestamptz,
  thread_id uuid unique references public.dm_threads(id) on delete set null,
  opened_at timestamptz,
  constraint maintenance_communication_distinct_participants check (resident_id <> technician_id)
);
create unique index maintenance_communication_one_current
  on public.maintenance_communication_bindings(request_id) where revoked_at is null;
alter table public.maintenance_communication_bindings enable row level security;
revoke all on public.maintenance_communication_bindings from public, anon, authenticated, service_role;
grant select on public.maintenance_communication_bindings to service_role;
create policy maintenance_communication_backend_read on public.maintenance_communication_bindings
  for select to service_role using (true);

-- Keep past bindings for history. Any change of party/scope or departure from
-- the active job states makes the current binding unusable, even if the same
-- technician is later assigned again. Trigger invocation is not an API grant.
create function public.revoke_maintenance_communication_binding()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.assigned_to is distinct from new.assigned_to
     or old.resident_id is distinct from new.resident_id
     or old.estate_id is distinct from new.estate_id
     or old.home_id is distinct from new.home_id
     or coalesce(new.status::text, '') not in ('accepted','in_progress','blocked','overdue') then
    update public.maintenance_communication_bindings
       set revoked_at = clock_timestamp()
     where request_id = old.id and revoked_at is null;
  end if;
  return new;
end;
$$;
revoke all on function public.revoke_maintenance_communication_binding() from public, anon, authenticated, service_role;
create trigger revoke_maintenance_communication_after_job_update
  after update of assigned_to, resident_id, estate_id, home_id, status on public.maintenance_requests
  for each row execute function public.revoke_maintenance_communication_binding();

-- Only a verified backend caller may use these routines. All actor and scope
-- arguments must come from authenticated application context, never client body.
-- Row locking serializes acceptance/open against reassignment and closure.
create function public.accept_maintenance_communication_binding(
  p_request uuid, p_estate uuid, p_home uuid, p_technician uuid
) returns uuid language plpgsql security definer set search_path = '' as $$
declare job public.maintenance_requests%rowtype; accepted_id uuid;
begin
  select * into job from public.maintenance_requests where id=p_request and estate_id=p_estate and home_id=p_home for update;
  if not found or job.assigned_to::text is distinct from p_technician::text or job.resident_id is null
     or job.resident_id=p_technician or coalesce(job.status::text,'') not in ('accepted','in_progress','blocked','overdue')
     or not exists (select 1 from public.homes where id=p_home and estate_id=p_estate)
     or not exists (select 1 from public.users where id=job.resident_id and account_status='active')
     or not exists (select 1 from public.users where id::text=job.assigned_to::text and account_status='active')
     or not exists (select 1 from public.estate_memberships where
       user_id=p_technician and estate_id=p_estate and status='active' and role::text in
       ('owner','admin','manager','estate_admin','facility_manager','maintenance_operator'))
     or not exists (select 1 from public.home_memberships where user_id=job.resident_id and home_id=p_home and status='active')
  then return null; end if;
  insert into public.maintenance_communication_bindings(request_id,estate_id,home_id,resident_id,technician_id)
    values(p_request,p_estate,p_home,job.resident_id,p_technician)
    on conflict (request_id) where revoked_at is null do nothing
    returning assignment_id into accepted_id;
  if accepted_id is null then
    select b.assignment_id into accepted_id from public.maintenance_communication_bindings b
      where b.request_id=p_request and b.estate_id=p_estate and b.home_id=p_home and b.resident_id=job.resident_id
        and b.technician_id=p_technician and b.revoked_at is null;
  end if;
  return accepted_id;
end;
$$;
revoke all on function public.accept_maintenance_communication_binding(uuid,uuid,uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.accept_maintenance_communication_binding(uuid,uuid,uuid,uuid) to service_role;

create function public.open_maintenance_communication_thread(
  p_assignment uuid, p_request uuid, p_estate uuid, p_home uuid, p_actor uuid
) returns uuid language plpgsql security definer set search_path = '' as $$
declare job public.maintenance_requests%rowtype; binding public.maintenance_communication_bindings%rowtype; new_thread uuid;
begin
  select * into job from public.maintenance_requests where id=p_request and estate_id=p_estate and home_id=p_home for update;
  if not found or coalesce(job.status::text,'') not in ('accepted','in_progress','blocked','overdue') then return null; end if;
  select * into binding from public.maintenance_communication_bindings
    where assignment_id=p_assignment and request_id=p_request and estate_id=p_estate and home_id=p_home
      and resident_id=job.resident_id and technician_id::text=job.assigned_to::text and revoked_at is null;
  if not found or p_actor is null or p_actor not in (binding.resident_id,binding.technician_id)
     or not exists (select 1 from public.home_memberships where user_id=binding.resident_id and home_id=p_home and status='active')
     or not exists (select 1 from public.homes where id=p_home and estate_id=p_estate)
     or not exists (select 1 from public.users where id=job.resident_id and account_status='active')
     or not exists (select 1 from public.users where id::text=job.assigned_to::text and account_status='active')
     or not exists (select 1 from public.estate_memberships where
       user_id=binding.technician_id and estate_id=p_estate and status='active' and role::text in
       ('owner','admin','manager','estate_admin','facility_manager','maintenance_operator'))
  then return null; end if;
  if binding.thread_id is not null then
    if exists (select 1 from public.dm_threads where id=binding.thread_id and is_archived=false) then return binding.thread_id; end if;
    return null;
  end if;
  -- A deleted thread is a tombstone, not a reason to silently recreate history.
  if binding.opened_at is not null then return null; end if;
  insert into public.dm_threads(estate_id,home_id,scope,kind,user_a_id,user_b_id,created_by,title)
    values(p_estate,p_home,'home','maintenance',binding.resident_id,binding.technician_id,p_actor,left(btrim(job.title),100))
    returning id into new_thread;
  insert into public.dm_thread_members(thread_id,estate_id,home_id,user_id,role,is_active)
    values(new_thread,p_estate,p_home,binding.resident_id,'member',true),
          (new_thread,p_estate,p_home,binding.technician_id,'member',true);
  update public.maintenance_communication_bindings set thread_id=new_thread, opened_at=clock_timestamp() where assignment_id=p_assignment;
  return new_thread;
end;
$$;
revoke all on function public.open_maintenance_communication_thread(uuid,uuid,uuid,uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.open_maintenance_communication_thread(uuid,uuid,uuid,uuid,uuid) to service_role;
commit;
