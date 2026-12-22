import { validThreadVoiceScope, type ThreadVoiceScope, type VerifiedThreadVoice } from "./threadVoiceAuthority";
import type { ThreadVoiceRuntime } from "./threadVoiceRuntime";

export const VOICE_V1 = "thread-voice:v1:";
const CAPABILITY_TTL_MS = 30_000;
const EVENTS = ["start", "accept", "decline", "hangup", "signal", "media"] as const;
type SocketPort = { id: string; connected: boolean; on: (event:string, handler:(payload?:unknown, ack?:(result:unknown)=>void)=>void)=>void };
type VerifiedSocketContext = { actorId: string; estateId?: string | null; homeId?: string | null; surface: ThreadVoiceScope["surface"] };
const read = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const fail = {ok:false,error:"not_available"};
const literal = (field: unknown) => typeof field === "string" && field.length <= 36 ? field : "";

// Caller passes an already authorized proof from the current inbox scope,
// no pilot pair fallback and no peer name / legacy home inference.
export function makeThreadVoiceCapability(scope: ThreadVoiceScope, grant: VerifiedThreadVoice | null, now=Date.now()) {
  if (!validThreadVoiceScope(scope) || !grant || grant.threadId!==scope.threadId || grant.pair.estateId!==scope.estateId || grant.pair.homeId!==scope.homeId) return null;
  const actor = scope.surface==="facility" ? grant.pair.facilityActorId : grant.pair.residentActorId;
  const peer = scope.surface==="facility" ? grant.pair.residentActorId : grant.pair.facilityActorId;
  if (actor!==scope.actorId || peer!==scope.peerId) return null;
  return {version:1 as const,mode:"standard" as const,threadId:scope.threadId,estateId:scope.estateId,homeId:scope.homeId,actorId:actor,peerId:peer,
    ...(grant.maintenance ? {maintenance:{...grant.maintenance}} : {}),
    canStart:true as const,canReceive:true as const,expiresAt:new Date(now+CAPABILITY_TTL_MS).toISOString()};
}

export function standardThreadVoicePacket(event:string, scope:{threadId:string;homeId:string}, body:Record<string,unknown>) {
  if (!["internal-call:incoming","internal-call:state","internal-call:signal","internal-call:history"].includes(event)) return null;
  return { event: VOICE_V1 + event.substring("internal-call:".length), body:{...body,threadId:scope.threadId,homeId:scope.homeId} };
}

/**
 * Adapter is deliberately not registered in shared realtime today. A future
 * caller must exclusively supply fresh authenticated/authorized socket
 * context and use an exact-socket publisher, never an estate/user room.
 */
export function attachThreadVoiceV1(socket:SocketPort, runtime:ThreadVoiceRuntime, context:()=>VerifiedSocketContext|null) {
  let binding: ThreadVoiceScope | null = null;
  let generation=0;
  const current = (scope:ThreadVoiceScope) => {
    const c=context();
    return socket.connected && c?.actorId===scope.actorId && c?.surface===scope.surface &&
      (!c.estateId || c.estateId===scope.estateId) && (!c.homeId || c.homeId===scope.homeId);
  };
  function reset(){
    generation++;
    binding=null;
    runtime.disconnect(socket.id);
  }
  socket.on(VOICE_V1+"register",(value,ack)=>{
    if (typeof ack!=="function" || binding) { ack?.(fail); return; }
    const c=context(), body=read(value);
    if (!c) {ack(fail);return;}
    const scope={actorId:c.actorId,surface:c.surface,estateId:literal(body.estateId),homeId:literal(body.homeId),
      threadId:literal(body.threadId),peerId:literal(body.peerId)};
    if (!current(scope)){ack(fail);return;}
    const stamp=++generation;
    binding=scope;
    void runtime.register(scope,socket.id,()=>generation===stamp&&current(scope)).then(result=>{
      if (generation!==stamp) {ack(fail);return;}
      if (!result.ok) reset();
      ack(result);
    }).catch(()=>{if(generation===stamp) reset();ack(fail);});
  });
  socket.on(VOICE_V1+"unregister",(value,ack)=>{
    if (typeof ack!=="function") return;
    if (!binding || read(value).threadId!==binding.threadId){ack(fail);return;}
    reset();ack({ok:true});
  });
  for(const event of EVENTS) socket.on(VOICE_V1+event,(payload,ack)=>{
    if(typeof ack!=="function")return;
    if(!binding || !current(binding) || read(payload).threadId!==binding.threadId){ack(fail);return;}
    void runtime.dispatch(socket.id,event,payload).then(result=>ack(result)).catch(()=>ack(fail));
  });
  socket.on("disconnect",reset);
  return {
    scopeChanged: (force = false) => { if (binding && (force || !current(binding))) reset(); },
    close: reset,
  };
}
