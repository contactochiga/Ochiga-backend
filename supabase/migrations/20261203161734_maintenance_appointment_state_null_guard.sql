alter table public.maintenance_requests drop constraint maintenance_appointment_state_check, add constraint maintenance_appointment_state_check check (
 case when appointment_status is null or appointment_status='cancelled' then scheduled_at is null and scheduled_end_at is null
 when appointment_status in ('proposed','confirmed','rescheduling_requested') then scheduled_at is not null and scheduled_end_at is not null and scheduled_end_at>scheduled_at and assigned_to is not null
 else false end
);
