create table if not exists public.community_events (
 id uuid primary key default gen_random_uuid(),
 estate_id uuid not null references public.estates(id),
 created_by uuid not null references public.users(id),
 title text not null check(char_length(title) between 1 and 160),
 description text not null default '',
 location text not null check(char_length(location) between 1 and 240),
 starts_at timestamptz not null,
 ends_at timestamptz not null,
 status text not null default 'published' check(status in ('published','cancelled')),
 created_at timestamptz not null default now(),
 check(ends_at > starts_at)
);
create index if not exists community_events_scope_start on public.community_events(estate_id,starts_at);
create table if not exists public.community_event_rsvps (
 event_id uuid not null references public.community_events(id) on delete cascade,
 user_id uuid not null references public.users(id),
 response text not null check(response in ('going','not_going')),
 updated_at timestamptz not null default now(),
 primary key(event_id,user_id)
);
create table if not exists public.community_directory_profiles (
 estate_id uuid not null references public.estates(id),
 user_id uuid not null references public.users(id),
 display_name text not null check(char_length(display_name) between 1 and 80),
 visible boolean not null default false,
 updated_at timestamptz not null default now(),
 primary key(estate_id,user_id)
);
alter table public.community_events enable row level security;
alter table public.community_event_rsvps enable row level security;
alter table public.community_directory_profiles enable row level security;
revoke all on public.community_events,public.community_event_rsvps,public.community_directory_profiles from anon,authenticated;

grant select,insert,update,delete on public.community_events,public.community_event_rsvps,public.community_directory_profiles to service_role;
