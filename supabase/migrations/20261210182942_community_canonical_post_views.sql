create table if not exists public.community_post_views (
 post_id uuid not null references public.community_posts(id) on delete cascade,
 user_id uuid not null references public.users(id) on delete cascade,
 estate_id uuid not null,
 viewed_at timestamptz not null default now(),
 primary key (post_id,user_id)
);
alter table public.community_post_views enable row level security;
revoke all on public.community_post_views from public, anon, authenticated;
grant select, insert, update, delete on public.community_post_views to service_role;
create index if not exists idx_community_post_views_estate on public.community_post_views(estate_id,post_id);
notify pgrst, 'reload schema';
