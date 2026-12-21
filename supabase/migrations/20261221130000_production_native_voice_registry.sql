-- Dormant: no routes, frontend grants, workers, or rows seeded.
create table public.prod_native_voice_installations (
  installation_id uuid primary key, actor_id uuid not null, session_id uuid not null,
  key_id text unique not null check (octet_length(key_id) between 32 and 128),
  key_spki text not null check(octet_length(key_spki) between 64 and 512),
  assertion_counter bigint not null default 0 check (assertion_counter between 0 and 4294967295),
  generation_id uuid, token_digest text check(token_digest ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz not null, revoked_at timestamptz,
  check ((generation_id is null)=(token_digest is null))
);
create table public.prod_native_voice_challenges (
  challenge_id uuid primary key, installation_id uuid unique not null references public.prod_native_voice_installations(installation_id) on delete cascade,
  actor_id uuid not null, session_id uuid not null,
  nonce text not null check(nonce ~ '^[a-zA-Z0-9_-]{43}$'), expires_at timestamptz not null,
  consumed_at timestamptz
);
alter table public.prod_native_voice_installations enable row level security;
alter table public.prod_native_voice_challenges enable row level security;
revoke all on public.prod_native_voice_installations,public.prod_native_voice_challenges from public,anon,authenticated,service_role;

-- Service-only; caller verifies Apple production attestation and the current
-- authenticated native session before creating this immutable account binding.
create function public.seed_prod_native_voice_install(p_install uuid,p_actor uuid,p_session uuid,p_key text,p_spki text,p_exp timestamptz)
returns boolean language sql security definer set search_path=pg_catalog as $$
  with inserted as (
    insert into public.prod_native_voice_installations(installation_id,actor_id,session_id,key_id,key_spki,expires_at)
    select p_install,p_actor,p_session,p_key,p_spki,p_exp
    where p_exp>clock_timestamp() and p_exp<=clock_timestamp()+interval '10 minutes'
    on conflict do nothing returning 1
  ) select exists(select 1 from inserted)
$$;

create function public.issue_prod_native_voice_challenge(p_install uuid,p_actor uuid,p_session uuid,p_id uuid,p_nonce text)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare current_exp timestamptz; issued boolean;
begin
  select expires_at into current_exp from public.prod_native_voice_installations
  where installation_id=p_install and actor_id=p_actor and session_id=p_session
    and revoked_at is null and expires_at>clock_timestamp() for update;
  if not found then return false;end if;
  insert into public.prod_native_voice_challenges as c(challenge_id,installation_id,actor_id,session_id,nonce,expires_at)
  values(p_id,p_install,p_actor,p_session,p_nonce,least(current_exp,clock_timestamp()+interval '60 seconds'))
  on conflict(installation_id) do update set challenge_id=excluded.challenge_id,nonce=excluded.nonce,
    expires_at=excluded.expires_at,consumed_at=null
  where c.expires_at<=clock_timestamp() or c.consumed_at is not null
  returning true into issued;
  return coalesce(issued,false);
end $$;

create function public.register_prod_native_voice_assertion(
  p_install uuid,p_actor uuid,p_session uuid,p_id uuid,p_nonce text,p_key text,p_counter bigint,p_generation uuid,p_token_digest text
) returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare found_nonce boolean;
begin
  if p_generation is null or p_token_digest is null or p_token_digest !~ '^[a-f0-9]{64}$' or
    p_counter is null or p_counter<1 or p_counter>4294967295 then return false;end if;
  perform 1 from public.prod_native_voice_installations i where i.installation_id=p_install
    and i.actor_id=p_actor and i.session_id=p_session and i.key_id=p_key
    and i.revoked_at is null and i.expires_at>clock_timestamp() and i.assertion_counter<p_counter for update;
  if not found then return false;end if;
  update public.prod_native_voice_challenges c set consumed_at=clock_timestamp()
    where c.challenge_id=p_id and c.installation_id=p_install and c.actor_id=p_actor and c.session_id=p_session
      and c.nonce=p_nonce and c.consumed_at is null and c.expires_at>clock_timestamp()
    returning true into found_nonce;
  if not coalesce(found_nonce,false) then return false;end if;
  update public.prod_native_voice_installations
    set assertion_counter=p_counter,generation_id=p_generation,token_digest=p_token_digest where installation_id=p_install;
  return true;
end $$;

create function public.revoke_prod_native_voice_install(p_install uuid,p_actor uuid,p_session uuid)
returns boolean language sql security definer set search_path=pg_catalog as $$
  with revoked as (
    update public.prod_native_voice_installations
    set revoked_at=clock_timestamp(),generation_id=null,token_digest=null
    where installation_id=p_install and actor_id=p_actor and session_id=p_session and revoked_at is null
    returning 1
  ) select exists(select 1 from revoked)
$$;

revoke all on function public.seed_prod_native_voice_install(uuid,uuid,uuid,text,text,timestamptz),
 public.issue_prod_native_voice_challenge(uuid,uuid,uuid,uuid,text),
 public.register_prod_native_voice_assertion(uuid,uuid,uuid,uuid,text,text,bigint,uuid,text),
 public.revoke_prod_native_voice_install(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.seed_prod_native_voice_install(uuid,uuid,uuid,text,text,timestamptz),
 public.issue_prod_native_voice_challenge(uuid,uuid,uuid,uuid,text),
 public.register_prod_native_voice_assertion(uuid,uuid,uuid,uuid,text,text,bigint,uuid,text),
 public.revoke_prod_native_voice_install(uuid,uuid,uuid) to service_role;

create function public.load_prod_native_voice_challenge(p_install uuid,p_actor uuid,p_session uuid,p_id uuid)
returns table(nonce text, expires_at timestamptz,key_id text,key_spki text,assertion_counter bigint)
language sql security definer set search_path=pg_catalog as $$
  select c.nonce,least(c.expires_at,i.expires_at),i.key_id,i.key_spki,i.assertion_counter
  from public.prod_native_voice_challenges c join public.prod_native_voice_installations i using(installation_id)
  where c.installation_id=p_install and c.actor_id=p_actor and c.session_id=p_session and c.challenge_id=p_id
    and i.actor_id=p_actor and i.session_id=p_session and i.revoked_at is null
    and c.consumed_at is null and least(c.expires_at,i.expires_at)>clock_timestamp()
$$;
revoke all on function public.load_prod_native_voice_challenge(uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.load_prod_native_voice_challenge(uuid,uuid,uuid,uuid) to service_role;
