begin;
create table public.production_voice_delivery_leases(
 session_id uuid primary key references public.production_voice_sessions,
 installation_id uuid not null, key_digest text not null check(key_digest~'^[a-f0-9]{64}$'),
 spki text not null check(length(spki)<=160), attested_key_digest text not null check(attested_key_digest~'^[a-f0-9]{64}$'),
 renew_digest text not null unique check(renew_digest~'^[a-f0-9]{64}$'),
 revoke_digest text not null unique check(revoke_digest~'^[a-f0-9]{64}$'),
 expires_at timestamptz not null, receipt_expires_at timestamptz not null, revoked_at timestamptz, renewed_at timestamptz not null default clock_timestamp(),
 check(expires_at>renewed_at and expires_at<=renewed_at+interval '24 hours')
);
alter table public.production_voice_delivery_leases enable row level security;
revoke all on public.production_voice_delivery_leases from public,anon,authenticated,service_role;

create function public.issue_production_voice_delivery_lease(p jsonb,k text,spki text,r text,v text)
returns timestamptz language plpgsql security definer set search_path=pg_catalog as $$
declare s public.production_voice_sessions%rowtype; i public.production_voice_installations%rowtype; ex timestamptz;
begin
 s:=public.production_voice_attest_session(p);
 if s.session_id is null then return null;end if;
 select * into i from public.production_voice_installations where installation_id=s.installation_id and session_id=s.session_id and key_digest=k and revoked_at is null for share;
 if not found then return null; end if;
 -- Exact prior registration + proof verified in service. No direct client access.
 ex:=least(clock_timestamp()+interval '23 hours 59 minutes 59 seconds',s.expires_at);
 insert into public.production_voice_delivery_leases(session_id,installation_id,key_digest,spki,attested_key_digest,renew_digest,revoke_digest,expires_at,receipt_expires_at)
 values(s.session_id,s.installation_id,k,spki,i.attestation_digest,r,v,ex,s.expires_at)
 on conflict(session_id) do nothing;
 if not found then return null;end if;
 return ex;
 exception when unique_violation or check_violation then return null;
end $$;
create function public.read_production_voice_renewal(r text,i uuid)
returns jsonb language sql security definer set search_path=pg_catalog as $$
 select jsonb_build_object('spki',l.spki,'keyDigest',l.key_digest,'attestedKeyDigest',l.attested_key_digest,'session',
 jsonb_build_object('actorId',s.actor_id,'estateId',s.estate_id,'homeId',s.home_id,'installationId',s.installation_id,'sessionId',s.session_id,'surface',s.surface,'expires',(extract(epoch from s.expires_at)*1000)::bigint))
 from public.production_voice_delivery_leases l join public.production_voice_sessions s using(session_id)
 where l.renew_digest=r and l.installation_id=i and l.revoked_at is null and s.revoked_at is null and s.expires_at>clock_timestamp()
$$;
create function public.renew_production_voice_delivery_lease(p jsonb,r text,n text,k text,att text)
returns timestamptz language plpgsql security definer set search_path=pg_catalog as $$
declare s public.production_voice_sessions%rowtype; ex timestamptz; changed boolean;
begin
 s:=public.production_voice_attest_session(p);
 if s.session_id is null then return null;end if;
 perform 1 from public.production_voice_installations i where i.installation_id=s.installation_id and i.session_id=s.session_id and i.key_digest=k and i.attestation_digest=att and i.revoked_at is null for share;
 if not found then return null;end if;
 ex:=least(clock_timestamp()+interval '23 hours 59 minutes 59 seconds',s.expires_at);
 update public.production_voice_delivery_leases set renew_digest=n,renewed_at=clock_timestamp(),expires_at=ex
 where session_id=s.session_id and installation_id=s.installation_id and key_digest=k and attested_key_digest=att and renew_digest=r and revoked_at is null
 returning true into changed;
 return case when coalesce(changed,false) then ex else null end;
 exception when unique_violation or check_violation then return null;
end $$;

-- Revocation receipt is a random single-purpose capability; exact install
-- and prior generation only. Replay is idempotent; no new lease or credential.
create function public.revoke_production_voice_delivery_receipt(v text,i uuid)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare l public.production_voice_delivery_leases%rowtype;sid uuid;
begin
 select session_id into sid from public.production_voice_delivery_leases where revoke_digest=v and installation_id=i and receipt_expires_at>clock_timestamp();
 if not found then return false;end if;
 -- Same interactive-then-session lock ordering as ordinary logout.
 perform 1 from public.production_voice_interactive_generations where voice_session_id=sid for update;
 perform 1 from public.production_voice_sessions where session_id=sid for update;
 select * into l from public.production_voice_delivery_leases where session_id=sid and revoke_digest=v and installation_id=i and receipt_expires_at>clock_timestamp() for update;
 if not found then return false;end if;
 update public.production_voice_delivery_leases set revoked_at=coalesce(revoked_at,clock_timestamp()) where session_id=sid;
 update public.production_voice_sessions set revoked_at=coalesce(revoked_at,clock_timestamp()) where session_id=sid;
 update public.production_voice_installations set revoked_at=coalesce(revoked_at,clock_timestamp()) where session_id=sid and installation_id=i;
 update public.production_voice_interactive_generations set revoked_at=coalesce(revoked_at,clock_timestamp()) where voice_session_id=sid;
 return true;
end $$;

create function public.production_voice_delivery_lease_current(p jsonb,k text)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare s public.production_voice_sessions%rowtype;
begin
 s:=public.production_voice_attest_session(p);
 if s.session_id is null then return false;end if;
 return exists(select 1 from public.production_voice_delivery_leases l where l.session_id=s.session_id and l.installation_id=s.installation_id and l.key_digest=k and l.revoked_at is null and l.expires_at>clock_timestamp());
end $$;
create function public.lookup_leased_production_voice_delivery_seats(a uuid,e uuid,h uuid,s text,preferred uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare result jsonb; seat jsonb;
begin
 result:='[]'::jsonb;
 for seat in select value from jsonb_array_elements(public.lookup_production_voice_delivery_seats(a,e,h,s,preferred)) loop
   if public.production_voice_delivery_lease_current(seat->'session',seat->>'keyDigest') then result:=result||jsonb_build_array(seat);end if;
 end loop;
 return result;
end $$;
create function public.claim_leased_production_voice_delivery(p jsonb,k text,t text,c uuid,th uuid,caller uuid,deadline timestamptz,job uuid,assignment uuid)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
begin
 if not public.production_voice_delivery_lease_current(p,k) or not exists(select 1 from public.production_voice_delivery_leases where session_id=(p->>'sessionId')::uuid and expires_at>=deadline and revoked_at is null) then return false;end if;
 return public.claim_production_voice_delivery(p,k,t,c,th,caller,deadline,job,assignment);
end $$;
-- Old unleased primitives may be called only internally by these wrappers.
revoke execute on function public.lookup_production_voice_delivery_seats(uuid,uuid,uuid,text,uuid),
 public.claim_production_voice_delivery(jsonb,text,text,uuid,uuid,uuid,timestamptz,uuid,uuid) from service_role;
revoke all on function public.issue_production_voice_delivery_lease(jsonb,text,text,text,text),public.read_production_voice_renewal(text,uuid),
 public.renew_production_voice_delivery_lease(jsonb,text,text,text,text),public.revoke_production_voice_delivery_receipt(text,uuid),
 public.production_voice_delivery_lease_current(jsonb,text),public.lookup_leased_production_voice_delivery_seats(uuid,uuid,uuid,text,uuid),
 public.claim_leased_production_voice_delivery(jsonb,text,text,uuid,uuid,uuid,timestamptz,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.issue_production_voice_delivery_lease(jsonb,text,text,text,text),public.read_production_voice_renewal(text,uuid),
 public.renew_production_voice_delivery_lease(jsonb,text,text,text,text),public.revoke_production_voice_delivery_receipt(text,uuid),
 public.production_voice_delivery_lease_current(jsonb,text),public.lookup_leased_production_voice_delivery_seats(uuid,uuid,uuid,text,uuid),
 public.claim_leased_production_voice_delivery(jsonb,text,text,uuid,uuid,uuid,timestamptz,uuid,uuid) to service_role;
commit;
