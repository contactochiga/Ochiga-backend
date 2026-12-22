begin;
-- Dedicated service-only encrypted data. No existing sandbox data is moved.
create table public.production_voice_encrypted_tokens(
 installation_id uuid primary key references public.production_voice_installations,
 session_id uuid not null references public.production_voice_sessions,
 actor_id uuid not null,estate_id uuid not null,home_id uuid not null,surface text not null,
 token_digest text not null check(token_digest~'^[a-f0-9]{64}$'),
 envelope jsonb not null, stored_at timestamptz not null default clock_timestamp()
);
create table public.production_voice_encrypted_receipts(
 key_digest text primary key check(key_digest~'^[a-f0-9]{64}$'),
 installation_id uuid unique not null, session_id uuid not null references public.production_voice_sessions,
 actor_id uuid not null,estate_id uuid not null,home_id uuid not null,surface text not null,app_id text not null,
 receipt_digest text unique not null check(receipt_digest~'^[a-f0-9]{64}$'),
 envelope jsonb not null, stored_at timestamptz not null default clock_timestamp()
);
alter table public.production_voice_encrypted_tokens enable row level security;
alter table public.production_voice_encrypted_receipts enable row level security;
revoke all on public.production_voice_encrypted_tokens,public.production_voice_encrypted_receipts from public,anon,authenticated,service_role;

create function public.valid_production_voice_material(e jsonb,max_length integer) returns boolean language sql immutable set search_path=pg_catalog as $$
 select coalesce(jsonb_typeof(e)='object' and e->>'algorithm'='A256GCM'
 and e->>'keyId'~'^[A-Za-z0-9_-]{1,40}$' and e->>'nonce'~'^[A-Za-z0-9_-]{16}$'
 and e->>'tag'~'^[A-Za-z0-9_-]{22}$' and e->>'ciphertext'~'^[A-Za-z0-9_-]+$'
 and length(e->>'ciphertext')<=max_length and (select count(*) from jsonb_object_keys(e))=5,false)
$$;
create function public.current_production_voice_session(p jsonb) returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare s public.production_voice_sessions%rowtype;
begin s:=public.production_voice_attest_session(p);return s.session_id is not null;end $$;

-- Retain an independently verified Apple receipt before accepting the key.
-- Only a current signed generation and exact install can retain a receipt.
-- Retention is independent of login duration because the attested key can
-- survive logout and later assert from another current generation.
create function public.retain_production_voice_receipt(p jsonb,app text,k text,r text,e jsonb)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare s public.production_voice_sessions%rowtype; inserted boolean;
begin
 s:=public.production_voice_attest_session(p);
 if s.session_id is null or app is null or length(app)>220 or not public.valid_production_voice_material(e,90000) then return false;end if;
 insert into public.production_voice_encrypted_receipts(key_digest,installation_id,session_id,actor_id,estate_id,home_id,surface,app_id,receipt_digest,envelope)
 values(k,s.installation_id,s.session_id,s.actor_id,s.estate_id,s.home_id,s.surface,app,r,e)
 on conflict do nothing returning true into inserted;
 if coalesce(inserted,false) then return true;end if;
 -- Never overwrite a validated receipt with another key/actor or scope.
 return exists(select 1 from public.production_voice_encrypted_receipts x where x.key_digest=k and x.receipt_digest=r and
 x.installation_id=s.installation_id and x.actor_id=s.actor_id and x.estate_id=s.estate_id and x.home_id=s.home_id and x.surface=s.surface and x.app_id=app);
 exception when unique_violation or check_violation or not_null_violation then return false;
end $$;

-- HTTP registration uses only this atomic finalizer, not the digest-only
-- prototype. If encrypted persistence fails, the registration is rolled back.
create function public.finalize_production_voice_install_with_token(p jsonb,c uuid,k text,t text,att text,e jsonb)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare s public.production_voice_sessions%rowtype;
begin
 s:=public.production_voice_attest_session(p);
 if s.session_id is null or not public.valid_production_voice_material(e,350) then return false;end if;
 if not exists(select 1 from public.production_voice_encrypted_receipts r join public.production_voice_app_attest_keys a using(key_digest)
   where a.key_digest=att and a.installation_id=s.installation_id and a.actor_id=s.actor_id
   and r.installation_id=s.installation_id and r.actor_id=s.actor_id and r.estate_id=s.estate_id and r.home_id=s.home_id
   and r.surface=s.surface and r.receipt_digest=a.receipt_digest) then return false;end if;
 if not public.finalize_production_voice_install(p,c,k,t,att) then return false;end if;
 insert into public.production_voice_encrypted_tokens(installation_id,session_id,actor_id,estate_id,home_id,surface,token_digest,envelope)
 values(s.installation_id,s.session_id,s.actor_id,s.estate_id,s.home_id,s.surface,t,e)
 on conflict(installation_id) do update set session_id=excluded.session_id,estate_id=excluded.estate_id,home_id=excluded.home_id,
 surface=excluded.surface,token_digest=excluded.token_digest,envelope=excluded.envelope,stored_at=clock_timestamp();
 return true;
 exception when unique_violation or check_violation or not_null_violation then return false;
end $$;

-- Explicit logout/expiry revocation clears the encrypted delivery token.
-- Authority epochs also fence stale tokens; no read/send function is exposed.
create function public.delete_revoked_production_voice_token() returns trigger language plpgsql security definer set search_path=pg_catalog as $$
begin
 if new.revoked_at is not null and old.revoked_at is null then
   delete from public.production_voice_encrypted_tokens where installation_id=new.installation_id and session_id=new.session_id;
 end if;
 return new;
end $$;
create trigger delete_revoked_production_voice_token after update of revoked_at on public.production_voice_installations
 for each row execute function public.delete_revoked_production_voice_token();
revoke all on function public.valid_production_voice_material(jsonb,integer),public.current_production_voice_session(jsonb),
 public.retain_production_voice_receipt(jsonb,text,text,text,jsonb),public.finalize_production_voice_install_with_token(jsonb,uuid,text,text,text,jsonb),
 public.delete_revoked_production_voice_token() from public,anon,authenticated,service_role;
grant execute on function public.current_production_voice_session(jsonb),public.retain_production_voice_receipt(jsonb,text,text,text,jsonb),
 public.finalize_production_voice_install_with_token(jsonb,uuid,text,text,text,jsonb) to service_role;
commit;
