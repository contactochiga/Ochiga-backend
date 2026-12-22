begin;
-- Dormant authority records only. No push tokens, key material, sessions or
-- installations are provisioned by this migration. No client table access.
create table public.production_voice_sessions(
  session_id uuid primary key, actor_id uuid not null, estate_id uuid not null, home_id uuid not null,
  installation_id uuid not null, surface text not null check(surface in ('consumer','facility')),
  created_at timestamptz not null default clock_timestamp(), expires_at timestamptz not null,
  revoked_at timestamptz, authority_epoch bigint not null default 0,
  check(expires_at>created_at and expires_at<=created_at+interval '30 days')
);
create unique index production_voice_one_active_session_per_install
  on public.production_voice_sessions(installation_id) where revoked_at is null;
-- Actor security epoch changes invalidate old voice sessions permanently,
-- even when a membership/account is restored. No updates to ordinary auth.
create table public.production_voice_actor_epochs(actor_id uuid primary key,epoch bigint not null check(epoch>0));
alter table public.production_voice_actor_epochs enable row level security;
revoke all on public.production_voice_actor_epochs from public,anon,authenticated,service_role;
create function public.production_voice_bump_actor_epoch() returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare old_actor uuid; new_actor uuid;
begin
  if tg_table_name='users' then
    if old.account_status is not distinct from new.account_status and old.password_hash is not distinct from new.password_hash and old.role is not distinct from new.role and old.permission_scopes is not distinct from new.permission_scopes then return new; end if;
    old_actor:=old.id;new_actor:=new.id;
  else
    if tg_op<>'INSERT' then old_actor:=old.user_id; end if;
    if tg_op<>'DELETE' then new_actor:=new.user_id; end if;
    if tg_op='UPDATE' and to_jsonb(old)-'updated_at' is not distinct from to_jsonb(new)-'updated_at' then return new; end if;
  end if;
  if old_actor is not null then
    insert into public.production_voice_actor_epochs(actor_id,epoch) values(old_actor,1)
      on conflict(actor_id) do update set epoch=public.production_voice_actor_epochs.epoch+1;
  end if;
  if new_actor is not null and new_actor is distinct from old_actor then
    insert into public.production_voice_actor_epochs(actor_id,epoch) values(new_actor,1)
      on conflict(actor_id) do update set epoch=public.production_voice_actor_epochs.epoch+1;
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;
create trigger production_voice_epoch_account after update of account_status,password_hash,role,permission_scopes on public.users
 for each row execute function public.production_voice_bump_actor_epoch();
create trigger production_voice_epoch_estate after insert or delete or update of user_id,estate_id,role,status,permissions on public.estate_memberships
 for each row execute function public.production_voice_bump_actor_epoch();
create trigger production_voice_epoch_home after insert or delete or update of user_id,home_id,role,status,permissions on public.home_memberships
 for each row execute function public.production_voice_bump_actor_epoch();
revoke all on function public.production_voice_bump_actor_epoch() from public,anon,authenticated,service_role;
create function public.production_voice_actor_epoch(p_actor uuid) returns bigint language sql stable security definer set search_path=pg_catalog as $$
 select coalesce((select epoch from public.production_voice_actor_epochs where actor_id=p_actor),0)
$$;
revoke all on function public.production_voice_actor_epoch(uuid) from public,anon,authenticated,service_role;
create table public.production_voice_installations(
  installation_id uuid primary key, session_id uuid not null references public.production_voice_sessions,
  actor_id uuid not null, estate_id uuid not null, home_id uuid not null, surface text not null,
  key_digest text not null check(key_digest~'^[a-f0-9]{64}$'),
  token_digest text not null check(token_digest~'^[a-f0-9]{64}$'),
  attestation_digest text not null check(attestation_digest~'^[a-f0-9]{64}$'),
  registered_at timestamptz not null default clock_timestamp(), revoked_at timestamptz
);
create unique index production_voice_active_token
  on public.production_voice_installations(token_digest) where revoked_at is null;
create table public.production_voice_install_challenges(
  challenge_id uuid primary key, session_id uuid not null references public.production_voice_sessions,
  nonce_digest text not null check(nonce_digest~'^[a-f0-9]{64}$'),
  issued_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  consumed_at timestamptz, finalized_at timestamptz,
  check(expires_at>issued_at and expires_at<=issued_at+interval '60 seconds')
);
create index production_voice_challenges_session on public.production_voice_install_challenges(session_id);
alter table public.production_voice_sessions enable row level security;
alter table public.production_voice_installations enable row level security;
alter table public.production_voice_install_challenges enable row level security;
revoke all on public.production_voice_sessions,public.production_voice_installations,public.production_voice_install_challenges from public,anon,authenticated,service_role;

-- Internal helper: locks are acquired on live membership/account/home rows
-- during the operation. Role is server-derived, never claimed by a client.
create function public.production_voice_scope_current(a uuid,e uuid,h uuid,s text)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare estate_member public.estate_memberships%rowtype; home_member public.home_memberships%rowtype;
begin
  perform 1 from public.users where id=a and account_status='active' for share;
  if not found then return false; end if;
  perform 1 from public.homes where id=h and estate_id=e for share;
  if not found then return false; end if;
  select * into estate_member from public.estate_memberships where user_id=a and estate_id=e and status='active' for share;
  if not found or coalesce(estate_member.permissions,'{}'::jsonb) @> '{"support.read":false}'::jsonb or
      coalesce(estate_member.permissions,'{}'::jsonb) @> '{"community.read":false}'::jsonb or
      coalesce(estate_member.permissions,'{}'::jsonb) @> '{"community.write":false}'::jsonb then return false; end if;
  if s='consumer' then
    select * into home_member from public.home_memberships where user_id=a and home_id=h and status='active' for share;
    return found and home_member.role::text in ('owner','admin','resident','member')
      and not coalesce(home_member.permissions,'{}'::jsonb) @> '{"support.read":false}'::jsonb
      and not coalesce(home_member.permissions,'{}'::jsonb) @> '{"community.read":false}'::jsonb
      and not coalesce(home_member.permissions,'{}'::jsonb) @> '{"community.write":false}'::jsonb;
  elsif s='facility' then
    return estate_member.role::text in ('owner','admin','manager','estate_admin','facility_manager','maintenance_operator')
      and not exists(select 1 from public.home_memberships where user_id=a and home_id=h);
  end if;
  return false;
end $$;

create function public.production_voice_session_matches(s public.production_voice_sessions,p jsonb)
returns boolean language sql immutable set search_path=pg_catalog as $$
 select coalesce(s.session_id::text=p->>'sessionId' and s.actor_id::text=p->>'actorId' and
 s.estate_id::text=p->>'estateId' and s.home_id::text=p->>'homeId' and
 s.installation_id::text=p->>'installationId' and s.surface=p->>'surface' and
 (extract(epoch from s.expires_at)*1000)::bigint::text=p->>'expires',false)
$$;

-- Only a trusted actual login adapter may mint a session ID. Never accept a
-- browser bearer or request JSON as authorization to call this primitive.
create function public.start_production_voice_session(p jsonb,expires timestamptz)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid; e uuid; h uuid; i uuid; sid uuid; surface text;
begin
 a:=(p->>'actorId')::uuid; e:=(p->>'estateId')::uuid; h:=(p->>'homeId')::uuid;
 i:=(p->>'installationId')::uuid; sid:=(p->>'sessionId')::uuid; surface:=p->>'surface';
 if exists(select 1 from public.production_voice_installations x where x.installation_id=i and x.actor_id<>a) then return false; end if;
 if expires<=clock_timestamp() or expires>clock_timestamp()+interval '30 days' or
 not public.production_voice_scope_current(a,e,h,surface) then return false; end if;
 -- Expired generations are irreversibly revoked before reuse. An existing
 -- active generation cannot be replaced by another login until revoked.
 update public.production_voice_sessions set revoked_at=clock_timestamp()
   where installation_id=i and revoked_at is null and (expires_at<=clock_timestamp() or authority_epoch<>public.production_voice_actor_epoch(actor_id));
 update public.production_voice_installations x set revoked_at=clock_timestamp()
   where x.installation_id=i and x.revoked_at is null and exists(
     select 1 from public.production_voice_sessions s where s.session_id=x.session_id and s.revoked_at is not null);
 insert into public.production_voice_sessions(session_id,actor_id,estate_id,home_id,installation_id,surface,expires_at,authority_epoch)
 values(sid,a,e,h,i,surface,expires,public.production_voice_actor_epoch(a));
 return true;
 exception when unique_violation or invalid_text_representation or not_null_violation or check_violation then return false;
end $$;

create function public.issue_production_voice_challenge(p jsonb,c uuid,n text)
returns timestamptz language plpgsql security definer set search_path=pg_catalog as $$
declare s public.production_voice_sessions%rowtype; expires timestamptz;
begin
 select * into s from public.production_voice_sessions where session_id=(p->>'sessionId')::uuid for update;
 if not found or not public.production_voice_session_matches(s,p) or s.revoked_at is not null or s.expires_at<=clock_timestamp()
 or not public.production_voice_scope_current(s.actor_id,s.estate_id,s.home_id,s.surface) or s.authority_epoch<>public.production_voice_actor_epoch(s.actor_id) then return null; end if;
 if exists(select 1 from public.production_voice_install_challenges where session_id=s.session_id and issued_at>clock_timestamp()-interval '2 seconds') then return null; end if;
 update public.production_voice_install_challenges set consumed_at=coalesce(consumed_at,clock_timestamp()),finalized_at=clock_timestamp() where session_id=s.session_id and finalized_at is null;
 expires:=least(clock_timestamp()+interval '59 seconds',s.expires_at);
 insert into public.production_voice_install_challenges(challenge_id,session_id,nonce_digest,expires_at)
 values(c,s.session_id,n,expires);
 return expires;
 exception when unique_violation or invalid_text_representation or not_null_violation or check_violation then return null;
end $$;

create function public.consume_production_voice_challenge(p jsonb,c uuid,n text)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare s public.production_voice_sessions%rowtype; consumed boolean;
begin
 select * into s from public.production_voice_sessions where session_id=(p->>'sessionId')::uuid for update;
 if not found or not public.production_voice_session_matches(s,p) or s.revoked_at is not null or s.expires_at<=clock_timestamp()
 or not public.production_voice_scope_current(s.actor_id,s.estate_id,s.home_id,s.surface) or s.authority_epoch<>public.production_voice_actor_epoch(s.actor_id) then return false; end if;
 update public.production_voice_install_challenges set consumed_at=clock_timestamp()
 where challenge_id=c and session_id=s.session_id and nonce_digest=n and consumed_at is null and finalized_at is null and expires_at>clock_timestamp()
 returning true into consumed;
 return coalesce(consumed,false);
 exception when invalid_text_representation then return false;
end $$;

-- Only after signature and attestation verification in the backend; the
-- single-attempt challenge and exact session are rechecked under lock.
create function public.finalize_production_voice_install(p jsonb,c uuid,k text,t text,att text)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare s public.production_voice_sessions%rowtype; changed boolean;
begin
 select * into s from public.production_voice_sessions where session_id=(p->>'sessionId')::uuid for update;
 if not found or not public.production_voice_session_matches(s,p) or s.revoked_at is not null or s.expires_at<=clock_timestamp()
 or not public.production_voice_scope_current(s.actor_id,s.estate_id,s.home_id,s.surface) or s.authority_epoch<>public.production_voice_actor_epoch(s.actor_id) then return false; end if;
 -- Replaying a successful proof cannot rotate a token or reopen a session.
 update public.production_voice_install_challenges set finalized_at=clock_timestamp()
 where challenge_id=c and session_id=s.session_id and consumed_at is not null and finalized_at is null and expires_at>clock_timestamp()
 returning true into changed;
 if not coalesce(changed,false) then return false; end if;
 begin
 insert into public.production_voice_installations(installation_id,session_id,actor_id,estate_id,home_id,surface,key_digest,token_digest,attestation_digest)
 values(s.installation_id,s.session_id,s.actor_id,s.estate_id,s.home_id,s.surface,k,t,att)
 on conflict(installation_id) do update set session_id=excluded.session_id,estate_id=excluded.estate_id,home_id=excluded.home_id,
 surface=excluded.surface,token_digest=excluded.token_digest,attestation_digest=excluded.attestation_digest,
 registered_at=clock_timestamp(),revoked_at=null
 where production_voice_installations.actor_id=excluded.actor_id and production_voice_installations.key_digest=excluded.key_digest and production_voice_installations.attestation_digest=excluded.attestation_digest
 and (production_voice_installations.session_id=excluded.session_id or production_voice_installations.revoked_at is not null)
 returning true into changed;
 return coalesce(changed,false);
 exception when unique_violation or invalid_text_representation or not_null_violation or check_violation then return false;
 end;
 exception when invalid_text_representation then return false;
end $$;

create function public.verify_production_voice_install(p jsonb,k text,t text)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare s public.production_voice_sessions%rowtype;
begin
 select * into s from public.production_voice_sessions where session_id=(p->>'sessionId')::uuid for share;
 if not found or not public.production_voice_session_matches(s,p) or s.revoked_at is not null or s.expires_at<=clock_timestamp()
 or not public.production_voice_scope_current(s.actor_id,s.estate_id,s.home_id,s.surface) or s.authority_epoch<>public.production_voice_actor_epoch(s.actor_id) then return false; end if;
 perform 1 from public.production_voice_installations x where x.installation_id=s.installation_id and x.session_id=s.session_id
 and x.actor_id=s.actor_id and x.estate_id=s.estate_id and x.home_id=s.home_id and x.surface=s.surface
 and x.revoked_at is null and x.key_digest=k and x.token_digest=t for share;
 return found;
 exception when invalid_text_representation then return false;
end $$;

-- Exact logout/administrative revocation must succeed even when membership
-- or the account is already disabled; it never authorizes another actor.
create function public.revoke_production_voice_session(p jsonb)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare s public.production_voice_sessions%rowtype;
begin
 select * into s from public.production_voice_sessions where session_id=(p->>'sessionId')::uuid for update;
 if not found or not public.production_voice_session_matches(s,p) then return false; end if;
 update public.production_voice_sessions set revoked_at=coalesce(revoked_at,clock_timestamp()) where session_id=s.session_id;
 update public.production_voice_installations set revoked_at=coalesce(revoked_at,clock_timestamp()) where session_id=s.session_id;
 update public.production_voice_install_challenges set consumed_at=coalesce(consumed_at,clock_timestamp()),finalized_at=coalesce(finalized_at,clock_timestamp()) where session_id=s.session_id;
 return true;
 exception when invalid_text_representation then return false;
end $$;

revoke all on function public.production_voice_scope_current(uuid,uuid,uuid,text),public.production_voice_session_matches(public.production_voice_sessions,jsonb),
 public.start_production_voice_session(jsonb,timestamptz),public.issue_production_voice_challenge(jsonb,uuid,text),
 public.consume_production_voice_challenge(jsonb,uuid,text),public.finalize_production_voice_install(jsonb,uuid,text,text,text),
 public.verify_production_voice_install(jsonb,text,text),public.revoke_production_voice_session(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.start_production_voice_session(jsonb,timestamptz),public.issue_production_voice_challenge(jsonb,uuid,text),
 public.consume_production_voice_challenge(jsonb,uuid,text),public.finalize_production_voice_install(jsonb,uuid,text,text,text),
 public.verify_production_voice_install(jsonb,text,text),public.revoke_production_voice_session(jsonb) to service_role;
commit;
