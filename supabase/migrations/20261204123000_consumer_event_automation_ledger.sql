-- Additive event occurrence ledger support; no event execution is activated.
alter table public.consumer_automation_runs drop constraint if exists consumer_automation_runs_source_check;
alter table public.consumer_automation_runs add constraint consumer_automation_runs_source_check check (source in ('scheduled','manual_test','event'));
-- Durable queue: captures a matching rule at publication time, not retrospectively.
-- Only future canonical maintenance events are captured; worker is gated.
create table if not exists public.consumer_automation_event_queue (
  automation_id uuid not null references public.consumer_automations(id) on delete cascade,
  event_id uuid not null references public.ochiga_intelligence_events(id) on delete cascade,
  estate_id uuid not null references public.estates(id) on delete cascade,
  home_id uuid not null references public.homes(id) on delete cascade,
  rule_updated_at timestamptz not null,
  created_at timestamptz not null default now(),
  status text not null default 'queued' check (status in ('queued','claimed','finished','skipped','review_required')),
  claimed_at timestamptz,
  finished_at timestamptz,
  reason text,
  primary key(automation_id,event_id)
);
alter table public.consumer_automation_event_queue enable row level security;
revoke all on public.consumer_automation_event_queue from public, anon, authenticated;
grant select, insert, update on public.consumer_automation_event_queue to service_role;
create index if not exists consumer_automation_event_queue_pending_idx on public.consumer_automation_event_queue(created_at) where status='queued';

-- Transactionally capture only canonical maintenance events. No historical replay.
-- Worker and creation API are independently disabled by default.
create or replace function public.enqueue_consumer_automation_event() returns trigger
language plpgsql security invoker set search_path=public as $$
begin
  if new.estate_id is null or new.home_id is null
    or new.source_table is distinct from 'maintenance_requests'
    or new.source_event_id is null
    or new.event_type not in ('maintenance.created','maintenance.completed')
    or new.metadata->>'canonical_envelope' is distinct from 'true'
    or new.metadata->>'automation_origin' is distinct from 'false'
  then return new; end if;
  insert into public.consumer_automation_event_queue(automation_id,event_id,estate_id,home_id,rule_updated_at)
  select a.id,new.id,new.estate_id,new.home_id,a.updated_at
  from public.consumer_automations a
  where a.surface='consumer' and a.enabled=true and a.estate_id=new.estate_id and a.home_id=new.home_id
    and a.trigger->>'type'='event' and a.trigger->>'event_type'=new.event_type
    and a.updated_at <= new.occurred_at
  on conflict (automation_id,event_id) do nothing;
  return new;
end;
$$;
revoke execute on function public.enqueue_consumer_automation_event() from public, anon, authenticated;
drop trigger if exists consumer_automation_event_enqueue on public.ochiga_intelligence_events;
create trigger consumer_automation_event_enqueue after insert on public.ochiga_intelligence_events
for each row execute function public.enqueue_consumer_automation_event();
