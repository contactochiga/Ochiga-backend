begin;
create table public.user_system_preferences (
  user_id uuid primary key references public.users(id) on delete cascade,
  temperature_unit text not null default 'celsius' check (temperature_unit in ('celsius','fahrenheit')),
  measurement_units text not null default 'metric' check (measurement_units in ('metric','imperial')),
  language text not null default 'device' check (language in ('device','en')),
  voice_enabled boolean not null default true,
  updated_at timestamptz not null default now()
);
alter table public.user_system_preferences enable row level security;
revoke all on public.user_system_preferences from anon, authenticated;
grant select, insert, update, delete on public.user_system_preferences to service_role;
commit;
