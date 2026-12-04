begin;
-- Preserve original visit data before clearing obsolete appointment state.
-- No open or in-progress requests are modified.
with stale as (
 select id, estate_id, status, scheduled_at, scheduled_end_at, appointment_status
 from public.maintenance_requests
 where status in ('completed','resolved','verified','closed','cancelled','canceled')
 and (scheduled_at is not null or scheduled_end_at is not null or appointment_status in ('proposed','confirmed','rescheduling_requested'))
 for update
), recorded as (
 insert into public.maintenance_request_timeline
 (maintenance_request_id, estate_id, actor_id, action, from_status, to_status, note, metadata)
 select id, estate_id, null, 'maintenance_appointment_retired', status, status,
 'Obsolete appointment retired during historical reconciliation.',
 jsonb_build_object('retired_visit',jsonb_build_object('scheduled_at',scheduled_at,'scheduled_end_at',scheduled_end_at,'appointment_status',appointment_status,'reason','terminal_request_reconciliation'))
 from stale returning maintenance_request_id
)
update public.maintenance_requests m
 set scheduled_at=null, scheduled_end_at=null, appointment_status='cancelled', updated_at=now()
 from recorded r where m.id=r.maintenance_request_id;
alter table public.maintenance_requests add constraint maintenance_terminal_no_active_appointment check (
 status not in ('completed','resolved','verified','closed','cancelled','canceled')
 or (scheduled_at is null and scheduled_end_at is null and (appointment_status is null or appointment_status='cancelled'))
);
commit;
