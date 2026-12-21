-- No public mounts. The only caller must be the trusted native-session/
-- Apple-attestation composition, not an auth-less token registration path.
create table public.prod_native_voice_preinstall (
  installation_id uuid primary key, actor_id uuid not null, session_id uuid not null,
  challenge_id uuid unique not null, nonce text not null check(nonce ~ '^[a-zA-Z0-9_-]{43}$'),
  expires_at timestamptz not null
);
alter table public.prod_native_voice_preinstall enable row level security;
revoke all on public.prod_native_voice_preinstall from public,anon,authenticated,service_role;

create function public.issue_prod_native_voice_preinstall(
  p_install uuid,p_actor uuid,p_session uuid,p_id uuid,p_nonce text,p_session_expires timestamptz
) returns boolean language sql security definer set search_path=pg_catalog as $$
  with ins as (
    insert into public.prod_native_voice_preinstall as n
    select p_install,p_actor,p_session,p_id,p_nonce,least(p_session_expires,clock_timestamp()+interval '60 seconds')
    where p_session_expires>clock_timestamp() and p_session_expires<=clock_timestamp()+interval '10 minutes'
    on conflict(installation_id) do update set actor_id=excluded.actor_id,session_id=excluded.session_id,
      challenge_id=excluded.challenge_id,nonce=excluded.nonce,expires_at=excluded.expires_at
    where n.expires_at<=clock_timestamp()
    returning 1
  ) select exists(select 1 from ins)
$$;

create function public.load_prod_native_voice_preinstall(p_install uuid,p_actor uuid,p_session uuid,p_id uuid)
returns table(nonce text,expires_at timestamptz) language sql security definer set search_path=pg_catalog as $$
  select n.nonce,n.expires_at from public.prod_native_voice_preinstall n
  where installation_id=p_install and actor_id=p_actor and session_id=p_session and challenge_id=p_id
    and n.expires_at>clock_timestamp()
$$;

create function public.finish_prod_native_voice_preinstall(
  p_install uuid,p_actor uuid,p_session uuid,p_id uuid,p_nonce text,p_key text,p_spki text,p_session_expires timestamptz
) returns boolean language plpgsql security definer set search_path=pg_catalog as $$
begin
  if p_session_expires is null or p_session_expires<=clock_timestamp() or
    p_session_expires>clock_timestamp()+interval '10 minutes' then return false;end if;
  delete from public.prod_native_voice_preinstall
    where installation_id=p_install and actor_id=p_actor and session_id=p_session and challenge_id=p_id
      and nonce=p_nonce and expires_at>clock_timestamp();
  if not found then return false;end if;
  return public.seed_prod_native_voice_install(p_install,p_actor,p_session,p_key,p_spki,p_session_expires);
end $$;

revoke all on function public.issue_prod_native_voice_preinstall(uuid,uuid,uuid,uuid,text,timestamptz),
 public.load_prod_native_voice_preinstall(uuid,uuid,uuid,uuid),
 public.finish_prod_native_voice_preinstall(uuid,uuid,uuid,uuid,text,text,text,timestamptz) from public,anon,authenticated;
grant execute on function public.issue_prod_native_voice_preinstall(uuid,uuid,uuid,uuid,text,timestamptz),
 public.load_prod_native_voice_preinstall(uuid,uuid,uuid,uuid),
 public.finish_prod_native_voice_preinstall(uuid,uuid,uuid,uuid,text,text,text,timestamptz) to service_role;
-- Once the pre-install boundary exists, a service client no longer has a
-- separate direct seed RPC; the function owner can invoke it transactionally.
revoke execute on function public.seed_prod_native_voice_install(uuid,uuid,uuid,text,text,timestamptz) from service_role;
