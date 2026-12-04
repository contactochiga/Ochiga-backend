-- Additive event occurrence ledger support; no event execution is activated.
alter table public.consumer_automation_runs drop constraint if exists consumer_automation_runs_source_check;
alter table public.consumer_automation_runs add constraint consumer_automation_runs_source_check check (source in ('scheduled','manual_test','event'));
-- Durable queue: captures a matching rule at publication time, not retrospectively.
-- No trigger is installed yet; activation requires verified publishers and worker.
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
revoke all on public.consumer_automation_event_queue from anon, authenticated;
create index if not exists consumer_automation_event_queue_pending_idx on public.consumer_automation_event_queue(created_at) where status='queued';
