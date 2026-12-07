-- Existing residents remain private by default.
alter table public.community_directory_profiles add column if not exists share_avatar boolean not null default false;
