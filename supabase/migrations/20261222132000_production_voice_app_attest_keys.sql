begin;
-- Dormant trusted App Attest key registry. Public keys and verified receipt
-- digests only; no private key, raw APNs token or credential.
create table public.production_voice_app_attest_keys(
 key_digest text primary key check(key_digest~'^[a-f0-9]{64}$'),
 installation_id uuid unique not null, actor_id uuid not null, app_id text not null,
 public_key_spki text not null check(length(public_key_spki) between 80 and 160),
 receipt_digest text not null check(receipt_digest~'^[a-f0-9]{64}$'),
 counter bigint not null default 0 check(counter between 0 and 4294967295),
 created_at timestamptz not null default clock_timestamp()
);
alter table public.production_voice_app_attest_keys enable row level security;
revoke all on public.production_voice_app_attest_keys from public,anon,authenticated,service_role;
-- Every operation repeats exact session and current membership checks. A
-- persistent device key survives logout, while its old session does not.
create function public.production_voice_attest_session(p jsonb)
returns public.production_voice_sessions language plpgsql security definer set search_path=pg_catalog as $$
declare s public.production_voice_sessions%rowtype;
begin
 select * into s from public.production_voice_sessions where session_id=(p->>'sessionId')::uuid for update;
 if not found or not public.production_voice_session_matches(s,p) or s.revoked_at is not null or s.expires_at<=clock_timestamp()
 or not public.production_voice_scope_current(s.actor_id,s.estate_id,s.home_id,s.surface)
 or s.authority_epoch<>public.production_voice_actor_epoch(s.actor_id) then return null; end if;
 return s;
 exception when invalid_text_representation then return null;
end $$;
create function public.read_production_voice_attest_key(p jsonb,app text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare s public.production_voice_sessions%rowtype; k public.production_voice_app_attest_keys%rowtype;
begin
 s:=public.production_voice_attest_session(p);
 if s.session_id is null then return null; end if;
 select * into k from public.production_voice_app_attest_keys where installation_id=s.installation_id and actor_id=s.actor_id and app_id=app;
 if not found then return '{}'::jsonb; end if;
 return jsonb_build_object('keyDigest',k.key_digest,'publicKeySpki',k.public_key_spki,'counter',k.counter);
end $$;
create function public.store_production_voice_attest_key(p jsonb,app text,k text,spki text,r text)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare s public.production_voice_sessions%rowtype; inserted boolean;
begin
 s:=public.production_voice_attest_session(p);
 if s.session_id is null then return false; end if;
 insert into public.production_voice_app_attest_keys(key_digest,installation_id,actor_id,app_id,public_key_spki,receipt_digest)
 values(k,s.installation_id,s.actor_id,app,spki,r) on conflict do nothing returning true into inserted;
 return coalesce(inserted,false);
 exception when not_null_violation or check_violation then return false;
end $$;
create function public.advance_production_voice_attest_counter(p jsonb,app text,k text,prior bigint,next_counter bigint)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare s public.production_voice_sessions%rowtype; changed boolean;
begin
 s:=public.production_voice_attest_session(p);
 if s.session_id is null or prior<0 or next_counter<=prior or next_counter>4294967295 then return false; end if;
 update public.production_voice_app_attest_keys set counter=next_counter
 where key_digest=k and installation_id=s.installation_id and actor_id=s.actor_id and app_id=app and counter=prior
 returning true into changed;
 return coalesce(changed,false);
end $$;
revoke all on function public.production_voice_attest_session(jsonb),public.read_production_voice_attest_key(jsonb,text),
 public.store_production_voice_attest_key(jsonb,text,text,text,text),public.advance_production_voice_attest_counter(jsonb,text,text,bigint,bigint)
 from public,anon,authenticated,service_role;
grant execute on function public.read_production_voice_attest_key(jsonb,text),
 public.store_production_voice_attest_key(jsonb,text,text,text,text),public.advance_production_voice_attest_counter(jsonb,text,text,bigint,bigint) to service_role;
commit;
