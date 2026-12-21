-- Dormant. No trigger, worker, delivery, native token or rollout change.
create table public.private_missed_voice_alert_outbox (
  call_id uuid primary key references public.dm_messages(id) on delete cascade,
  thread_id uuid not null, estate_id uuid not null, home_id uuid not null,
  recipient_id uuid not null, installation_id uuid not null, generation_id uuid not null,
  expires_at timestamptz not null,
  claimed_at timestamptz,
  claim_id uuid,
  outcome text check (outcome in ('accepted','rejected','unknown','suppressed')),
  check ((claim_id is null) = (claimed_at is null)),
  check (outcome is null or claim_id is not null)
);
alter table public.private_missed_voice_alert_outbox enable row level security;
revoke all on table public.private_missed_voice_alert_outbox from public, anon, authenticated, service_role;

-- Trusted service must already verify pinned ordinary APNs installation,
-- current per-thread authority and Messages policy. Recheck the canonical
-- committed recipient receipt here. Never ingest token or payload.
create function public.queue_private_missed_voice_alert(
  p_call uuid,p_thread uuid,p_estate uuid,p_home uuid,p_recipient uuid,p_install uuid,p_generation uuid,p_generation_expires timestamptz
) returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare inserted boolean;
begin
  insert into public.private_missed_voice_alert_outbox
    (call_id,thread_id,estate_id,home_id,recipient_id,installation_id,generation_id,expires_at)
  select p_call,p_thread,p_estate,p_home,p_recipient,p_install,p_generation,
    least(p_generation_expires,m.created_at+ interval '60 seconds')
  from public.dm_messages m
  join public.dm_threads t on t.id=m.thread_id and t.estate_id=p_estate and t.home_id=p_home
  where m.id=p_call and m.thread_id=p_thread and m.estate_id=p_estate and m.home_id=p_home
    and m.sender_id is null and m.message_type='system_call'
    and m.metadata->'call'->>'mode'='standard' and m.metadata->'call'->>'kind'='voice'
    and m.metadata->'call'->>'outcome'='missed'
    and t.kind='direct' and t.is_archived is false
    and ((t.user_a_id=p_recipient and t.user_b_id::text=m.metadata->'call'->>'callerId')
      or (t.user_b_id=p_recipient and t.user_a_id::text=m.metadata->'call'->>'callerId'))
    and p_generation_expires>clock_timestamp()
    and m.created_at<=clock_timestamp() and m.created_at>clock_timestamp()-interval '60 seconds'
    and exists (select 1 from public.notifications n where n.notification_key='thread-voice:v1:'||p_call::text
       and n.user_id=p_recipient and n.estate_id=p_estate and n.home_id=p_home
       and n.source_id=p_thread::text and n.payload->>'message_id'=p_call::text)
    and exists (select 1 from public.dm_thread_members d where d.thread_id=p_thread and d.estate_id=p_estate
       and d.home_id=p_home and d.user_id=p_recipient and d.is_active is true)
  on conflict (call_id) do nothing
  returning true into inserted;
  return coalesce(inserted,false);
end $$;

-- At most one delivery attempt, even after restart/crash. Unknown provider
-- acceptance is never replayed. Caller must recheck authority, policy, pinned
-- installation and exact live generation before this call AND before send.
create function public.claim_private_missed_voice_alert(
  p_call uuid,p_thread uuid,p_estate uuid,p_home uuid,p_recipient uuid,p_install uuid,p_generation uuid,p_claim uuid
) returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare claimed boolean;
begin
  update public.private_missed_voice_alert_outbox q set claim_id=p_claim,claimed_at=clock_timestamp()
  where q.call_id=p_call and q.thread_id=p_thread and q.estate_id=p_estate and q.home_id=p_home
    and q.recipient_id=p_recipient and q.installation_id=p_install and q.generation_id=p_generation
    and p_claim is not null and q.claim_id is null and q.expires_at>clock_timestamp()
    and exists (select 1 from public.dm_thread_members d where d.thread_id=p_thread and d.estate_id=p_estate
      and d.home_id=p_home and d.user_id=p_recipient and d.is_active is true)
    and exists (select 1 from public.dm_threads t where t.id=p_thread and t.estate_id=p_estate
      and t.home_id=p_home and t.kind='direct' and t.is_archived is false)
    and exists (select 1 from public.notifications n where n.notification_key='thread-voice:v1:'||p_call::text
      and n.user_id=p_recipient and n.estate_id=p_estate and n.home_id=p_home and n.source_id=p_thread::text)
  returning true into claimed;
  return coalesce(claimed,false);
end $$;

create function public.finish_private_missed_voice_alert(p_call uuid,p_claim uuid,p_outcome text)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare finished boolean;
begin
  if p_outcome is null or p_outcome not in ('accepted','rejected','unknown','suppressed') then return false; end if;
  update public.private_missed_voice_alert_outbox set outcome=p_outcome
  where call_id=p_call and claim_id=p_claim and outcome is null
  returning true into finished;
  return coalesce(finished,false);
end $$;

revoke all on function public.queue_private_missed_voice_alert(uuid,uuid,uuid,uuid,uuid,uuid,uuid,timestamptz) from public, anon, authenticated;
revoke all on function public.claim_private_missed_voice_alert(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid) from public, anon, authenticated;
revoke all on function public.finish_private_missed_voice_alert(uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.queue_private_missed_voice_alert(uuid,uuid,uuid,uuid,uuid,uuid,uuid,timestamptz) to service_role;
grant execute on function public.claim_private_missed_voice_alert(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid) to service_role;
grant execute on function public.finish_private_missed_voice_alert(uuid,uuid,text) to service_role;


-- For an eventual worker; never removes an eligible/retryable record.
create index private_missed_voice_alert_outbox_expiry on public.private_missed_voice_alert_outbox(expires_at);
create function public.prune_private_missed_voice_alert_outbox() returns integer
language plpgsql security definer set search_path=pg_catalog as $$
declare pruned integer;
begin
  delete from public.private_missed_voice_alert_outbox q where q.call_id in
    (select call_id from public.private_missed_voice_alert_outbox
      where expires_at<clock_timestamp()-interval '24 hours'
      order by expires_at limit 1000 for update skip locked);
  get diagnostics pruned = row_count;
  return pruned;
end $$;
revoke all on function public.prune_private_missed_voice_alert_outbox() from public, anon, authenticated;
grant execute on function public.prune_private_missed_voice_alert_outbox() to service_role;
