begin;
-- Dormant, service-only lookup. Exact scope + live generation/epoch/account
-- and membership are rechecked; never a generic token directory.
create function public.lookup_production_voice_delivery_seats(a uuid,e uuid,h uuid,s text,preferred uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare result jsonb;
begin
 if not public.production_voice_scope_current(a,e,h,s) then return '[]'::jsonb;end if;
 select coalesce(jsonb_agg(x.seat),'[]'::jsonb) into result from (
 select jsonb_build_object('session',jsonb_build_object('actorId',v.actor_id,'estateId',v.estate_id,'homeId',v.home_id,
 'installationId',v.installation_id,'surface',v.surface,'sessionId',v.session_id,'expires',(extract(epoch from v.expires_at)*1000)::bigint),
 'keyDigest',i.key_digest,'tokenDigest',t.token_digest,'envelope',t.envelope) seat
 from public.production_voice_sessions v
 join public.production_voice_installations i on i.installation_id=v.installation_id and i.session_id=v.session_id and i.actor_id=v.actor_id
 and i.estate_id=v.estate_id and i.home_id=v.home_id and i.surface=v.surface and i.revoked_at is null
 join public.production_voice_encrypted_tokens t on t.installation_id=i.installation_id and t.session_id=i.session_id and t.actor_id=i.actor_id
 and t.estate_id=i.estate_id and t.home_id=i.home_id and t.surface=i.surface and t.token_digest=i.token_digest
 join public.production_voice_app_attest_keys k on k.installation_id=i.installation_id and k.actor_id=i.actor_id and k.key_digest=i.attestation_digest
 join public.production_voice_encrypted_receipts r on r.key_digest=k.key_digest and r.installation_id=i.installation_id
 and r.actor_id=i.actor_id and r.estate_id=i.estate_id and r.home_id=i.home_id and r.surface=i.surface and r.receipt_digest=k.receipt_digest
 where v.actor_id=a and v.estate_id=e and v.home_id=h and v.surface=s and v.revoked_at is null
 and v.expires_at>clock_timestamp() and v.authority_epoch=public.production_voice_actor_epoch(v.actor_id)
 and (preferred is null or v.installation_id=preferred)
 order by v.installation_id limit 2
 ) x;
 return result;
end $$;

-- One durable transport attempt per server-generated ringing call. The
-- owner of the runtime must independently verify active ringing + exact
-- handoff before and after this claim. No token/handoff material stored here.
create table public.production_voice_delivery_claims(
 call_id uuid primary key, thread_id uuid not null, caller_id uuid not null, recipient_id uuid not null,
 estate_id uuid not null,home_id uuid not null,installation_id uuid not null,session_id uuid not null,
 token_digest text not null check(token_digest~'^[a-f0-9]{64}$'),
 maintenance_request_id uuid,assignment_id uuid,
 claimed_at timestamptz not null default clock_timestamp(),expires_at timestamptz not null,
 check(caller_id<>recipient_id),check((maintenance_request_id is null)=(assignment_id is null)),
 check(expires_at>claimed_at and expires_at<=claimed_at+interval '30 seconds')
);
alter table public.production_voice_delivery_claims enable row level security;
revoke all on public.production_voice_delivery_claims from public,anon,authenticated,service_role;

create function public.claim_production_voice_delivery(p jsonb,k text,t text,c uuid,th uuid,caller uuid,deadline timestamptz,job uuid,assignment uuid)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare s public.production_voice_sessions%rowtype; inserted boolean;
begin
 s:=public.production_voice_attest_session(p);
 if s.session_id is null or caller=s.actor_id or deadline<=clock_timestamp() or deadline>clock_timestamp()+interval '30 seconds'
 or (job is null)<>(assignment is null) then return false; end if;
 perform 1 from public.users where id=caller and account_status='active' for share;
 if not found then return false;end if;
 perform 1 from public.dm_threads d where d.id=th and d.estate_id=s.estate_id and d.home_id=s.home_id and d.is_archived=false
 and ((d.user_a_id=caller and d.user_b_id=s.actor_id) or (d.user_b_id=caller and d.user_a_id=s.actor_id))
 and d.kind=case when job is null then 'direct' else 'maintenance' end for share;
 if not found then return false;end if;
 if job is not null then
   perform 1 from public.maintenance_requests j join public.maintenance_communication_bindings b on b.request_id=j.id
   where j.id=job and b.assignment_id=assignment and b.thread_id=th and b.estate_id=s.estate_id and b.home_id=s.home_id
   and j.estate_id=s.estate_id and j.home_id=s.home_id and b.revoked_at is null and b.opened_at is not null
   and j.status::text in ('accepted','in_progress','blocked','overdue')
   and j.resident_id=b.resident_id and j.assigned_to::text=b.technician_id::text
   and ((b.resident_id=s.actor_id and b.technician_id=caller) or (b.technician_id=s.actor_id and b.resident_id=caller))
   for share of j,b;
   if not found then return false;end if;
 end if;
 perform 1 from public.production_voice_installations i join public.production_voice_encrypted_tokens x using(installation_id)
 where i.installation_id=s.installation_id and i.session_id=s.session_id and i.actor_id=s.actor_id and i.estate_id=s.estate_id and i.home_id=s.home_id
 and i.surface=s.surface and i.revoked_at is null and i.key_digest=k and i.token_digest=t
 and x.session_id=s.session_id and x.actor_id=s.actor_id and x.estate_id=s.estate_id and x.home_id=s.home_id and x.surface=s.surface and x.token_digest=t for share of i,x;
 if not found then return false;end if;
 insert into public.production_voice_delivery_claims(call_id,thread_id,caller_id,recipient_id,estate_id,home_id,installation_id,session_id,
 token_digest,maintenance_request_id,assignment_id,expires_at)
 values(c,th,caller,s.actor_id,s.estate_id,s.home_id,s.installation_id,s.session_id,t,job,assignment,deadline)
 on conflict do nothing returning true into inserted;
 return coalesce(inserted,false);
 exception when check_violation or not_null_violation then return false;
end $$;

-- APNs 410 applies to one exact token/session, never to another rotated
-- token, install, or actor. Trigger deletes only matching encrypted token.
create function public.invalidate_production_voice_delivery_token(p jsonb,k text,t text)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare s public.production_voice_sessions%rowtype; changed boolean;
begin
 s:=public.production_voice_attest_session(p);
 if s.session_id is null then return false;end if;
 update public.production_voice_installations set revoked_at=clock_timestamp()
 where installation_id=s.installation_id and session_id=s.session_id and actor_id=s.actor_id and estate_id=s.estate_id and home_id=s.home_id
 and surface=s.surface and key_digest=k and token_digest=t and revoked_at is null returning true into changed;
 return coalesce(changed,false);
end $$;
revoke all on function public.lookup_production_voice_delivery_seats(uuid,uuid,uuid,text,uuid),
 public.claim_production_voice_delivery(jsonb,text,text,uuid,uuid,uuid,timestamptz,uuid,uuid),
 public.invalidate_production_voice_delivery_token(jsonb,text,text) from public,anon,authenticated,service_role;
grant execute on function public.lookup_production_voice_delivery_seats(uuid,uuid,uuid,text,uuid),
 public.claim_production_voice_delivery(jsonb,text,text,uuid,uuid,uuid,timestamptz,uuid,uuid),
 public.invalidate_production_voice_delivery_token(jsonb,text,text) to service_role;
commit;
