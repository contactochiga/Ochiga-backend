-- Standard authorized voice. Keep the pilot RPC/lane unchanged. No media or raw signaling is persisted.
create or replace function public.append_verified_thread_voice_history_v1(
  p_id uuid, p_thread uuid, p_estate uuid, p_home uuid,
  p_operator uuid, p_resident uuid, p_caller uuid, p_outcome text, p_ended_at timestamptz
) returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare label text; inserted uuid; active_count integer;
begin
  label := case p_outcome
    when 'missed' then 'Missed voice call'
    when 'cancelled' then 'Voice call cancelled'
    when 'declined' then 'Voice call declined'
    when 'accepted' then 'Voice call answered'
    when 'interrupted' then 'Voice call interrupted'
  end;
  if label is null or p_id is null or p_ended_at is null or p_operator is null
    or p_resident is null or p_operator = p_resident or p_ended_at > pg_catalog.now() + interval '30 seconds' or p_ended_at < pg_catalog.now() - interval '15 minutes' or p_caller is null or p_caller not in (p_operator, p_resident) then return false; end if;

  perform 1 from public.dm_threads t
  where t.id = p_thread and t.estate_id = p_estate and t.home_id = p_home
    and t.kind = 'direct' and t.is_archived = false
    and ((t.user_a_id = p_operator and t.user_b_id = p_resident)
      or (t.user_b_id = p_operator and t.user_a_id = p_resident))
  for update;
  if not found then return false; end if;

  select count(*) into active_count from (
    select user_id from public.dm_thread_members
    where thread_id = p_thread and is_active = true
    for share
  ) active;
  if active_count <> 2 or (
    select count(distinct user_id) from public.dm_thread_members
    where thread_id = p_thread and estate_id = p_estate and home_id = p_home
      and is_active = true and user_id in (p_operator, p_resident)
  ) <> 2 then return false; end if;

  -- Hold the exact canonical home and membership rows through the write.
  -- The home FK also prevents a concurrent new household member from
  -- appearing between the exclusion check and the terminal commit.
  perform 1 from public.homes h where h.id = p_home and h.estate_id = p_estate for update;
  if not found then return false; end if;

  select count(*) into active_count from (
    select em.user_id from public.estate_memberships em
    where em.estate_id = p_estate and em.status = 'active'
      and em.user_id in (p_operator,p_resident)
      and (em.user_id = p_resident or pg_catalog.lower(em.role::text) in ('estate_admin','facility_manager','owner','manager'))
      and (em.permissions -> 'community.read') is distinct from 'false'::jsonb
      and (em.permissions -> 'community.write') is distinct from 'false'::jsonb
    for share
  ) scoped_estate;
  if active_count <> 2 then return false; end if;

  perform 1 from public.home_memberships hm where hm.home_id = p_home and hm.user_id = p_resident
    and hm.status = 'active' and pg_catalog.lower(hm.role::text) in ('owner','admin','resident','member')
    and (hm.permissions -> 'community.read') is distinct from 'false'::jsonb
    and (hm.permissions -> 'community.write') is distinct from 'false'::jsonb
    for share;
  if not found or exists (select 1 from public.home_memberships where home_id = p_home and user_id = p_operator) then
    return false;
  end if;

  insert into public.dm_messages (id, thread_id, estate_id, home_id, sender_id, body, message_type, metadata, created_at, updated_at)
  values (p_id, p_thread, p_estate, p_home, null, label, 'system_call',
    pg_catalog.jsonb_build_object('call', pg_catalog.jsonb_build_object(
      'kind', 'voice', 'mode', 'standard', 'callerId', p_caller, 'outcome', p_outcome, 'endedAt', p_ended_at)),
    p_ended_at, p_ended_at)
  on conflict (id) do nothing returning id into inserted;
  if inserted is null then return false; end if;

  update public.dm_threads set last_message_at = greatest(last_message_at, p_ended_at),
    updated_at = greatest(updated_at, p_ended_at)
    where id = p_thread;
  if p_outcome = 'missed' then
    -- In-app only: no push/outbox or broad realtime room. Route using the
    -- same exact home-bound DM target used by normal message notifications.
    insert into public.notifications
      (user_id, estate_id, home_id, title, message, type, payload,
        delivery_channel, notification_key, source_type, source_id, destination,
        target, actionability, attention_eligible, queue_eligible, acknowledgement_required)
    -- The Facility operator has no resident home context; its private inbox
    -- lists estate notifications (null row home). Keep the canonical home
    -- in the exact DM route payload, never as broad notification audience.
    values (case when p_caller = p_operator then p_resident else p_operator end,
      p_estate, case when p_caller = p_operator then p_home else null end, 'Missed voice call', 'Open the conversation to see the call.', 'message',
      pg_catalog.jsonb_build_object('kind', 'chat.dm', 'thread_id', p_thread, 'threadId', p_thread,
        'message_id', p_id, 'messageId', p_id, 'estate_id', p_estate, 'home_id', p_home,
        'delivery_channel', 'in_app', 'push_ready', false),
      'in_app', 'thread-voice:v1:' || p_id::text, 'message', p_thread::text, 'page',
      pg_catalog.jsonb_build_object('target_type', 'message', 'target_id', p_thread, 'open_as', 'page', 'action', 'inspect'),
      'informational', false, false, false);
  end if;
  return true;
end;
$$;
revoke all on function public.append_verified_thread_voice_history_v1(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,timestamptz) from public, anon, authenticated;
grant execute on function public.append_verified_thread_voice_history_v1(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,timestamptz) to service_role;
