import assert from "node:assert/strict";
import { InternalCallPilot } from "../dist/services/internalCalls/internalCallPilot.js";
import { StandardVoiceNativeRendezvous } from "../dist/services/internalCalls/standardVoiceNativeRendezvous.js";
const id=n=>`01234567-0000-4000-8000-${String(n).padStart(12,"0")}`;
const [threadId,estateId,homeId,facility,resident,sessionId,installationId]=Array.from({length:7},(_,i)=>id(i+1));
const pair={estateId,homeId,facilityActorId:facility,residentActorId:resident};
const scope={threadId,estateId,homeId,actorId:facility,peerId:resident,surface:"facility"};
const device={actorId:resident,sessionId,installationId,sandbox:true};
const env={NODE_ENV:"production",OYI_NATIVE_VOIP_SANDBOX_ENABLED:"true",OYI_VERIFIED_THREAD_VOICE_ENABLED:"true",OYI_VERIFIED_THREAD_VOICE_TOPOLOGY:"single-instance",
  OYI_VERIFIED_THREAD_VOICE_DEVICE_CANARY:[threadId,estateId,homeId,facility,resident,new Date(Date.now()+120_000).toISOString()].join(",")};
const ice={iceServers:[{urls:["turn:fixture.invalid"],username:"fixture",credential:"fixture"}],iceTransportPolicy:"relay"};
const wait=ms=>new Promise(done=>setTimeout(done,ms));
function app(active=true) {
  let lease=true;
  const events=[], history=[];
  const engine=new InternalCallPilot({pair,allowNativePendingSeat:active,retryMs:0,eligible:async()=>lease,verifyThread:async(_,t)=>lease&&threadId===t,
    iceConfig:async()=>ice,publish:(socket,event,body)=>events.push({socket,event,body}),
    persistHistory:async(_,entry)=>{history.push(entry);return true;}});
  const stage=(ms=18_000)=>engine.stageNativeRingingSeat("facility",threadId,Date.now()+ms,()=>lease);
  const desk=()=>engine.dispatch(facility,"facility","register",{surface:"facility",threadId,homeId});
  const user=()=>engine.dispatch(resident,"regular","register",{surface:"consumer",threadId,homeId});
  const claim=(ticket,calleeSocket="native")=>engine.bindNativeRingingSeat({
    callId:ticket.callId,threadId:ticket.threadId,estateId:ticket.estateId,homeId:ticket.homeId,callerActorId:ticket.callerActorId,
    calleeActorId:ticket.callee.actorId,expires:ticket.expires,
  },calleeSocket,()=>lease);
  return {engine,events,history,stage,desk,user,claim,revoke:()=>{lease=false;}};
}
const off=app(false);
await off.desk();
assert.equal((await off.stage()).ok,false);
const real=app();
assert.equal((await real.desk()).ok,true);
const ring=await real.stage();
assert.ok(ring.ok); assert.equal(real.events.length,0,"device wake is not regular fanout");
assert.equal((await real.stage()).ok,false,"single existing seat");
const lane=new StandardVoiceNativeRendezvous(env,{verifyInstallation:async p=>p.actorId===resident,
  verifyRinging:async(_,call,expiry)=>call===ring.callId&&expiry===Date.parse(ring.expiresAt)});
assert.equal(await lane.register(device,"ab".repeat(32)),true);
const packet=await lane.issue(scope,ring.callId,Date.parse(ring.expiresAt));
assert.ok(packet);
assert.equal(await lane.redeemAndAttach({...device,installationId:id(55)},ring.callId,packet.payload.handoff,real.claim),null);
let attempts=0;
const attached=await lane.redeemAndAttach(device,ring.callId,packet.payload.handoff,ticket=>{
  attempts++;assert.equal(real.claim({...ticket,callId:id(99)}),false);assert.equal(real.claim({...ticket,expires:ticket.expires+1}),false);
  return real.claim(ticket);
});
assert.equal(attached.callId,ring.callId);assert.equal(attempts,1);
assert.equal(await lane.redeemAndAttach(device,ring.callId,packet.payload.handoff,real.claim),null);
assert.equal((await real.engine.dispatch(resident,"regular","accept",{callId:ring.callId})).ok,false);
assert.equal((await real.engine.dispatch(resident,"native","accept",{callId:ring.callId})).ok,true);
const answer=real.events.find(x=>x.socket==="native"&&x.body.state==="accepted");
assert.equal(answer.body.callId,ring.callId);assert.deepEqual(answer.body.ice,ice);
const sdp=type=>({type,sdp:"v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"});
assert.equal((await real.engine.dispatch(facility,"facility","signal",{callId:ring.callId,kind:"offer",data:sdp("offer")})).ok,true);
assert.equal(real.events.find(x=>x.socket==="native"&&x.body.kind==="offer").body.callId,ring.callId);
assert.equal((await real.engine.dispatch(resident,"native","signal",{callId:ring.callId,kind:"answer",data:sdp("answer")})).ok,true);
assert.equal((await real.engine.dispatch(resident,"native","hangup",{callId:ring.callId})).ok,true);
assert.equal(real.history[0].callId,ring.callId);assert.equal(real.history[0].outcome,"accepted");

function ticket(r){return {callId:r.callId,threadId,estateId,homeId,callerActorId:facility,callee:device,expires:Date.parse(r.expiresAt)};}
const ready=app(); await ready.desk(); await ready.user(); assert.equal((await ready.stage()).ok,false,"existing foreground preferred");
const collide=app(); await collide.desk(); const contested=await collide.stage(); await collide.user();
assert.equal(collide.claim(ticket(contested)),false,"do not displace newly ready foreground");
assert.equal(collide.engine.cancelNativeRingingSeat(contested.callId),true);
assert.equal(collide.claim(ticket(contested)),false);
assert.equal(collide.history[0].outcome,"interrupted");
const revoked=app(); await revoked.desk(); const before=await revoked.stage(); revoked.revoke();
assert.equal(revoked.claim(ticket(before)),false,"no ownership after revocation");
assert.equal(revoked.engine.cancelNativeRingingSeat(before.callId),true);
const expired=app(); await expired.desk();const short=await expired.stage(20);await wait(60);
assert.equal(expired.claim(ticket(short)),false);
assert.equal(expired.history[0].outcome,"interrupted","unknown wake delivery must not be labeled missed");
console.log("Native pending engine seat: existing call UUID preserved across scoped handoff and ordinary SDP/accept; no foreground displacement, revoked/cancelled/expired claims denied.");
