begin;
-- Service-only exact installation proof material for the single process
-- that already owns a pending ringing seat. No generic directory.
create function public.read_production_voice_handoff_seat(sid uuid,i uuid,k text,t text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare s public.production_voice_sessions%rowtype;p jsonb; spki text; lease_expires timestamptz;
begin
 select * into s from public.production_voice_sessions where session_id=sid and installation_id=i for update;
 if not found then return null;end if;
 p:=jsonb_build_object('actorId',s.actor_id,'estateId',s.estate_id,'homeId',s.home_id,'installationId',i,'sessionId',sid,'surface',s.surface,'expires',(extract(epoch from s.expires_at)*1000)::bigint);
 if not public.production_voice_delivery_lease_current(p,k) then return null;end if;
 perform 1 from public.production_voice_installations x where x.session_id=sid and x.installation_id=i and x.key_digest=k and x.token_digest=t and x.revoked_at is null for share;
 if not found then return null;end if;
 select l.spki,l.expires_at into spki,lease_expires from public.production_voice_delivery_leases l where l.session_id=sid and l.installation_id=i and l.key_digest=k and l.revoked_at is null and l.expires_at>clock_timestamp();
 if not found then return null;end if;
 return jsonb_build_object('session',p,'spki',spki,'leaseExpires',floor(extract(epoch from lease_expires)*1000)::bigint);
end $$;
revoke all on function public.read_production_voice_handoff_seat(uuid,uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.read_production_voice_handoff_seat(uuid,uuid,text,text) to service_role;
commit;
