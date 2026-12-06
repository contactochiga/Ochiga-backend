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
revoke all on public.user_system_preferences from public, anon, authenticated;
grant select, insert, update, delete on public.user_system_preferences to service_role;
create function public.patch_user_system_preferences(p_user_id uuid, p_patch jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $preferences$
declare saved public.user_system_preferences;
begin
  if p_user_id is null or p_patch is null or jsonb_typeof(p_patch) <> 'object' or p_patch = '{}'::jsonb then
    raise exception 'Invalid preference patch';
  end if;
  if exists (select 1 from jsonb_object_keys(p_patch) as k(key) where key not in ('temperature_unit','measurement_units','language','voice_enabled')) then
    raise exception 'Unsupported preference';
  end if;
  if (p_patch ? 'temperature_unit' and (jsonb_typeof(p_patch->'temperature_unit') <> 'string' or p_patch->>'temperature_unit' not in ('celsius','fahrenheit')))
  or (p_patch ? 'measurement_units' and (jsonb_typeof(p_patch->'measurement_units') <> 'string' or p_patch->>'measurement_units' not in ('metric','imperial')))
  or (p_patch ? 'language' and (jsonb_typeof(p_patch->'language') <> 'string' or p_patch->>'language' not in ('device','en')))
  or (p_patch ? 'voice_enabled' and jsonb_typeof(p_patch->'voice_enabled') <> 'boolean') then
    raise exception 'Invalid preference value';
  end if;
  insert into public.user_system_preferences as current_row(user_id,temperature_unit,measurement_units,language,voice_enabled)
  values(p_user_id,coalesce(p_patch->>'temperature_unit','celsius'),coalesce(p_patch->>'measurement_units','metric'),coalesce(p_patch->>'language','device'),coalesce((p_patch->>'voice_enabled')::boolean,true))
  on conflict(user_id) do update set
    temperature_unit=case when p_patch ? 'temperature_unit' then excluded.temperature_unit else current_row.temperature_unit end,
    measurement_units=case when p_patch ? 'measurement_units' then excluded.measurement_units else current_row.measurement_units end,
    language=case when p_patch ? 'language' then excluded.language else current_row.language end,
    voice_enabled=case when p_patch ? 'voice_enabled' then excluded.voice_enabled else current_row.voice_enabled end,
    updated_at=now()
  returning * into saved;
  return jsonb_build_object('temperature_unit',saved.temperature_unit,'measurement_units',saved.measurement_units,'language',saved.language,'voice_enabled',saved.voice_enabled);
end;
$preferences$;
revoke all on function public.patch_user_system_preferences(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.patch_user_system_preferences(uuid,jsonb) to service_role;
commit;
