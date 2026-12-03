create extension if not exists btree_gist with schema extensions;
alter table public.maintenance_requests
add column scheduled_at timestamptz,
add column scheduled_end_at timestamptz,
add column appointment_status text,
add constraint maintenance_appointment_state_check check (
 (appointment_status is null and scheduled_at is null and scheduled_end_at is null)
 or (appointment_status = 'cancelled' and scheduled_at is null and scheduled_end_at is null)
 or (appointment_status in ('proposed','confirmed','rescheduling_requested') and scheduled_at is not null and scheduled_end_at is not null and scheduled_end_at > scheduled_at and assigned_to is not null)
),
add constraint maintenance_appointment_status_values check (appointment_status is null or appointment_status in ('proposed','confirmed','rescheduling_requested','cancelled'));
set local search_path = public, extensions, pg_catalog;
alter table public.maintenance_requests add constraint maintenance_professional_no_overlap exclude using gist (assigned_to with =, tstzrange(scheduled_at,scheduled_end_at,'[)') with &&) where (appointment_status in ('proposed','confirmed') and status not in ('completed','resolved','verified','closed','cancelled','canceled'));
comment on column public.maintenance_requests.appointment_status is 'Independent appointment lifecycle; resident confirmation is authorized by backend.';
