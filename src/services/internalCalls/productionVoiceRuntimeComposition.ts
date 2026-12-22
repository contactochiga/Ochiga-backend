import {mountProductionVoiceCapability} from "./productionVoiceCapability";
import {createHash,createPublicKey,randomBytes,randomUUID,timingSafeEqual,verify} from "node:crypto";
import type {IncomingMessage,Server} from "node:http";
import type {Duplex} from "node:stream";
import {WebSocket,WebSocketServer} from "ws";
import {productionVoiceRuntimeGate} from "./productionVoiceRuntimeGate";
import {ProductionVoiceDelivery,type ProductionVoiceCall,type ProductionNativePreference,type ProductionApnsRequest} from "./productionVoiceDelivery";
import type {ThreadVoiceRuntime} from "./threadVoiceRuntime";
import type {VoiceInstallSession} from "./productionVoiceInstallAuthority";
import type {VerifiedThreadVoice} from "./threadVoiceAuthority";
import type {NativeCallerIdentityScope} from "./standardVoiceNativeHandshake";
const PATH="/voice/production/socket",ID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/,SECRET=/^[A-Za-z0-9_-]{43}$/;
const digest=(s:string|Buffer)=>createHash("sha256").update(s).digest();
type Rpc=(name:string,args:Record<string,unknown>)=>Promise<{data:unknown;error:unknown}>;
type Ports={runtime:ThreadVoiceRuntime;rpc:Rpc;authorizeScope(scope:ProductionVoiceCall["scope"]):Promise<VerifiedThreadVoice|null>;authorize(c:ProductionVoiceCall):Promise<VerifiedThreadVoice|null>;
 callerIdentity(s:NativeCallerIdentityScope,signal:AbortSignal):Promise<{displayName:string;estateRoleLabel?:string}|null>;
 providerToken():Promise<string>;send(req:ProductionApnsRequest,signal:AbortSignal):Promise<{status:number}>};
type Ticket={call:ProductionVoiceCall;target:ProductionNativePreference;hash:Buffer;used:boolean;redeemed:boolean};
type SeatProof={session:VoiceInstallSession;spki:string;leaseExpires:number};
const canonical=(v:unknown)=>typeof v==="string"&&/^[A-Za-z0-9_-]+$/.test(v)&&v.length<=160&&Buffer.from(v,"base64url").toString("base64url")===v;
const exact=(x:unknown,keys:string[])=>!!x&&typeof x==="object"&&!Array.isArray(x)&&Object.keys(x).sort().join(",")===keys.sort().join(",");
function single(req:IncomingMessage,name:string){const rows=req.rawHeaders.filter((x,i)=>i%2===0&&x.toLowerCase()===name);return rows.length===1&&typeof req.headers[name]==="string"?req.headers[name]:null;}
/** Single process exact canary seat owner, no browser JWT, cookies, or
 * arbitrary native actor. Runtime remains terminal history authority. */
export function createProductionVoiceRuntimeComposition(env:NodeJS.ProcessEnv,p:Ports){
 const gate=productionVoiceRuntimeGate(env);if(!gate)return null;
 const snapshot=env.OYI_VERIFIED_THREAD_VOICE_DEVICE_CANARY,canaryExpires=gate.expires;
 let closed=false,starting=false,submitted=false,upgradeBusy=false,ticket:Ticket|null=null,mounted:Server|undefined;
 const live=()=>!closed&&snapshot===env.OYI_VERIFIED_THREAD_VOICE_DEVICE_CANARY&&!!productionVoiceRuntimeGate(env);
 let releaseCapability:(()=>void)|undefined;
 const connections=new Map<string,{event(name:string,body:Record<string,unknown>):void;close():void}>();
 const physical=new Set<WebSocket>();
 const wss=new WebSocketServer({noServer:true,maxPayload:32768,perMessageDeflate:false});
 const ring=(c:ProductionVoiceCall)=>live()&&p.runtime.verifyNativeRinging(c.scope,c.callId,c.deadline);
 const same=(a:ProductionNativePreference,b:ProductionNativePreference)=>a.installationId===b.installationId&&a.sessionId===b.sessionId&&a.keyDigest===b.keyDigest&&a.tokenDigest===b.tokenDigest;
 const currentTicket=(t:Ticket,handoff:string)=>live()&&ticket===t&&!t.used&&t.call.deadline>Date.now()&&SECRET.test(handoff)&&timingSafeEqual(t.hash,digest(handoff));
 async function seat(t:Ticket):Promise<SeatProof|null>{
  try{
   if(!live())return null;
   const r=await p.rpc("read_production_voice_handoff_seat",{sid:t.target.sessionId,i:t.target.installationId,k:t.target.keyDigest,t:t.target.tokenDigest});
   const v=r.data as SeatProof|null,s=v?.session,c=t.call.scope;
   if(r.error||!v||!s||s.actorId!==c.peerId||s.estateId!==c.estateId||s.homeId!==c.homeId||s.surface!=="consumer"||s.installationId!==t.target.installationId||s.sessionId!==t.target.sessionId||s.expires<=Date.now()||!Number.isSafeInteger(v.leaseExpires)||v.leaseExpires<=Date.now()||v.leaseExpires>s.expires||!canonical(v.spki)||digest(Buffer.from(v.spki,"base64url")).toString("hex")!==t.target.keyDigest)return null;
   return v;
  }catch{return null;}
 }
 const delivery=new ProductionVoiceDelivery(env,{rpc:p.rpc,authorize:p.authorize,verifyRinging:async c=>!!await ring(c),
  verifyWakeTicket:async(c,target,handoff)=>!!ticket&&c.callId===ticket.call.callId&&same(target,ticket.target)&&currentTicket(ticket,handoff),
  providerToken:p.providerToken,send:async(req,signal)=>{submitted=true;return p.send(req,signal);}});
 const reject=(socket:Duplex)=>{if(!socket.destroyed)socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");};
 async function handshake(ws:WebSocket,t:Ticket,handoff:string,proof:SeatProof){
  const socketId="voice-production:"+randomUUID(),nonce=randomBytes(32).toString("base64url");let deadline=Math.min(Date.now()+10_000,t.call.deadline);
  let bound=false,done=false,attempted=false,previewed=false,commandCount=0,depth=0;let queue=Promise.resolve();
  const ids=new Set<string>();let timer:ReturnType<typeof setTimeout>|undefined,poll:ReturnType<typeof setInterval>|undefined;
  const active=()=>!done&&live()&&ws.readyState===WebSocket.OPEN&&proof.session.expires>Date.now()&&proof.leaseExpires>Date.now();
  const send=(body:Record<string,unknown>)=>{if(active())ws.send(JSON.stringify({v:1,...body}));};
  const close=()=>{if(done)return;done=true;if(timer)clearTimeout(timer);if(poll)clearInterval(poll);connections.delete(socketId);if(bound)p.runtime.disconnect(socketId);ws.close(1000);};
  const fail=(requestId:string)=>{send({t:"ack",requestId,ok:false,error:"not_available"});close();};
  timer=setTimeout(close,Math.max(0,deadline-Date.now()));timer.unref?.();
  ws.once("close",close);ws.on("error",close);
  connections.set(socketId,{close,event(name,body){
   if(!bound||!active()||body.callId!==t.call.callId||body.threadId!==t.call.scope.threadId)return;
   name=name.replace(/^internal-call:/,"");
   if(!["state","signal","history"].includes(name))return;
   if(name==="state"&&body.state==="accepted"){
    const exp=typeof body.expiresAt==="string"?Date.parse(body.expiresAt):NaN;
    if(!Number.isFinite(exp)||exp<=Date.now()){close();return;}
    body={...body,expiresAt:new Date(Math.min(exp,proof.leaseExpires,proof.session.expires,canaryExpires)).toISOString()};
   }
   send({t:"event",name,body});if(name==="state"&&body.state==="ended")close();
  }});
  async function receive(raw:string){
   if(!active()){close();return;}
   try{
    const f=JSON.parse(raw) as Record<string,unknown>,requestId=String(f.requestId||"");
    if(f.v!==1||!ID.test(requestId)||ids.has(requestId)||++commandCount>256){close();return;}ids.add(requestId);
    if(!bound){
     if(attempted||Date.now()>=deadline||!exact(f,["v","t","requestId","callId","handoff","signature"])||!["bind","preview"].includes(String(f.t))||f.t==="preview"&&previewed||f.callId!==t.call.callId||f.handoff!==handoff||!canonical(f.signature)||!currentTicket(t,handoff)){fail(requestId);return;}
     if(f.t==="bind")attempted=true;else previewed=true;
     const transcript=[f.t==="preview"?"oyi-production-voice-handoff-preview-v1":"oyi-production-voice-handoff-bind-v1",nonce,t.call.callId,handoff,t.target.installationId,t.target.sessionId].join("\n");
     const key=createPublicKey({key:Buffer.from(proof.spki,"base64url"),format:"der",type:"spki"});
     if(key.asymmetricKeyType!=="ec"||key.asymmetricKeyDetails?.namedCurve!=="prime256v1"||!verify("sha256",Buffer.from(transcript),{key,dsaEncoding:"der"},Buffer.from(String(f.signature),"base64url"))){fail(requestId);return;}
     if(!await seat(t)||!await ring(t.call)||!active()||!currentTicket(t,handoff)||Date.now()>=deadline){fail(requestId);return;}
     // Claim one process slot synchronously, then verify caller display before
     // attaching; no generic identity or unverified CallKit payload.
     if(f.t==="bind")t.used=true;
     const c=t.call.scope,abort=new AbortController();const idTimer=setTimeout(()=>abort.abort(),1500);
     let identity=null;try{identity=await Promise.race([p.callerIdentity({threadId:c.threadId,estateId:c.estateId,homeId:c.homeId,callerId:c.actorId,recipientId:c.peerId},abort.signal),new Promise<null>(r=>setTimeout(()=>r(null),1500))]);}finally{clearTimeout(idTimer);}
     if(!identity||!await seat(t)||!await ring(t.call)||!active()||ticket!==t||Date.now()>=deadline){fail(requestId);return;}
     if(f.t==="preview"){
      if(!currentTicket(t,handoff)){fail(requestId);return;}
      clearTimeout(timer);deadline=t.call.deadline;timer=setTimeout(close,Math.max(0,deadline-Date.now()));timer.unref?.();
      send({t:"previewed",requestId,callId:t.call.callId,expiresAt:new Date(t.call.deadline).toISOString(),callerIdentity:identity});
      return;
     }
     bound=p.runtime.bindNativeRinging({callId:t.call.callId,threadId:c.threadId,estateId:c.estateId,homeId:c.homeId,expires:t.call.deadline,callerActorId:c.actorId,callee:{actorId:c.peerId}},socketId,c.peerId,active,async()=>!!await seat(t));
     if(!bound){fail(requestId);return;}t.redeemed=true;
     clearTimeout(timer);
     poll=setInterval(()=>{void seat(t).then(s=>{if(!s||!active())close();}).catch(close);},2000);poll.unref?.();
     send({t:"bound",requestId,callId:t.call.callId,threadId:c.threadId,homeId:c.homeId,expiresAt:new Date(t.call.deadline).toISOString(),callerIdentity:identity});
    }else{
     const b=f.body as Record<string,unknown>;
     if(!exact(f,["v","t","requestId","name","body"])||f.t!=="command"||!["accept","decline","signal","media","hangup"].includes(String(f.name))||!b||b.callId!==t.call.callId||b.threadId!==t.call.scope.threadId||!await seat(t)||!active()){fail(requestId);return;}
     const r=await p.runtime.dispatch(socketId,f.name as "accept"|"decline"|"signal"|"media"|"hangup",b);
     send({t:"ack",requestId,ok:r.ok,...(r.ok?{}:{error:"not_available"})});
    }
   }catch{close();}
  }
  ws.on("message",(raw,binary)=>{if(binary||depth>=16||!active()){close();return;}depth++;queue=queue.then(()=>receive(raw.toString())).catch(close).finally(()=>{depth--;});});
  send({t:"challenge",challenge:nonce,expiresAt:new Date(deadline).toISOString()});
 }
 const upgrade=(req:IncomingMessage,socket:Duplex,head:Buffer)=>{
  if(req.url?.split("?")[0]!==PATH)return;
  const t=ticket,i=single(req,"x-oyi-voice-installation"),c=single(req,"x-oyi-voice-call"),handoff=single(req,"x-oyi-voice-handoff");
  if(req.url!==PATH||req.method!=="GET"||req.headers.origin||req.headers.cookie||req.headers.authorization||!t||!i||!c||!handoff||!ID.test(i)||!ID.test(c)||t.target.installationId!==i||t.call.callId!==c||!currentTicket(t,handoff)||upgradeBusy||physical.size){reject(socket);return;}
  upgradeBusy=true;socket.on("error",()=>socket.destroy());
  void (async()=>{try{
   const proof=await seat(t);
   if(!proof||!await ring(t.call)||!currentTicket(t,handoff)||socket.destroyed){reject(socket);return;}
   wss.handleUpgrade(req,socket,head,ws=>{
    physical.add(ws);ws.once("close",()=>physical.delete(ws));
    void handshake(ws,t,handoff,proof).catch(()=>ws.close(1008));
   });
  }catch{reject(socket);}finally{upgradeBusy=false;}})();
 };
 return {
  async wake(socketId:string){
   if(!live()||starting||physical.size||ticket&&ticket.call.deadline>Date.now())return false as const;
   starting=true;submitted=false;let reserved:Awaited<ReturnType<ThreadVoiceRuntime["reserveNativeRinging"]>>=null,success=false;
   try{
    reserved=await p.runtime.reserveNativeRinging(socketId,Math.min(Date.now()+25_000,gate.expires));if(!reserved||!live())return false as const;
    const call={scope:reserved.scope,callId:reserved.callId,deadline:reserved.expires,maintenance:reserved.maintenance};
    const target=await delivery.preferNative(call);if(!target||!live())return false as const;
    const handoff=randomBytes(32).toString("base64url"),t={call,target,hash:digest(handoff),used:false,redeemed:false};ticket=t;
    const result=await delivery.deliver(call,target,handoff);
    success=(result==="accepted"||t.redeemed||(submitted&&(result==="unavailable"||result==="expired")))&&live()&&ticket===t&&call.deadline>Date.now();
    return success?{ok:true as const,callId:call.callId,expiresAt:new Date(call.deadline).toISOString()}:false as const;
   }finally{starting=false;if(reserved&&!success){if(ticket?.call.callId===reserved.callId)ticket=null;p.runtime.cancelNativeRinging(reserved.scope,reserved.callId,true);}}
  },
  attach(server:Server){if(mounted||closed)throw Error("production_voice_transport_already_mounted");mounted=server;server.on("upgrade",upgrade);releaseCapability=mountProductionVoiceCapability(env,{isMounted:()=>!!mounted&&live(),authorize:p.authorizeScope,rpc:p.rpc});},
  dispatchEvent(socketId:string,name:string,body:Record<string,unknown>){connections.get(socketId)?.event(name,body);},
  close(){closed=true;releaseCapability?.();if(mounted)mounted.off("upgrade",upgrade);for(const s of connections.values())s.close();for(const ws of physical)ws.terminate();wss.close();ticket=null;}
 };
}
