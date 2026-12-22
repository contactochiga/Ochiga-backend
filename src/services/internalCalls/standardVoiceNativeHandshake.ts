import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import type { NativePilotSession, StandardVoiceNativeGeneration } from "./standardVoiceNativeGeneration";
import type { StandardVoiceInstallProof } from "./standardVoiceInstallProof";
import type { NativeInstallation, StandardVoiceNativeRendezvous } from "./standardVoiceNativeRendezvous";
import type { ThreadVoiceRuntime } from "./threadVoiceRuntime";

const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const B64=/^[A-Za-z0-9_-]+$/;
const MAX_BYTES=32_768;
const MAX_COMMANDS=256;
const NONCE_MS=10_000;
const events=["accept","signal","media","hangup"] as const;
type Frame=Record<string,unknown>;
type Bound={callId:string;threadId:string;homeId:string;estateId:string;expires:number};
type Wire={send(frame:Frame):void;close():void;isOpen():boolean};
export type NativeCallerIdentityScope={threadId:string;estateId:string;homeId:string;callerId:string;recipientId:string};
type NativeCallerIdentity={displayName:string;estateRoleLabel?:string};
type Ports={
  callerIdentity?:(scope:NativeCallerIdentityScope,signal:AbortSignal)=>Promise<NativeCallerIdentity|null>;
  generation:Pick<StandardVoiceNativeGeneration,"authenticate"|"isCurrent">;
  enrollment:Pick<StandardVoiceInstallProof,"verifyRegistered">;
  rendezvous:Pick<StandardVoiceNativeRendezvous,"redeemAndAttach"> & Partial<Pick<StandardVoiceNativeRendezvous,"previewCaller">>;
  runtime:Pick<ThreadVoiceRuntime,"bindNativeRinging"|"dispatch"|"disconnect">;
  // Load the exact operator-pinned public key obtained at test enrollment;
  // never use a peer-supplied key from a socket frame.
  pinnedPublicKeySpki:Buffer;
  pinnedPublicKeySha256:string;
};
type Open={
  // Supplied exclusively by a trusted future HTTP upgrade authenticator;
  // headers/ordinary bearer are never enough without the short generation
  // and freshly challenge-proven pinned private key. No Origin shortcuts.
  authenticatedActorId:string;
  nativeToken:string;
  installationId:string;
  socketId:string;
  activeAuth():boolean;
  wire:Wire;
};
function object(v:unknown):Frame|null {
  return v && typeof v==="object" && !Array.isArray(v) ? v as Frame : null;
}

/** Dormant composition, not a WebSocket/HTTP server or credential lookup. */
export async function openStandardVoiceNativeHandshake(input:Open,ports:Ports,now=Date.now) {
  if(!input.activeAuth()||!input.wire.isOpen())return null;
  const session=await ports.generation.authenticate(input.authenticatedActorId,input.installationId,input.nativeToken);
  if(!session||!input.activeAuth()||!input.wire.isOpen()||session.expires<=now())return null;
  const g:NativePilotSession=session;
  const digest=createHash("sha256").update(ports.pinnedPublicKeySpki).digest("hex");
  if(digest!==ports.pinnedPublicKeySha256)return null;
  let publicKey: ReturnType<typeof createPublicKey>;
  try {
    publicKey=createPublicKey({key:ports.pinnedPublicKeySpki,format:"der",type:"spki"});
    if(publicKey.asymmetricKeyType!=="ec"||publicKey.asymmetricKeyDetails?.namedCurve!=="prime256v1")return null;
  } catch {return null;}
  const proof:NativeInstallation={actorId:g.actorId,sessionId:g.sessionId,installationId:input.installationId,sandbox:true};
  let bound:Bound|null=null, closed=false, tried=false, boundRuntime=false, commandCount=0;
  const commandIds=new Set<string>();
  let depth=0, queue=Promise.resolve(), checking=false;
  const nonce=randomBytes(32).toString("base64url"), deadline=Math.min(now()+NONCE_MS,g.expires);
  const active=()=>!closed&&now()<g.expires&&input.activeAuth()&&input.wire.isOpen();
  const send=(frame:Frame)=>{if(active())input.wire.send({v:1,...frame});};
  function close(){
    if(closed)return;
    closed=true;
    clearTimeout(proofTimer);
    clearTimeout(expiryTimer);
    clearInterval(sessionTimer);
    if(boundRuntime)ports.runtime.disconnect(input.socketId);
    input.wire.close();
  }
  const proofTimer=setTimeout(close,Math.max(0,deadline-now()));proofTimer.unref?.();
  const expiryTimer=setTimeout(close,Math.max(0,g.expires-now()));expiryTimer.unref?.();
  const sessionTimer=setInterval(()=>{
    if(closed||checking)return;
    checking=true;
    void sessionCurrent(g).then(ok=>ok && (!bound || ports.enrollment.verifyRegistered(proof))).then(ok=>{if(!ok||!active())close();}).catch(close).finally(()=>{checking=false;});
  },2_000);sessionTimer.unref?.();
  function rejected(requestId:string){send({t:"ack",requestId,ok:false,error:"not_available"});}
  function sessionCurrent(session:NativePilotSession) {
    return ports.generation.isCurrent(session);
  }
  try { send({t:"challenge",challenge:nonce,expiresAt:new Date(deadline).toISOString()}); } catch {close();return null;}
  async function resolveIdentity(scope:NativeCallerIdentityScope,maxDeadline:number):Promise<NativeCallerIdentity|null>{
    if(!ports.callerIdentity || maxDeadline-now()<=500)return null;
    const abort=new AbortController();
    let timer:ReturnType<typeof setTimeout>|undefined;
    try{
      const value=await Promise.race([
        ports.callerIdentity(scope,abort.signal),
        new Promise<null>(resolve=>{timer=setTimeout(()=>{abort.abort();resolve(null);},Math.min(1500,maxDeadline-now()-500));})
      ]);
      const clean=(raw:unknown)=>typeof raw==="string" && raw.length<=160 &&
        !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(raw) && raw.trim() ? raw.trim() : null;
      const displayName=clean(value?.displayName),estateRoleLabel=clean(value?.estateRoleLabel);
      return displayName ? {displayName,...(estateRoleLabel?{estateRoleLabel}:{})} : null;
    }catch{return null;}
    finally{if(timer)clearTimeout(timer);}
  }
  async function receiveFrame(raw:string) {
      if(!active()){close();return;}
      let f:Frame|null;
      try { f=object(JSON.parse(raw)); } catch {close();return;}
      if(!f||f.v!==1||typeof f.requestId!=="string"||!UUID.test(f.requestId)){close();return;}
      const requestId=f.requestId;
      try {
        if(!bound){
          if(tried||(f.t!=="bind"&&f.t!=="preview")||now()>=deadline||typeof f.callId!=="string"||!UUID.test(f.callId)||
             typeof f.handoff!=="string"||f.handoff.length!==43||!B64.test(f.handoff)||
             typeof f.signature!=="string"||f.signature.length>100||!B64.test(f.signature)){ close();return; }
          tried=true;
          const sig=Buffer.from(f.signature,"base64url");
          const preview=f.t==="preview";
          const bytes=Buffer.from([preview?"oyi-native-voip-caller-display-v1":"oyi-native-voip-bind-v1",nonce,f.callId,f.handoff,input.installationId].join("\n"));
          if(sig.toString("base64url")!==f.signature||!verify("sha256",bytes,{key:publicKey,dsaEncoding:"der"},sig)||
             !await sessionCurrent(g)||!await ports.enrollment.verifyRegistered(proof)||!active()||now()>=deadline){
            rejected(requestId);close();return;
          }
          if(preview){
            if(Object.keys(f).length!==6 || !ports.callerIdentity || !ports.rendezvous.previewCaller){rejected(requestId);close();return;}
            const display=await ports.rendezvous.previewCaller(proof,f.callId,f.handoff);
            if(!display || !active() || now()>=deadline){rejected(requestId);close();return;}
            const {scope:s}=display;
            const identity=await resolveIdentity({threadId:s.threadId,homeId:s.homeId,estateId:s.estateId,
              callerId:s.actorId,recipientId:g.actorId},Math.min(display.expires,deadline));
            if(!identity || !display.current() || !await sessionCurrent(g) ||
               !await ports.enrollment.verifyRegistered(proof) || !await display.stillRinging() || !active() || now()>=deadline || !display.current()){
              rejected(requestId);close();return;
            }
            // No bound frame, bridge seat, SDP, accept or identity-bearing push.
            send({t:"caller_display",requestId,callId:f.callId,expiresAt:new Date(display.expires).toISOString(),callerIdentity:identity});
            return; // The client closes after receipt (normal proof deadline remains).
          }
          let admittedCaller:string|undefined;
          const res=await ports.rendezvous.redeemAndAttach(proof,f.callId,f.handoff,claim=>{
            if(!active()||now()>=deadline||claim.callee.actorId!==g.actorId||claim.callee.sessionId!==g.sessionId||
              claim.callee.installationId!==input.installationId)return false;
            boundRuntime=ports.runtime.bindNativeRinging(claim,input.socketId,g.actorId,active);
            if(boundRuntime)admittedCaller=claim.callerActorId;
            return boundRuntime;
          });
          if(!res||!active()||now()>=deadline){rejected(requestId);close();return;}
          bound=res;
          clearTimeout(proofTimer);
          const callerIdentity=admittedCaller ? await resolveIdentity({threadId:res.threadId,homeId:res.homeId,
            estateId:res.estateId,callerId:admittedCaller,recipientId:g.actorId},res.expires) : null;
          if(!active()||res.expires<=now()){close();return;}
          send({t:"bound",requestId,callId:res.callId,threadId:res.threadId,homeId:res.homeId,expiresAt:new Date(res.expires).toISOString(),
            ...(callerIdentity?{callerIdentity}:{})});
          return;
        }
        const body=object(f.body), state=bound;
        if(f.t!=="command"||typeof f.name!=="string"||!(events as readonly string[]).includes(f.name)||
           !body||body.callId!==state.callId||body.threadId!==state.threadId||commandIds.has(requestId)||commandCount>=MAX_COMMANDS){close();return;}
        commandIds.add(requestId);commandCount++;
        if(!await sessionCurrent(g)||!await ports.enrollment.verifyRegistered(proof)||!active()){close();return;}
        const event=f.name as typeof events[number];
        const result=await ports.runtime.dispatch(input.socketId,event,body);
        send({t:"ack",requestId,ok:result.ok,...(result.ok?{}:{error:"not_available"})});
      }catch{close();}
  }
  return {
    close,
    receive(raw:string) {
      if(!active()||typeof raw!=="string"||Buffer.byteLength(raw)>MAX_BYTES||depth>=16){close();return Promise.resolve();}
      depth++;
      queue=queue.then(()=>receiveFrame(raw)).catch(close).finally(()=>{depth--;});
      return queue;
    },
    // Connected only by future runtime publisher; never forward user- or
    // estate-room fanout. No raw native principal or credentials on this wire.
    dispatchEvent(event:string,body:Frame) {
      if(!bound||body.callId!==bound.callId||body.threadId!==bound.threadId||
        (body.homeId!==undefined&&body.homeId!==bound.homeId)||!active())return;
      const name=event.startsWith("internal-call:")?event.slice("internal-call:".length):event;
      if(name!=="state" && name!=="signal" && name!=="history")return;
      try {
        const eventBody={...body,homeId:bound.homeId};
        if(name==="state"&&body.state==="accepted"){
          const end=typeof body.expiresAt==="string" ? Date.parse(body.expiresAt) : NaN;
          if(!Number.isFinite(end)||end<=now()){close();return;}
          Object.assign(eventBody,{expiresAt:new Date(Math.min(end,g.expires)).toISOString()});
        }
        send({t:"event",name,body:eventBody});
        if(name==="state"&&body.state==="ended")close();
      }catch{close();}
    },
  };
}
