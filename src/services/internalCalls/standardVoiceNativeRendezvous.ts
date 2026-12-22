import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { integratedThreadVoiceEnabled, parseThreadVoiceDeviceCanary, type ThreadVoiceScope } from "./threadVoiceAuthority";

// Foundation only: no HTTP/socket handlers, device persistence, or live sender.
const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const SECRET = /^[A-Za-z0-9_-]{43}$/;
const TOKEN = /^(?:[a-f0-9]{2}){16,128}$/;
const TOPIC = "com.ochiga.oyios.voip";
const RING_MAX_MS = 30_000;
const digest = (s:string) => createHash("sha256").update(s).digest();

export type NativeVoiceEnvelope = { v: 1; callId:string; expiresAt:string; handoff:string };
export type NativeInstallation = {
  actorId:string; sessionId:string; installationId:string; sandbox:true;
};
type NativeBinding = NativeInstallation & { token:string };
type Ticket = { callId:string; expires:number; scope:ThreadVoiceScope; binding:NativeBinding;
  hash:Buffer; used:boolean; revoked:boolean; redeemed?:boolean; previewed?:boolean };

type NativeSeatClaim = {
  callId:string; threadId:string; homeId:string; estateId:string; expires:number;
  callerActorId:string; callee:NativeInstallation;
};
type Ports = {
  // Each caller must derive the proof from a verified device-bound consumer
  // session, not raw client-supplied IDs or a regular notification token.
  verifyInstallation: (binding:NativeInstallation) => Promise<boolean>;
  // Must recheck exact role/membership and ownership of the live canonical
  // ringing seat owned by Facility, including its absolute deadline.
  verifyRinging: (scope:ThreadVoiceScope, callId:string, expires:number) => Promise<boolean>;
};

export class StandardVoiceNativeRendezvous {
  private native?:NativeBinding;
  private ticket?:Ticket;
  constructor(private readonly env:NodeJS.ProcessEnv, private readonly ports:Ports, private readonly now=Date.now) {}

  private allow() {
    return this.env.OYI_NATIVE_VOIP_SANDBOX_ENABLED === "true" &&
      integratedThreadVoiceEnabled(this.env) && parseThreadVoiceDeviceCanary(this.env,this.now()) || null;
  }

  private scopeAllowed(scope:ThreadVoiceScope) {
    const gate=this.allow();
    return !!gate && scope.surface==="facility" && scope.actorId===gate.facilityActorId && scope.peerId===gate.residentActorId &&
      scope.threadId===gate.threadId && scope.estateId===gate.estateId && scope.homeId===gate.homeId;
  }

  private matches(a:NativeInstallation,b?:NativeBinding) {
    return !!b && a.actorId===b.actorId && a.sessionId===b.sessionId && a.installationId===b.installationId && a.sandbox===true;
  }

  async register(proof:NativeInstallation, pushKitToken:string):Promise<boolean> {
    const gate = this.allow();
    if (!gate || proof.actorId!==gate.residentActorId || proof.sandbox!==true ||
        !ID.test(proof.sessionId) || !ID.test(proof.installationId) || !TOKEN.test(pushKitToken)) return false;
    const original=this.native;
    if (original && !this.matches(proof,original)) return false;
    if (!await this.ports.verifyInstallation(proof) || this.allow()?.residentActorId!==proof.actorId ||
        this.native!==original) return false;
    if (original?.token===pushKitToken) return true;
    this.native={...proof,token:pushKitToken};
    this.ticket=undefined;
    return true;
  }

  remove(verifiedProof:NativeInstallation):boolean {
    if (!this.matches(verifiedProof,this.native)) return false;
    this.native=undefined;
    this.ticket=undefined;
    return true;
  }

  async issue(scope:ThreadVoiceScope,callId:string,ringDeadline:number) {
    const gate=this.allow(), native=this.native, now=this.now();
    if (!gate || !native || !ID.test(callId) || native.actorId!==gate.residentActorId ||
      !this.scopeAllowed(scope) ||
      !Number.isFinite(ringDeadline) || ringDeadline<=now || ringDeadline-now>RING_MAX_MS || ringDeadline>gate.expires ||
      (this.ticket && this.ticket.expires>now)) return null;
    // Cancellation while asynchronous proof is pending must invalidate this attempt.
    const handoff=randomBytes(32).toString("base64url");
    const ticket:Ticket={callId,expires:ringDeadline,scope:{...scope},binding:native,hash:digest(handoff),used:false,revoked:false};
    this.ticket=ticket;
    let verified=false;
    const {actorId,sessionId,installationId,sandbox}=native;
    try { verified=await this.ports.verifyInstallation({actorId,sessionId,installationId,sandbox}) && await this.ports.verifyRinging(ticket.scope,callId,ringDeadline); }
    finally { if (!verified && this.ticket===ticket) ticket.used=true; }
    if (!verified || this.native!==native || this.ticket!==ticket || ticket.used || ticket.revoked || !this.scopeAllowed(ticket.scope) || ringDeadline<=this.now()) return null;
    return { token:native.token, topic:TOPIC as typeof TOPIC, sandbox:true as const, payload:{
      v:1,callId,expiresAt:new Date(ringDeadline).toISOString(),handoff
    } satisfies NativeVoiceEnvelope };
  }

  hasRegistration(){return !!this.native&&!!this.allow();}
  isWakeCurrent(callId:string){
    const t=this.ticket;
    return !!t && t.callId===callId && t.expires>this.now() && !t.revoked && !t.used && this.native===t.binding && this.scopeAllowed(t.scope);
  }
  wasRedeemed(callId:string){return this.ticket?.callId===callId && this.ticket.redeemed===true;}

  cancel(callId:string) {
    if (this.ticket?.callId===callId) this.ticket.revoked=true;
  }

  // One preview per ring, independent of the one-use answer handoff. The
  // returned predicate is checked again before sending metadata.
  async previewCaller(proof:NativeInstallation,callId:string,handoff:string) {
    const ticket=this.ticket;
    if(!ticket || ticket.previewed || !this.isWakeCurrent(callId) || !this.matches(proof,ticket.binding) ||
      !SECRET.test(handoff) || !timingSafeEqual(ticket.hash,digest(handoff)))return null;
    const current=()=>this.ticket===ticket && this.isWakeCurrent(callId);
    if(!await this.ports.verifyInstallation(proof) || !current() ||
       !await this.ports.verifyRinging(ticket.scope,ticket.callId,ticket.expires) ||
       !current() || ticket.previewed)return null;
    ticket.previewed=true;
    return {scope:{...ticket.scope},expires:ticket.expires,current,
      stillRinging:async()=>current() && await this.ports.verifyRinging(ticket.scope,ticket.callId,ticket.expires) && current()};
  }

  // This callback must synchronously compare and bind the *owning runtime's*
  // existing pending seat, rejecting active foreground collisions and any
  // changed call UUID/deadline/authority. It must not create a new call.
  async redeemAndAttach(verifiedProof:NativeInstallation, callId:string,handoff:string,
    bindExistingSeat:(claim:NativeSeatClaim)=>boolean) {
    return this.consume(verifiedProof,callId,handoff,bindExistingSeat);
  }

  private async consume(verifiedProof:NativeInstallation, callId:string,handoff:string,
    bindExistingSeat:(claim:NativeSeatClaim)=>boolean) {
    const t=this.ticket;
    if (!this.allow() || !t || t.used || t.revoked || t.callId!==callId || t.expires<=this.now() ||
      this.native!==t.binding || !this.matches(verifiedProof,t.binding) ||
      !SECRET.test(handoff) || !timingSafeEqual(t.hash,digest(handoff))) return null;
    t.used=true; // Atomic under the pinned single process, before asynchronous rechecks.
    const proofOK=await this.ports.verifyInstallation(verifiedProof);
    const ringOK=proofOK && await this.ports.verifyRinging(t.scope,t.callId,t.expires);
    if (!ringOK || t.revoked || !this.scopeAllowed(t.scope) || this.ticket!==t || this.native!==t.binding || t.expires<=this.now()) return null;
    // No await between the final checks and the synchronous exact-seat claim.
    // Scope stays server-side. A bound socket is not an answered call.
    const claim={callId:t.callId,threadId:t.scope.threadId,homeId:t.scope.homeId,estateId:t.scope.estateId,expires:t.expires};
    const {actorId,sessionId,installationId,sandbox}=t.binding;
    if(bindExistingSeat({...claim,callerActorId:t.scope.actorId,callee:{actorId,sessionId,installationId,sandbox}})!==true) return null;
    t.redeemed=true;
    return claim;
  }
}
