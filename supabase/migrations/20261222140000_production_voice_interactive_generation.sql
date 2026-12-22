begin;
create table public.production_voice_interactive_generations(
 generation_id uuid primary key, actor_id uuid not null, created_at timestamptz not null default clock_timestamp(),
 expires_at timestamptz not null, authority_epoch bigint not null, revoked_at timestamptz,
 voice_session_id uuid unique references public.production_voice_sessions,
 check(expires_at>created_at and expires_at<=created_at+interval '30 days')
);
alter table public.production_voice_interactive_generations enable row level security;
revoke all on public.production_voice_interactive_generations from public,anon,authenticated,service_role;
create function public.start_production_voice_interactive_generation(g uuid,a uuid,ex timestamptz)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
begin
 perform 1 from public.users where id=a and account_status='active' for share;
 if not found or ex<=clock_timestamp() or ex>clock_timestamp()+interval '30 days' then return false;end if;
 insert into public.production_voice_interactive_generations(generation_id,actor_id,expires_at,authority_epoch)
 values(g,a,ex,public.production_voice_actor_epoch(a));
 return true;
 exception when unique_violation or check_violation then return false;
end $$;
create function public.bind_production_voice_interactive_generation(g uuid,a uuid,p jsonb,ex timestamptz)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare x public.production_voice_interactive_generations%rowtype; s public.production_voice_sessions%rowtype;
begin
 select * into x from public.production_voice_interactive_generations where generation_id=g for update;
 if not found or x.actor_id<>a or x.revoked_at is not null or x.expires_at<=clock_timestamp()
 or x.authority_epoch<>public.production_voice_actor_epoch(a) or a::text<>p->>'actorId' or ex>x.expires_at then return null;end if;
 if x.voice_session_id is null then
   if not public.start_production_voice_session(p,ex) then return null;end if;
   update public.production_voice_interactive_generations set voice_session_id=(p->>'sessionId')::uuid where generation_id=g;
 else
   select * into s from public.production_voice_sessions where session_id=x.voice_session_id for update;
   if not found or s.revoked_at is not null or s.expires_at<=clock_timestamp() or s.authority_epoch<>public.production_voice_actor_epoch(a)
   or s.installation_id::text<>p->>'installationId' or s.estate_id::text<>p->>'estateId' or s.home_id::text<>p->>'homeId' or s.surface<>p->>'surface'
   or not public.production_voice_scope_current(s.actor_id,s.estate_id,s.home_id,s.surface) then return null;end if;
 end if;
 select * into s from public.production_voice_sessions where session_id=(select voice_session_id from public.production_voice_interactive_generations where generation_id=g);
 return jsonb_build_object('actorId',s.actor_id,'estateId',s.estate_id,'homeId',s.home_id,'installationId',s.installation_id,'sessionId',s.session_id,'surface',s.surface,'expires',(extract(epoch from s.expires_at)*1000)::bigint);
 exception when invalid_text_representation or unique_violation or check_violation then return null;
end $$;
create function public.revoke_production_voice_interactive_generation(g uuid,a uuid)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare x public.production_voice_interactive_generations%rowtype; s public.production_voice_sessions%rowtype;
begin
 select * into x from public.production_voice_interactive_generations where generation_id=g for update;
 if not found or x.actor_id<>a then return false;end if;
 update public.production_voice_interactive_generations set revoked_at=coalesce(revoked_at,clock_timestamp()) where generation_id=g;
 if x.voice_session_id is not null then
   update public.production_voice_sessions set revoked_at=coalesce(revoked_at,clock_timestamp()) where session_id=x.voice_session_id;
   update public.production_voice_installations set revoked_at=coalesce(revoked_at,clock_timestamp()) where session_id=x.voice_session_id;
 end if;
 return true;
end $$;
revoke all on function public.start_production_voice_interactive_generation(uuid,uuid,timestamptz),
 public.bind_production_voice_interactive_generation(uuid,uuid,jsonb,timestamptz),public.revoke_production_voice_interactive_generation(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.start_production_voice_interactive_generation(uuid,uuid,timestamptz),
 public.bind_production_voice_interactive_generation(uuid,uuid,jsonb,timestamptz),public.revoke_production_voice_interactive_generation(uuid,uuid) to service_role;
commit;
