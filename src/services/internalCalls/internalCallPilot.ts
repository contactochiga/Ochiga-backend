import { randomUUID } from "node:crypto";
import type { CommunicationRtcConfig } from "../communications/communicationContracts";
import { pilotThreadId } from "./internalCallThreadScope";

export type PilotPair = { estateId: string; homeId: string; facilityActorId: string; residentActorId: string };
type Surface = "facility" | "consumer";
type Event = "register" | "unregister" | "start" | "accept" | "decline" | "hangup" | "signal" | "media";
type SignalKind = "offer" | "answer" | "ice";
type Call = { id: string; threadId: string | null; caller: string; callee: string; callerId: string; phase: "ringing" | "accepted"; expires: number; offer: boolean; answer: boolean; signalCount: number; nativePending?: boolean; media?: { connected: Set<string>; since?: number; total: number; observed: boolean }; timer: ReturnType<typeof setTimeout> };
type Ack = { ok: true; callId?: string; expiresAt?: string; threadId?: string } | { ok: false; error: string };
export type CallHistoryOutcome = "missed" | "cancelled" | "declined" | "accepted" | "interrupted";
export type CallHistoryEntry = { callId: string; threadId: string; callerId: string; endedAt: string; outcome: CallHistoryOutcome; durationSeconds?: number };
type Json = Record<string, unknown>;
type PilotOptions = {
  pair: PilotPair;
  eligible: (pair: PilotPair) => Promise<boolean>;
  verifyThread?: (pair: PilotPair, threadId: string) => Promise<boolean>;
  resolveThread?: (pair: PilotPair) => Promise<string | null>;
  persistHistory?: (pair: PilotPair, record: CallHistoryEntry) => Promise<boolean>;
  iceConfig: () => Promise<CommunicationRtcConfig>;
  publish: (socketId: string, event: string, body: Record<string, unknown>) => void;
  diagnoseEnd?: (reason: string, accepted: boolean, bothMediaObserved: boolean) => void;
  measureDuration?: boolean;
  allowNativePendingSeat?: boolean;
  ringMs?: number;
  durationMs?: number;
  retryMs?: number;
  deadline?: number;
};

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const record = (value: unknown): Json => value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
const good = (): Ack => ({ ok: true });
const fail = (error: string): Ack => ({ ok: false, error });

export function getPilotPair(env: NodeJS.ProcessEnv): PilotPair | null {
  if (env.OYI_INTERNAL_CALL_PILOT_ENABLED !== "true") return null;
  try {
    const value = record(JSON.parse(env.OYI_INTERNAL_CALL_PILOT_PAIR || "{}"));
    const { estateId, homeId, facilityActorId, residentActorId } = value;
    if (typeof estateId !== "string" || typeof homeId !== "string" || typeof facilityActorId !== "string" || typeof residentActorId !== "string") return null;
    if (![estateId, homeId, facilityActorId, residentActorId].every(x => uuid.test(x)) || facilityActorId.toLowerCase() === residentActorId.toLowerCase()) return null;
    return { estateId: estateId.toLowerCase(), homeId: homeId.toLowerCase(), facilityActorId: facilityActorId.toLowerCase(), residentActorId: residentActorId.toLowerCase() };
  } catch {
    return null;
  }
}

export function getPilotDeadline(env: NodeJS.ProcessEnv, now = Date.now()): number | null {
  const value = String(env.OYI_INTERNAL_CALL_PILOT_EXPIRES_AT || "");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && timestamp > now && timestamp <= now + 4 * 60 * 60 * 1000 ? timestamp : null;
}

function audioSignal(kind: SignalKind, value: unknown): Json | null {
  const body = record(value);
  if (kind === "ice") {
    const { candidate, sdpMid, sdpMLineIndex, usernameFragment } = body;
    if (typeof candidate !== "string" || candidate.length > 2048 || !/^candidate:/i.test(candidate)) return null;
    if (sdpMid != null && (typeof sdpMid !== "string" || sdpMid.length > 64)) return null;
    if (sdpMLineIndex != null && (typeof sdpMLineIndex !== "number" || !Number.isInteger(sdpMLineIndex) || sdpMLineIndex !== 0)) return null;
    if (usernameFragment != null && (typeof usernameFragment !== "string" || usernameFragment.length > 256)) return null;
    if (sdpMid == null && sdpMLineIndex == null) return null;
    return { candidate, sdpMid, sdpMLineIndex, usernameFragment };
  }
  if (body.type !== kind || typeof body.sdp !== "string" || body.sdp.length > 24_000) return null;
  const media = body.sdp.split(/\r?\n/).filter(line => /^m=/i.test(line));
  if (media.length !== 1 || !/^m=audio\s/i.test(media[0])) return null;
  return { type: kind, sdp: body.sdp };
}

/**
 * Deliberately a single-process, foreground-only pilot. No personal phone
 * numbers, provider dial-out, recordings, or stored session/SDP/ICE data.
 * Exact socket delivery: the generic user rooms may include staff observers.
 */
export class InternalCallPilot {
  private readonly sockets = new Map<Surface, string>();
  private facilityReceiveThread: string | null = null;
  private readonly registering = new Map<string, symbol>();
  private call: Call | null = null;
  private lastStart = 0;

  constructor(private readonly options: PilotOptions) {}

  private expired() {
    return this.options.deadline !== undefined && Date.now() >= this.options.deadline;
  }

  private surface(actorId: string): Surface | null {
    if (actorId === this.options.pair.facilityActorId) return "facility";
    if (actorId === this.options.pair.residentActorId) return "consumer";
    return null;
  }

  private setTimer(callId: string, ms: number, reason: string) {
    const timer = setTimeout(() => {
      if (this.call?.id === callId) this.finish(reason);
    }, ms);
    timer.unref?.();
    return timer;
  }

  private notify(call: Call, body: Json) {
    for (const target of [call.caller, call.callee]) {
      this.options.publish(target, "internal-call:state", { callId: call.id, homeId: this.options.pair.homeId, ...(call.threadId ? { threadId: call.threadId } : {}), ...body });
    }
  }

  private finish(reason: string) {
    const call = this.call;
    if (!call) return;
    this.call = null;
    clearTimeout(call.timer);
    try { this.options.diagnoseEnd?.(reason,call.phase==="accepted",call.media?.observed===true); } catch {}
    this.notify(call, { state: "ended", reason });
    if (call.threadId && this.options.persistHistory) {
      const outcome = reason === "unanswered" && !call.nativePending ? "missed" : reason === "cancelled" ? "cancelled"
        : reason === "declined" ? "declined" : call.phase === "accepted" && reason === "hangup" ? "accepted" : "interrupted";
      const entry: CallHistoryEntry = { callId: call.id, threadId: call.threadId, callerId: call.callerId, endedAt: new Date().toISOString(), outcome };
      if (call.media?.observed && (outcome === "accepted" || outcome === "interrupted")) {
        const m = call.media;
        entry.durationSeconds = Math.min(300, Math.max(0, Math.floor((m.total +
          (m.since === undefined ? 0 : performance.now() - m.since)) / 1000)));
      }
      void this.options.persistHistory(this.options.pair, entry).then(stored => {
        if (stored) for (const target of [call.caller, call.callee]) this.options.publish(target, "internal-call:history", { callId: entry.callId, threadId: entry.threadId });
      }).catch(() => { /* durable write failure never invents a history item */ });
    }
  }

  disconnect(socketId: string) {
    // Also cancels an in-flight registration if the socket closes during its
    // async authority check; an ephemeral socket must not reserve a seat.
    this.registering.delete(socketId);
    for (const [surface, id] of this.sockets) if (id === socketId) {
      this.sockets.delete(surface);
      if (surface === "facility") this.facilityReceiveThread = null;
    }
    if (this.call?.caller === socketId || this.call?.callee === socketId) this.finish("disconnected");
  }

  // Internal-only seam for the standard runtime. The caller must already own
  // the shared two-actor process lease; no socket event exposes this method.
  async stageNativeRingingSeat(facilitySocketId:string, threadId:string, deadline:number,
    stillOwnsLease:()=>boolean, idleConsumerSocketId?:string):Promise<Ack> {
    const current=()=>!this.expired() && stillOwnsLease() && !this.call &&
      this.sockets.get("facility")===facilitySocketId && this.facilityReceiveThread===threadId &&
      (this.sockets.get("consumer")===undefined || this.sockets.get("consumer")===idleConsumerSocketId);
    if(!this.options.allowNativePendingSeat || !pilotThreadId(threadId) || !Number.isFinite(deadline) || !current())return fail("not_available");
    if(!await this.options.eligible(this.options.pair) || !await this.options.verifyThread?.(this.options.pair,threadId) ||
      !current())return fail("not_available");
    const now=Date.now(),ms=Math.min(this.options.ringMs??30_000,deadline-now,(this.options.deadline??Infinity)-now);
    if(ms<=0 || now-this.lastStart<(this.options.retryMs??8000))return fail("not_available");
    const id=randomUUID(), expires=now+ms;
    this.lastStart=now;
    this.call={id,threadId,caller:facilitySocketId,callee:`native-pending:${id}`,callerId:this.options.pair.facilityActorId,
      phase:"ringing",expires,offer:false,answer:false,signalCount:0,nativePending:true,timer:this.setTimer(id,ms,"unanswered")};
    // No generic publish to a device/user room, no SDP and no local fake.
    return {ok:true,callId:id,threadId,expiresAt:new Date(expires).toISOString()};
  }

  // Final synchronous check + transfer in the SAME call object. The runtime
  // proves current authorized scope and installation, owns both busy seats,
  // and must pair this with its exact native socket-map update in this turn.
  bindNativeRingingSeat(scope:{
    callId:string; threadId:string; estateId:string; homeId:string;
    callerActorId:string; calleeActorId:string; expires:number;
  }, consumerSocketId:string, stillOwnsVerifiedLease:()=>boolean, idleConsumerSocketId?:string) {
    const call=this.call, pair=this.options.pair;
    if(!this.options.allowNativePendingSeat || this.expired() || !call?.nativePending || call.phase!=="ringing" ||
      !stillOwnsVerifiedLease() || Date.now()>=call.expires || !consumerSocketId || consumerSocketId===call.caller ||
      consumerSocketId.startsWith("native-pending:") || (this.sockets.has("consumer") && this.sockets.get("consumer")!==idleConsumerSocketId) ||
      this.sockets.get("facility")!==call.caller || this.facilityReceiveThread!==call.threadId ||
      scope.callId!==call.id || scope.threadId!==call.threadId || scope.expires!==call.expires ||
      scope.estateId!==pair.estateId || scope.homeId!==pair.homeId ||
      scope.callerActorId!==pair.facilityActorId || scope.calleeActorId!==pair.residentActorId) return false;
    call.callee=consumerSocketId;
    call.nativePending=false;
    this.sockets.set("consumer",consumerSocketId);
    return true;
  }

  cancelNativeRingingSeat(callId:string, silent=false) {
    if(!this.options.allowNativePendingSeat || this.call?.id!==callId || !this.call.nativePending) return false;
    if(silent){clearTimeout(this.call.timer);this.call=null;}
    else this.finish("native_wake_unavailable");
    return true;
  }

  async dispatch(actorId: string, socketId: string, event: Event, payload: unknown, isConnected = () => true): Promise<Ack> {
    const surface = this.surface(actorId);
    if (!surface || !isConnected()) return fail("not_available");
    if (this.expired()) { if (this.call) this.finish("pilot_expired"); return fail("not_available"); }
    const body = record(payload);
    if (event === "register") {
      if (body.surface !== surface || (surface === "consumer" && body.homeId !== this.options.pair.homeId)) return fail("not_available");
      const attempt = Symbol("pilot-registration");
      this.registering.set(socketId, attempt);
      try {
        if (!await this.options.eligible(this.options.pair) || !isConnected() || this.expired() || this.registering.get(socketId) !== attempt) return fail("not_available");
        const facilityThread = surface === "facility" ? pilotThreadId(body.threadId) : null;
        if (surface === "facility" && body.threadId !== undefined &&
          (!facilityThread || body.homeId !== this.options.pair.homeId ||
            !await this.options.verifyThread?.(this.options.pair, facilityThread))) return fail("thread_not_available");
        if (!isConnected() || this.expired() || this.registering.get(socketId) !== attempt) return fail("not_available");
        const existing = this.sockets.get(surface);
        if (existing && existing !== socketId) return fail("test_session_already_enabled");
        this.sockets.set(surface, socketId);
        if (surface === "facility") this.facilityReceiveThread = facilityThread;
        return good();
      } finally {
        if (this.registering.get(socketId) === attempt) this.registering.delete(socketId);
      }
    }
    if (event === "unregister") {
      this.disconnect(socketId);
      return good();
    }
    if (this.sockets.get(surface) !== socketId) return fail("not_registered");
    if (event === "start") {
      if (body.homeId !== this.options.pair.homeId || body.residentId !== this.options.pair.residentActorId) return fail("not_available");
      if (this.call) return fail("call_in_progress");
      if (Date.now() - this.lastStart < (this.options.retryMs ?? 8000)) return fail("retry_later");
      if (!await this.options.eligible(this.options.pair) || !isConnected() || this.expired() || this.sockets.get(surface) !== socketId) return fail("not_available");
      let threadId = pilotThreadId(body.threadId);
      // An explicit thread context never falls back to Buildings authority.
      if ((surface === "consumer" || body.threadId !== undefined) && (!threadId || !await this.options.verifyThread?.(this.options.pair, threadId))) return fail("thread_not_available");
      if (surface === "facility" && body.threadId === undefined && this.options.resolveThread) threadId = await this.options.resolveThread(this.options.pair);
      if (!isConnected() || this.expired() || this.sockets.get(surface) !== socketId) return fail("not_available");
      const callee = this.sockets.get(surface === "consumer" ? "facility" : "consumer");
      if (!callee || (surface === "consumer" && this.facilityReceiveThread !== threadId)) {
        return fail(surface === "consumer" ? "facility_not_ready" : "resident_not_ready");
      }
      if (this.call) return fail("call_in_progress");
      const id = randomUUID();
      const ms = Math.min(this.options.ringMs ?? 30000, (this.options.deadline ?? Infinity) - Date.now());
      if (ms <= 0) return fail("not_available");
      const now = Date.now();
      this.lastStart = now;
      const expires = now + ms;
      this.call = { id, threadId, caller: socketId, callee, callerId: actorId, expires, phase: "ringing", offer: false, answer: false, signalCount: 0, timer: this.setTimer(id, ms, "unanswered") };
      const expiresAt = new Date(expires).toISOString();
      this.options.publish(callee, "internal-call:incoming", { callId: id, callerId: actorId, homeId: this.options.pair.homeId, expiresAt, ...(threadId ? { threadId } : {}) });
      return { ok: true, callId: id, expiresAt, ...(threadId ? { threadId } : {}) };
    }
    const call = this.call;
    if (!call || body.callId !== call.id || ![call.caller, call.callee].includes(socketId)) return fail("call_unavailable");
    if (call.expires <= Date.now()) {
      this.finish(call.phase === "ringing" ? "unanswered" : "pilot_timeout");
      return fail("call_unavailable");
    }
    if (event === "media") {
      if (!this.options.measureDuration || !isConnected() || call.phase !== "accepted" || !call.answer ||
          (body.state !== "connected" && body.state !== "reconnecting")) return fail("not_available");
      const m = call.media ??= { connected: new Set<string>(), total: 0, observed: false };
      const now = performance.now();
      if (body.state === "connected") {
        m.connected.add(socketId);
        if (m.connected.size === 2 && m.since === undefined) { m.since = now; m.observed = true; }
      } else {
        m.connected.delete(socketId);
        if (m.since !== undefined) { m.total += now - m.since; m.since = undefined; }
      }
      return good();
    }
    if (event === "hangup") {
      this.finish(call.phase === "ringing" ? "cancelled" : "hangup");
      return good();
    }
    if (event === "decline") {
      if (socketId !== call.callee || call.phase !== "ringing") return fail("call_unavailable");
      this.finish("declined");
      return good();
    }
    if (event === "accept") {
      if (socketId !== call.callee || call.phase !== "ringing") return fail("call_unavailable");
      if (!await this.options.eligible(this.options.pair)) {
        if (this.call === call) this.finish("no_longer_authorized");
        return fail("not_available");
      }
      if (call.threadId && !await this.options.verifyThread?.(this.options.pair, call.threadId)) {
        if (this.call === call) this.finish("thread_not_available");
        return fail("thread_not_available");
      }
      let ice: CommunicationRtcConfig;
      try { ice = await this.options.iceConfig(); }
      catch {
        if (this.call === call) this.finish("rtc_unavailable");
        return fail("rtc_unavailable");
      }
      if (call.threadId && !await this.options.verifyThread?.(this.options.pair, call.threadId)) {
        if (this.call === call) this.finish("thread_not_available");
        return fail("thread_not_available");
      }
      if (this.call !== call || call.phase !== "ringing" || call.expires <= Date.now() || !isConnected()) return fail("call_unavailable");
      clearTimeout(call.timer);
      const ms = Math.min(this.options.durationMs ?? 300000, (this.options.deadline ?? Infinity) - Date.now());
      if (ms <= 0) { this.finish("pilot_expired"); return fail("not_available"); }
      call.expires = Date.now() + ms;
      call.phase = "accepted";
      call.timer = this.setTimer(call.id, ms, "pilot_timeout");
      this.notify(call, { state: "accepted", ice, expiresAt: new Date(call.expires).toISOString() });
      return good();
    }
    if (event !== "signal" || call.phase !== "accepted") return fail("call_not_accepted");
    const kind = body.kind;
    if (kind !== "offer" && kind !== "answer" && kind !== "ice") return fail("invalid_signal");
    if (kind === "offer" && (socketId !== call.caller || call.offer)) return fail("invalid_signal_order");
    if (kind === "answer" && (socketId !== call.callee || !call.offer || call.answer)) return fail("invalid_signal_order");
    if (kind === "ice" && (!call.offer || (socketId === call.callee && !call.answer))) return fail("invalid_signal_order");
    if (call.signalCount >= 128) return fail("signal_limit");
    const data = audioSignal(kind, body.data);
    if (!data) return fail("invalid_signal");
    if (kind !== "ice") {
      if (!await this.options.eligible(this.options.pair)) {
        if (this.call === call) this.finish("no_longer_authorized");
        return fail("not_available");
      }
      if (this.call !== call || !isConnected() || this.expired() || call.expires <= Date.now() || (kind === "offer" ? call.offer : call.answer)) return fail("call_unavailable");
      if (kind === "offer") call.offer = true;
      else call.answer = true;
    }
    call.signalCount++;
    this.options.publish(socketId === call.caller ? call.callee : call.caller, "internal-call:signal", { callId: call.id, ...(call.threadId ? { threadId: call.threadId } : {}), kind, data });
    return good();
  }
}
