import {productionVoiceRuntimeGate} from "./productionVoiceRuntimeGate";
import type { CommunicationRtcConfig } from "../communications/communicationContracts";
import { InternalCallPilot, type CallHistoryEntry } from "./internalCallPilot";
import { integratedThreadVoiceEnabled, parseThreadVoiceDeviceCanary, productionDeviceCanaryAllows, threadVoiceEnabled, validThreadVoiceScope, type ThreadVoiceScope, type VerifiedThreadVoice } from "./threadVoiceAuthority";

type Event = "start" | "accept" | "decline" | "hangup" | "signal" | "media";
type Binding = { scope: ThreadVoiceScope; socketId: string; active: () => boolean; nativeCurrent?:()=>Promise<boolean>; cell?: Cell; ready?: boolean; iceSeat?: symbol; iceCount?: number; pendingIce?: number; touchedAt: number; displaced?: Binding; native?: true };
type Seat = { cell: Cell; key: symbol; expiresAt: number };
type NativePending = { callId:string; expires:number; caller:Binding; seat:Seat; idlePeer?:Binding };
type NativeClaim = {callId:string;threadId:string;estateId:string;homeId:string;expires:number;callerActorId:string;callee:{actorId:string}};
type Cell = { grant: VerifiedThreadVoice; engine: InternalCallPilot; claim?: Seat; pendingNative?:NativePending; expiresAt: number };
export type ThreadVoiceRuntimePorts = {
  authorize: (scope: ThreadVoiceScope) => Promise<VerifiedThreadVoice | null>;
  iceConfig: () => Promise<CommunicationRtcConfig>;
  publish: (socketId: string, event: string, body: Record<string, unknown>) => void;
  // Must persist via an exact-thread, idempotent server-only writer and
  // mint the missed notice only for the actual recipient. No client writes.
  diagnostic?: (event: VoiceDiagnostic) => void;
  wakeNative?: (socketId:string)=>Promise<{ok:true; callId:string; expiresAt:string}|false|null>;
  persist: (grant: VerifiedThreadVoice, entry: CallHistoryEntry) => Promise<boolean>;
};
const ACCEPT_RESULTS = new Set(["accepted","not_available","call_unavailable","thread_not_available","rtc_unavailable"]);
const END_REASONS = new Set(["unanswered","cancelled","declined","hangup","disconnected","native_wake_unavailable",
  "pilot_expired","pilot_timeout","no_longer_authorized","thread_not_available","rtc_unavailable"]);
type VoiceDiagnostic =
  | {stage:"accept";result:string}
  | {stage:"end";reason:string;accepted:boolean;bothMediaObserved:boolean};
const RATE_MS = 8_000;
const RPC_MS = 4_500;
const IDLE_MS = 5 * 60_000;
const MAX_SOCKETS = 2_000;
const MAX_CELLS = 1_000;
const denied = (error: string) => ({ok:false as const,error});
function bounded<T>(operation: () => Promise<T>): Promise<T | null> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(null), RPC_MS);
    timer.unref?.();
    void Promise.resolve().then(operation).then(value=>resolve(value),()=>resolve(null)).finally(()=>clearTimeout(timer));
  });
}
function sameGrant(left: VerifiedThreadVoice, right: VerifiedThreadVoice | null) {
  return Boolean(right && left.threadId === right.threadId && left.pair.estateId === right.pair.estateId &&
    left.pair.homeId === right.pair.homeId && left.pair.facilityActorId === right.pair.facilityActorId &&
    left.pair.residentActorId === right.pair.residentActorId &&
    left.maintenance?.requestId === right.maintenance?.requestId && left.maintenance?.assignmentId === right.maintenance?.assignmentId);
}

/**
 * Unwired, feature-flagged exact DM runtime for the first rollout cohort.
 * It reuses the reviewed audio-signaling state machine, not its global pair
 * config. One registered foreground socket per actor on this server. Before
 * multi-instance rollout, replace process-local actor locks with atomic
 * shared ownership or deliberately pin this service to one verified process.
 */
export class ThreadVoiceRuntime {
  private readonly sockets = new Map<string, Binding>();
  private readonly actors = new Map<string, Binding>();
  private readonly cells = new Map<string, Cell>();
  private readonly busy = new Map<string, Seat>();
  private readonly rate = new Map<string, number>();
  private readonly refreshing = new Map<VerifiedThreadVoice, Promise<boolean>>();
  private readonly timer: ReturnType<typeof setInterval>;
  private diagnosticCount = 0;
  private sweeping = false;
  private closed = false;
  private readonly enabled: boolean;

  constructor(private readonly ports: ThreadVoiceRuntimePorts, private readonly env: NodeJS.ProcessEnv = process.env) {
    this.enabled = threadVoiceEnabled(env);
    this.timer = setInterval(() => { void this.sweep(); }, 5_000);
    this.timer.unref?.();
  }

  private live(binding: Binding): boolean {
    return this.enabled && !this.closed && this.sockets.get(binding.socketId) === binding &&
      this.actors.get(binding.scope.actorId) === binding && binding.active();
  }

  private grantScope(grant: VerifiedThreadVoice, surface: "facility" | "consumer"): ThreadVoiceScope {
    const {pair, threadId} = grant;
    return { threadId, estateId: pair.estateId, homeId: pair.homeId, surface,
      actorId: surface === "facility" ? pair.facilityActorId : pair.residentActorId,
      peerId: surface === "facility" ? pair.residentActorId : pair.facilityActorId };
  }

  private stillAuthorized(grant: VerifiedThreadVoice): Promise<boolean> {
    const inFlight = this.refreshing.get(grant);
    if (inFlight) return inFlight;
    const check = Promise.all((["facility", "consumer"] as const).map(surface =>
      bounded(() => this.ports.authorize(this.grantScope(grant, surface)))))
      .then(async checked => {
        const bound=this.actors.get(grant.pair.residentActorId);
        const nativeOk=bound?.cell?.grant===grant&&bound.nativeCurrent?await bounded(bound.nativeCurrent):true;
        return this.enabled && !this.closed && nativeOk===true && checked.every(candidate => sameGrant(grant, candidate));
      })
      .finally(() => this.refreshing.delete(grant));
    this.refreshing.set(grant, check);
    return check;
  }

  private release(seat: Seat) {
    for (const actor of [seat.cell.grant.pair.facilityActorId, seat.cell.grant.pair.residentActorId]) {
      if (this.busy.get(actor)?.key === seat.key) this.busy.delete(actor);
    }
    if (seat.cell.claim?.key === seat.key) seat.cell.claim = undefined;
    if (seat.cell.pendingNative?.seat.key===seat.key) seat.cell.pendingNative=undefined;
  }

  private diagnose(grant:VerifiedThreadVoice,event:VoiceDiagnostic) {
    if(!this.ports.diagnostic || this.env.OYI_VERIFIED_THREAD_VOICE_PRIVATE_DIAGNOSTICS!=="true" ||
       this.diagnosticCount>=64 || !integratedThreadVoiceEnabled(this.env) ||
       !productionDeviceCanaryAllows(this.grantScope(grant,"facility"),{...this.env,NODE_ENV:"production"}))return;
    this.diagnosticCount++;
    try{
      const safe:VoiceDiagnostic=event.stage==="accept"
        ? {stage:"accept",result:ACCEPT_RESULTS.has(event.result)?event.result:"other"}
        : {stage:"end",reason:END_REASONS.has(event.reason)?event.reason:"other",
          accepted:event.accepted===true,bothMediaObserved:event.bothMediaObserved===true};
      this.ports.diagnostic(safe);
    }catch{}
  }

  private cellFor(grant: VerifiedThreadVoice): Cell | null {
    const prior = this.cells.get(grant.threadId);
    if (prior) return sameGrant(prior.grant, grant) ? prior : null;
    if (this.cells.size >= MAX_CELLS) return null;
    const cell: Cell = { grant, expiresAt: Date.now()+IDLE_MS, engine: new InternalCallPilot({
      pair: grant.pair, retryMs: 0, measureDuration: true, allowNativePendingSeat:this.nativeScope(this.grantScope(grant,"facility")),
      diagnoseEnd:(reason,accepted,bothMediaObserved)=>this.diagnose(grant,{stage:"end",reason,accepted,bothMediaObserved}),
      eligible: async () => this.stillAuthorized(grant),
      verifyThread: async (_, threadId) => threadId === grant.threadId && await this.stillAuthorized(grant),
      iceConfig: () => this.ports.iceConfig(),
      publish: (socketId, event, body) => {
        if (event === "internal-call:state" && body.state === "ended" && cell.claim) this.release(cell.claim);
        const binding = this.sockets.get(socketId);
        if (binding?.cell === cell && this.live(binding)) {
          try { this.ports.publish(socketId, event, {...body,threadId:grant.threadId,homeId:grant.pair.homeId}); } catch { /* malformed transport cannot keep a seat or crash the process */ }
        }
      },
      persistHistory: async (_, entry) => {
        if (entry.threadId !== grant.threadId || !await this.stillAuthorized(grant)) return false;
        return this.ports.persist(grant, entry);
      },
    }) };
    this.cells.set(grant.threadId, cell);
    return cell;
  }

  // actorId is supplied only by authentication. The realtime router (not yet
  // wired) must resolve its surface and verify foreground on the client.
  async register(scope: ThreadVoiceScope, socketId: string, active: () => boolean) {
    if (!this.enabled || this.closed || !active() || !validThreadVoiceScope(scope)) return denied("not_available");
    // A waking WebView must not steal the reserved native answering seat.
    // The native claim binds directly after installation proof; foreground
    // registration can retry after the existing call has terminated.
    if (this.sockets.has(socketId) || this.actors.has(scope.actorId) || this.busy.has(scope.actorId)) return denied("already_registered");
    if (this.sockets.size >= MAX_SOCKETS) return denied("temporarily_unavailable");
    const binding: Binding = { scope: {...scope}, socketId, active, touchedAt: Date.now() };
    this.sockets.set(socketId,binding);
    this.actors.set(scope.actorId,binding);
    const grant = await bounded(() => this.ports.authorize(binding.scope));
    try {
      if (!grant || !this.live(binding)) return denied("not_available");
      const canonical = this.grantScope(grant,scope.surface);
      if (canonical.threadId!==scope.threadId || canonical.estateId!==scope.estateId || canonical.homeId!==scope.homeId ||
        canonical.actorId!==scope.actorId || canonical.peerId!==scope.peerId) return denied("not_available");
      const cell = this.cellFor(grant);
      if (!cell) return denied("not_available");
      binding.cell = cell;
      const result = await cell.engine.dispatch(scope.actorId,socketId,"register", {
        surface:scope.surface, homeId:scope.homeId, threadId:scope.threadId,
      }, () => this.live(binding));
      if (!result.ok || !this.live(binding)) {
        this.disconnect(socketId,binding);
        return denied("not_available");
      }
      binding.ready = true;
      return {ok:true as const};
    } catch { return denied("not_available"); }
    finally { if (!binding.ready) this.disconnect(socketId,binding); }
  }

  private nativeScope(scope:ThreadVoiceScope) {
    const gate=parseThreadVoiceDeviceCanary(this.env);
    return !!gate && (this.env.OYI_NATIVE_VOIP_SANDBOX_ENABLED==="true"||!!productionVoiceRuntimeGate(this.env)) && integratedThreadVoiceEnabled(this.env) &&
      scope.surface==="facility" && scope.actorId===gate.facilityActorId && scope.peerId===gate.residentActorId &&
      scope.threadId===gate.threadId && scope.homeId===gate.homeId && scope.estateId===gate.estateId;
  }

  // Trusted orchestration only: no HTTP/socket route exposes a native start.
  async reserveNativeRinging(callerSocketId:string,deadline:number) {
    const caller=this.sockets.get(callerSocketId);
    if(!caller?.cell || !caller.ready || !this.live(caller) || !this.nativeScope(caller.scope) || !Number.isFinite(deadline)) return null;
    const {cell,scope}=caller;
    const now=Date.now();
    const idlePeer=this.actors.get(scope.peerId);
    if((idlePeer && (idlePeer.native || !idlePeer.ready || idlePeer.cell!==cell || !this.live(idlePeer))) || this.busy.has(scope.actorId) || this.busy.has(scope.peerId) ||
       now-(this.rate.get(scope.actorId)??0)<RATE_MS || deadline<=now) return null;
    const gate=parseThreadVoiceDeviceCanary(this.env);
    if(!gate) return null;
    const seat:Seat={cell,key:Symbol("native-ring-seat"),expiresAt:Math.min(gate.expires,deadline)};
    this.busy.set(scope.actorId,seat);
    this.busy.set(scope.peerId,seat);
    cell.claim=seat;
    const current=()=>this.live(caller)&&this.nativeScope(scope)&&(!this.actors.has(scope.peerId)||this.actors.get(scope.peerId)===idlePeer)&&
      cell.claim?.key===seat.key&&this.busy.get(scope.actorId)?.key===seat.key&&this.busy.get(scope.peerId)?.key===seat.key;
    let keep=false;
    try {
      const result=await cell.engine.stageNativeRingingSeat(callerSocketId,scope.threadId,seat.expiresAt,current,idlePeer?.socketId);
      if(!result.ok || !result.callId || !result.expiresAt) return null;
      if(!current()){cell.engine.cancelNativeRingingSeat(result.callId,true);return null;}
      const expires=Date.parse(result.expiresAt);
      cell.pendingNative={callId:result.callId,expires,caller,seat,idlePeer};
      keep=true;
      return {callId:result.callId,expires,scope:{...scope},...(cell.grant.maintenance?{maintenance:cell.grant.maintenance}:{})};
    }finally{if(!keep)this.release(seat);}
  }

  private pendingNative(scope:ThreadVoiceScope,callId:string,expires:number) {
    const cell=this.cells.get(scope.threadId), pending=cell?.pendingNative;
    return cell && pending && this.nativeScope(scope) && pending.callId===callId && pending.expires===expires &&
      expires>Date.now() && this.live(pending.caller) && (!this.actors.has(scope.peerId)||this.actors.get(scope.peerId)===pending.idlePeer) && cell.claim?.key===pending.seat.key &&
      this.busy.get(scope.actorId)?.key===pending.seat.key && this.busy.get(scope.peerId)?.key===pending.seat.key ? pending : undefined;
  }

  async verifyNativeRinging(scope:ThreadVoiceScope,callId:string,expires:number) {
    const pending=this.pendingNative(scope,callId,expires);
    if(!pending?.caller.cell) return false;
    return await this.stillAuthorized(pending.caller.cell.grant) && this.pendingNative(scope,callId,expires)===pending;
  }

  cancelNativeRinging(scope:ThreadVoiceScope,callId:string,silent=false) {
    const cell=this.cells.get(scope.threadId);
    if(!cell?.pendingNative || !this.nativeScope(scope) || cell.pendingNative.callId!==callId) return false;
    const pending=cell.pendingNative;
    const canceled=cell.engine.cancelNativeRingingSeat(callId,silent);
    if(canceled && silent)this.release(pending.seat);
    return canceled;
  }

  // The rendezvous calls this synchronously immediately after exact install
  // proof and atomic one-use claim validation, not from a socket event.
  bindNativeRinging(claim:NativeClaim,consumerSocketId:string,authenticatedActorId:string,active:()=>boolean,nativeCurrent?:()=>Promise<boolean>) {
    if(authenticatedActorId!==claim.callee.actorId || !active() || this.closed ||
      this.sockets.has(consumerSocketId) || this.sockets.size>=MAX_SOCKETS) return false;
    const scope={threadId:claim.threadId,estateId:claim.estateId,homeId:claim.homeId,
      actorId:claim.callerActorId,peerId:claim.callee.actorId,surface:"facility" as const};
    const pending=this.pendingNative(scope,claim.callId,claim.expires),cell=pending?.caller.cell;
    if(!pending||!cell) return false;
    const binding:Binding={scope:this.grantScope(cell.grant,"consumer"),socketId:consumerSocketId,active,nativeCurrent,cell,ready:true,touchedAt:Date.now(),native:true,displaced:this.actors.get(authenticatedActorId)};
    if(!cell.engine.bindNativeRingingSeat({...claim,calleeActorId:authenticatedActorId},consumerSocketId,
      ()=>this.pendingNative(scope,claim.callId,claim.expires)===pending && active(),binding.displaced?.socketId))return false;
    this.sockets.set(consumerSocketId,binding);
    this.actors.set(authenticatedActorId,binding);
    cell.pendingNative=undefined;
    // Same lease now represents the active conversation, bounded by canary.
    pending.seat.expiresAt=Math.min(Date.now()+6*60_000,parseThreadVoiceDeviceCanary(this.env)?.expires??Date.now());
    return true;
  }

  async dispatch(socketId: string, event: Event, body: unknown) {
    const binding = this.sockets.get(socketId);
    if (!binding?.cell || !binding.ready || !this.live(binding)) return denied("not_available");
    const { cell, scope } = binding;
    binding.touchedAt = Date.now();
    const payload = body && typeof body === "object" ? body as {threadId?:unknown;callId?:unknown;kind?:unknown} : {};
    if (payload.threadId !== scope.threadId) return denied("not_available");
    if (event !== "start") {
      // The primitive already gates offer/answer at authorization boundaries;
      // ICE has no directly trusted destination before this exact fresh check.
      if (event === "signal" && payload.kind === "ice") {
        const seat = cell.claim;
        if (!seat || (binding.pendingIce || 0) >= 24) return denied("not_available");
        if (binding.iceSeat !== seat.key) { binding.iceSeat = seat.key; binding.iceCount = 0; }
        if ((binding.iceCount || 0) >= 128) return denied("signal_limit");
        binding.iceCount = (binding.iceCount || 0)+1;
        binding.pendingIce = (binding.pendingIce || 0)+1;
        const allowed = await this.stillAuthorized(cell.grant);
        binding.pendingIce--;
        if (!allowed) { this.disconnect(socketId,binding); return denied("not_available"); }
        if (cell.claim?.key !== seat.key || !this.live(binding)) return denied("not_available");
      }
      try {
        const result=await cell.engine.dispatch(scope.actorId,socketId,event,body,()=>this.live(binding));
        if(event==="accept")this.diagnose(cell.grant,{stage:"accept",result:result.ok?"accepted":result.error});
        return result;
      } catch {
        if(event==="accept")this.diagnose(cell.grant,{stage:"accept",result:"not_available"});
        this.disconnect(socketId,binding); return denied("not_available");
      }
    }
    // Explicit start; request cannot override rail-scoped identities. No seat
    // or record if counterpart is unavailable; no querying other presence.
    if(scope.surface==="consumer"&&productionVoiceRuntimeGate(this.env)&&productionDeviceCanaryAllows(scope,{...this.env,NODE_ENV:"production"}))return denied("not_available"); // separate native outgoing gate not implemented
    const now = Date.now();
    if (now - (this.rate.get(scope.actorId) ?? 0) < RATE_MS) return denied("retry_later");
    const woken=this.nativeScope(scope)&&this.ports.wakeNative ? await this.ports.wakeNative(socketId) : null;
    this.rate.set(scope.actorId,now);
    if(woken===false)return denied("peer_not_ready"); // dispatch attempted; never ring twice
    if(woken)return {...woken,threadId:scope.threadId};
    const peer=this.actors.get(scope.peerId);
    if(!this.live(binding) || !peer?.ready || peer.native || peer.cell!==cell || !this.live(peer)) return denied("peer_not_ready");
    if (this.busy.has(scope.actorId) || this.busy.has(scope.peerId)) return denied("call_in_progress");
    const seat: Seat = { cell,key:Symbol("call-seat"),expiresAt:now+6*60_000 };
    this.busy.set(scope.actorId,seat);
    this.busy.set(scope.peerId,seat);
    cell.claim = seat;
    try {
      const result = await cell.engine.dispatch(scope.actorId,socketId,"start",{
        threadId:scope.threadId,homeId:scope.homeId,residentId:cell.grant.pair.residentActorId,
      },()=>this.live(binding) && this.live(peer) && cell.claim?.key===seat.key);
      if (!result.ok) this.release(seat);
      return result;
    } catch {
      this.release(seat);
      return denied("not_available");
    }
  }

  disconnect(socketId: string, expected?: Binding) {
    const binding = this.sockets.get(socketId);
    if (!binding || (expected && expected !== binding)) return;
    this.sockets.delete(socketId);
    if (this.actors.get(binding.scope.actorId) !== binding) return;
    this.actors.delete(binding.scope.actorId);
    binding.cell?.engine.disconnect(socketId);
    const restore=binding.displaced;
    if(restore && this.enabled && !this.closed && restore.cell===binding.cell && restore.active() &&
      this.sockets.get(restore.socketId)===restore && !this.actors.has(restore.scope.actorId)){
      restore.ready=false;
      restore.touchedAt=Date.now();
      this.actors.set(restore.scope.actorId,restore);
      void restore.cell?.engine.dispatch(restore.scope.actorId,restore.socketId,"register",{
        surface:restore.scope.surface,homeId:restore.scope.homeId,threadId:restore.scope.threadId,
      },()=>this.live(restore)).then(result=>{if(result.ok&&this.live(restore))restore.ready=true;else this.disconnect(restore.socketId,restore);},()=>this.disconnect(restore.socketId,restore));
    }
    if (binding.cell?.claim && (!binding.cell.pendingNative || binding.cell.pendingNative.caller===binding)) this.release(binding.cell.claim);
    if (binding.cell) binding.cell.expiresAt = Date.now()+IDLE_MS;
  }

  private async sweep() {
    if (this.sweeping || this.closed || !this.enabled) return;
    this.sweeping = true;
    try {
      const now=Date.now();
      for (const [actor,timestamp] of this.rate) if (now-timestamp>RATE_MS) this.rate.delete(actor);
      for (const binding of [...this.sockets.values()]) {
        if(this.actors.get(binding.scope.actorId)?.displaced===binding && binding.active())continue;
        if (!this.live(binding) || (!this.busy.has(binding.scope.actorId) && now-binding.touchedAt>IDLE_MS)) this.disconnect(binding.socketId,binding);
      }
      // Check active/ringing calls again even when no peer signaling arrives.
      const revalidate = async (cell: Cell) => {
        const seat = cell.claim;
        if (!seat) {
          if (cell.expiresAt < now && ![...this.sockets.values()].some(b=>b.cell===cell)) this.cells.delete(cell.grant.threadId);
          return;
        }
        if (now >= seat.expiresAt || !(await this.stillAuthorized(cell.grant))) {
          if (cell.claim?.key !== seat.key) return;
          for (const binding of [...this.sockets.values()]) if (binding.cell===cell) this.disconnect(binding.socketId,binding);
        }
      };
      const cells = [...this.cells.values()];
      for (let i=0;i<cells.length;i+=16) await Promise.all(cells.slice(i,i+16).map(revalidate));
    } finally { this.sweeping=false; }
  }

  close() {
    this.closed=true;
    clearInterval(this.timer);
    for (const id of this.sockets.keys()) this.disconnect(id);
    this.cells.clear();
    this.rate.clear();
  }
}
