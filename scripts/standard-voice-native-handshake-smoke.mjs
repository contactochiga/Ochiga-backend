import assert from "node:assert/strict";
import {createHash,generateKeyPairSync,sign} from "node:crypto";
import {openStandardVoiceNativeHandshake} from "../dist/services/internalCalls/standardVoiceNativeHandshake.js";
import {StandardVoiceNativeGeneration} from "../dist/services/internalCalls/standardVoiceNativeGeneration.js";
import {StandardVoiceNativeRendezvous} from "../dist/services/internalCalls/standardVoiceNativeRendezvous.js";
import {StandardVoiceInstallProof} from "../dist/services/internalCalls/standardVoiceInstallProof.js";
import {ThreadVoiceRuntime} from "../dist/services/internalCalls/threadVoiceRuntime.js";
const id=n=>`01234567-0000-4000-8000-${String(n).padStart(12,"0")}`;
const [threadId,estateId,homeId,fac,res,installationId]=Array.from({length:6},(_,i)=>id(i+1));
const pair={estateId,homeId,facilityActorId:fac,residentActorId:res};
const scope={threadId,estateId,homeId,actorId:fac,peerId:res,surface:"facility"};
const kp=generateKeyPairSync("ec",{namedCurve:"prime256v1"}), attack=generateKeyPairSync("ec",{namedCurve:"prime256v1"});
const spki=kp.publicKey.export({type:"spki",format:"der"}),hash=createHash("sha256").update(spki).digest("hex");
const token="ab".repeat(32);
const env={NODE_ENV:"production",OYI_NATIVE_VOIP_SANDBOX_ENABLED:"true",OYI_VERIFIED_THREAD_VOICE_ENABLED:"true",OYI_VERIFIED_THREAD_VOICE_TOPOLOGY:"single-instance",
  OYI_VERIFIED_THREAD_VOICE_DEVICE_CANARY:[threadId,estateId,homeId,fac,res,new Date(Date.now()+120_000).toISOString()].join(","),
  OYI_VOIP_SANDBOX_INSTALLATION_ID:installationId,OYI_VOIP_SANDBOX_INSTALLATION_SPKI_SHA256:hash};
let enrollment, allowed=true;
const pipes=new Map(),desk=[];
const runtime=new ThreadVoiceRuntime({authorize:async s=>allowed&&s.threadId===threadId&&s.homeId===homeId&&s.estateId===estateId?{threadId,pair}:null,
  iceConfig:async()=>({iceTransportPolicy:"relay",iceServers:[{urls:"turn:fixture.invalid",username:"fixture",credential:"fixture"}]}),
  publish:(socket,event,body)=>pipes.get(socket)?.dispatchEvent(event,body)??desk.push([event,body]),persist:async()=>true},env);
const generation=new StandardVoiceNativeGeneration(env,{approvePilot:async()=>true,scopeIsCurrent:async()=>allowed,onRevoke:s=>enrollment.revoke(s)});
const rendezvous=new StandardVoiceNativeRendezvous(env,{verifyInstallation:p=>enrollment.verifyRegistered(p),verifyRinging:(...args)=>runtime.verifyNativeRinging(...args)});
enrollment=new StandardVoiceInstallProof(env,{sessionIsCurrent:s=>generation.isCurrent(s),rendezvous});
const stack={generation,enrollment,rendezvous,runtime,pinnedPublicKeySpki:spki,pinnedPublicKeySha256:hash,
  callerIdentity:async scope=>{
    assert.deepEqual(scope,{threadId,estateId,homeId,callerId:fac,recipientId:res});
    await new Promise(resolve=>setTimeout(resolve,300));
    return {displayName:"Verified account"};
  }};
const signature=(parts,key=kp.privateKey)=>sign("sha256",Buffer.from(parts.join("\n")),key).toString("base64url");
try {
  const voucher=await generation.mintApproved(), signedIn=await generation.exchange(res,installationId,voucher.bootstrap);
  const c=await enrollment.issue(signedIn.session,installationId);
  assert.ok(await enrollment.register(signedIn.session,{installationId,challengeId:c.challengeId,publicKeySpki:spki.toString("base64url"),token,
    signature:signature(["oyi-native-voip-register-v1",c.challengeId,c.challenge,installationId,token])}));
  assert.equal((await runtime.register(scope,"desk",()=>true)).ok,true);
  const pending=await runtime.reserveNativeRinging("desk",Date.now()+20_000);
  const wake=await rendezvous.issue(scope,pending.callId,pending.expires);
  async function open(socketId, overrides={}){
    let closed=false;const frames=[];
    const peer=await openStandardVoiceNativeHandshake({authenticatedActorId:res,nativeToken:signedIn.nativeToken,
      installationId,socketId,activeAuth:()=>true,wire:{send:f=>frames.push(f),close:()=>{closed=true;},isOpen:()=>!closed},...overrides},stack);
    if(peer)pipes.set(socketId,peer);
    return {peer,frames,isClosed:()=>closed};
  }
  assert.equal((await open("wrong-install",{installationId:id(90)})).peer,null);
  assert.equal((await open("wrong-user",{authenticatedActorId:fac})).peer,null);
  assert.equal((await open("no-generation",{nativeToken:"app-bearer-only"})).peer,null);
  const bind=(p,key=kp.privateKey,nonce=p.frames[0].challenge)=>p.peer.receive(JSON.stringify({v:1,t:"bind",requestId:id(50),
    callId:pending.callId,handoff:wake.payload.handoff,
    signature:signature(["oyi-native-voip-bind-v1",nonce,pending.callId,wake.payload.handoff,installationId],key)}));
  const wrongKey=await open("bad-key");
  await bind(wrongKey,attack.privateKey);assert.ok(wrongKey.isClosed());
  const replay=await open("wrong-nonce");await bind(replay,kp.privateKey,wrongKey.frames[0].challenge);assert.ok(replay.isClosed());
  const phone=await open("native");
  await bind(phone);assert.equal(phone.frames.at(-1).t,"bound");assert.equal(phone.frames.at(-1).callId,pending.callId);
  assert.deepEqual(phone.frames.at(-1).callerIdentity,{displayName:"Verified account"},"realistic identity latency must not erase the authorized caller name");
  const command=(name,n,body={})=>phone.peer.receive(JSON.stringify({v:1,t:"command",requestId:id(n),name,body:{callId:pending.callId,threadId,...body}}));
  await command("accept",51);
  assert.ok(phone.frames.find(f=>f.t==="event"&&f.name==="state"&&f.body.state==="accepted"&&f.body.ice.iceTransportPolicy==="relay"));
  const signal={kind:"offer",data:{type:"offer",sdp:"v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"},threadId,callId:pending.callId};
  assert.equal((await runtime.dispatch("desk","signal",signal)).ok,true);
  assert.ok(phone.frames.find(f=>f.t==="event"&&f.name==="signal"&&f.body.kind==="offer"));
  generation.revoke();
  await command("signal",52,{kind:"answer",data:{type:"answer",sdp:signal.data.sdp}});
  assert.ok(phone.isClosed());assert.ok(desk.some(([,body])=>body.state==="ended"));
} finally {
  pipes.forEach(x=>x.close());runtime.close();
}
console.log("Native handshake integration fixture: signed exact generation, pinned key/nonce, same-call relay and SDP, revocation teardown; no routes/provider.");
