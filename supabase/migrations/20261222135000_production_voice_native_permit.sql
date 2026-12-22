begin;
create table public.production_voice_native_permits(
 permit_id uuid primary key, session_id uuid not null references public.production_voice_sessions,
 permit_digest text not null unique check(permit_digest~'^[0-9a-f]{64}$'),
 nonce_digest text not null check(nonce_digest~'^[0-9a-f]{64}$'),
 spki text not null check(length(spki)<=160), key_digest text not null check(key_digest~'^[0-9a-f]{64}$'),
 expires_at timestamptz not null, consumed_at timestamptz,
 credential_digest text unique check(credential_digest~'^[0-9a-f]{64}$'), credential_expires_at timestamptz
);
create table public.production_voice_native_nonces(
 permit_id uuid not null references public.production_voice_native_permits on delete cascade,
 nonce_digest text not null check(nonce_digest~'^[0-9a-f]{64}$'), primary key(permit_id,nonce_digest)
);
alter table public.production_voice_native_permits enable row level security;
alter table public.production_voice_native_nonces enable row level security;
revoke all on public.production_voice_native_permits,public.production_voice_native_nonces from public,anon,authenticated,service_role;

create function public.issue_production_voice_native_permit(p jsonb,i uuid,d text,n text,k text,spki text)
returns timestamptz language plpgsql security definer set search_path=pg_catalog as $$
declare s public.production_voice_sessions%rowtype; ex timestamptz;
begin
 s:=public.production_voice_attest_session(p);
 if s.session_id is null then return null; end if;
 if exists(select 1 from public.production_voice_installations x where x.installation_id=s.installation_id and x.key_digest<>k) then return null; end if;
 if exists(select 1 from public.production_voice_native_permits x where x.session_id=s.session_id and x.consumed_at is null and x.expires_at>clock_timestamp()) then return null; end if;
 ex:=least(clock_timestamp()+interval '59 seconds',s.expires_at);
 insert into public.production_voice_native_permits(permit_id,session_id,permit_digest,nonce_digest,key_digest,spki,expires_at) values(i,s.session_id,d,n,k,spki,ex);
 return ex;
 exception when unique_violation or check_violation then return null;
end $$;
create function public.read_production_voice_native_permit(i uuid,d text,n text,installation uuid)
returns jsonb language sql security definer set search_path=pg_catalog as $$
 select jsonb_build_object('spki',x.spki,'keyDigest',x.key_digest,'session',jsonb_build_object('sessionId',s.session_id,'actorId',s.actor_id,'estateId',s.estate_id,'homeId',s.home_id,'installationId',s.installation_id,'surface',s.surface,'expires',(extract(epoch from s.expires_at)*1000)::bigint))
 from public.production_voice_native_permits x join public.production_voice_sessions s using(session_id)
 where x.permit_id=i and x.permit_digest=d and x.nonce_digest=n and s.installation_id=installation and x.consumed_at is null and x.expires_at>clock_timestamp();
$$;
create function public.consume_production_voice_native_permit(p jsonb,i uuid,d text,n text,k text,credential text)
returns timestamptz language plpgsql security definer set search_path=pg_catalog as $$
declare s public.production_voice_sessions%rowtype; ex timestamptz; changed boolean;
begin
 s:=public.production_voice_attest_session(p);
 if s.session_id is null then return null;end if;
 ex:=least(clock_timestamp()+interval '5 minutes',s.expires_at);
 update public.production_voice_native_permits set consumed_at=clock_timestamp(),credential_digest=credential,credential_expires_at=ex
 where permit_id=i and session_id=s.session_id and permit_digest=d and nonce_digest=n and key_digest=k and consumed_at is null and expires_at>clock_timestamp() returning true into changed;
 if changed is distinct from true then return null;end if;
 -- Only newest successfully proved credential for this generation remains valid.
 update public.production_voice_native_permits set credential_expires_at=clock_timestamp() where session_id=s.session_id and permit_id<>i and credential_digest is not null;
 return ex;
 exception when unique_violation or check_violation then return null;
end $$;
create function public.read_production_voice_native_credential(d text,installation uuid)
returns jsonb language sql security definer set search_path=pg_catalog as $$
 select jsonb_build_object('permitId',x.permit_id,'spki',x.spki,'keyDigest',x.key_digest,'session',jsonb_build_object('sessionId',s.session_id,'actorId',s.actor_id,'estateId',s.estate_id,'homeId',s.home_id,'installationId',s.installation_id,'surface',s.surface,'expires',(extract(epoch from s.expires_at)*1000)::bigint))
 from public.production_voice_native_permits x join public.production_voice_sessions s using(session_id)
 where x.credential_digest=d and s.installation_id=installation and x.credential_expires_at>clock_timestamp();
$$;
create function public.consume_production_voice_native_nonce(p jsonb,i uuid,d text,n text)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare s public.production_voice_sessions%rowtype;
begin
 s:=public.production_voice_attest_session(p);
 if s.session_id is null then return false;end if;
 if not exists(select 1 from public.production_voice_native_permits x where x.permit_id=i and x.session_id=s.session_id and x.credential_digest=d and x.credential_expires_at>clock_timestamp()) then return false;end if;
 if (select count(*) from public.production_voice_native_nonces where permit_id=i)>=32 then return false;end if;
 insert into public.production_voice_native_nonces values(i,n);
 return true;
 exception when unique_violation or check_violation then return false;
end $$;
revoke all on function public.issue_production_voice_native_permit(jsonb,uuid,text,text,text,text),public.read_production_voice_native_permit(uuid,text,text,uuid),public.consume_production_voice_native_permit(jsonb,uuid,text,text,text,text),public.read_production_voice_native_credential(text,uuid),public.consume_production_voice_native_nonce(jsonb,uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.issue_production_voice_native_permit(jsonb,uuid,text,text,text,text),public.read_production_voice_native_permit(uuid,text,text,uuid),public.consume_production_voice_native_permit(jsonb,uuid,text,text,text,text),public.read_production_voice_native_credential(text,uuid),public.consume_production_voice_native_nonce(jsonb,uuid,text,text) to service_role;
commit;
