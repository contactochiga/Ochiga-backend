import assert from "node:assert/strict";
import {ThreadVoiceRuntime} from "../dist/services/internalCalls/threadVoiceRuntime.js";
import {StandardVoiceNativeRendezvous} from "../dist/services/internalCalls/standardVoiceNativeRendezvous.js";
const id=n=>`01234567-0000-4000-8000-${String(n).padStart(12,"0")}`;
const [threadId,estateId,homeId,mgr,res,sessionId,installationId]=Array.from({length:7},(_,i)=>id(i+1));
const pair={estateId,homeId,facilityActorId:mgr,residentActorId:res};
const fac={surface:"facility",actorId:mgr,peerId:res,threadId,homeId,estateId};
const phone={...fac,surface:"consumer",actorId:res,peerId:mgr};
const env={NODE_ENV:"production",OYI_NATIVE_VOIP_SANDBOX_ENABLED:"true",OYI_VERIFIED_THREAD_VOICE_ENABLED:"true",OYI_VERIFIED_THREAD_VOICE_TOPOLOGY:"single-instance",
  OYI_VERIFIED_THREAD_VOICE_DEVICE_CANARY:[threadId,estateId,homeId,mgr,res,new Date(Date.now()+120_000).toISOString()].join(",")};
const ice={iceServers:[{urls:"turn:fixture.invalid",username:"fixture",credential:"fixture"}],iceTransportPolicy:"relay"};
let allowed=true,current=true;
const maintenance={requestId:id(15),assignmentId:id(16)};
let generation=maintenance.assignmentId;
function stack(native=true,job=false) {
  const seen=[], rows=[];
  const runtime=new ThreadVoiceRuntime({
    authorize:async s=>allowed&&s.threadId===threadId&&s.estateId===estateId&&s.homeId===homeId &&
      ((s.surface==="facility"&&s.actorId===mgr&&s.peerId===res)||(s.surface==="consumer"&&s.actorId===res&&s.peerId===mgr))?{threadId,pair,...(job?{maintenance:{...maintenance,assignmentId:generation}}:{})}:null,
    iceConfig:async()=>ice,publish:(socket,event,body)=>{seen.push({socket,event,body});},
    persist:async(grant,entry)=>{rows.push({...entry,maintenance:grant.maintenance});return true;}
  },{...env,OYI_NATIVE_VOIP_SANDBOX_ENABLED:native?"true":"false"});
  const rendezvous=new StandardVoiceNativeRendezvous(env,{verifyInstallation:async()=>current,
    verifyRinging:(...args)=>runtime.verifyNativeRinging(...args)});
  const device={actorId:res,sessionId,installationId,sandbox:true};
  const desk=()=>runtime.register(fac,"desk",()=>true);
  const foreground=()=>runtime.register(phone,"phone",()=>true);
  const start=()=>runtime.reserveNativeRinging("desk",Date.now()+20_000);
  const bind=claim=>runtime.bindNativeRinging(claim,"native",res,()=>current);
  return {runtime,rendezvous,device,desk,foreground,start,bind,seen,rows};
}
const all=[];
const track=(native,job)=>{const s=stack(native,job);all.push(s);return s;};
try {
  const disabled=track(false);await disabled.desk();assert.equal(await disabled.start(),null);
  const a=track();assert.equal((await a.desk()).ok,true);
  assert.equal(await a.rendezvous.register(a.device,"ab".repeat(32)),true);
  const staged=await a.start();assert.ok(staged);
  assert.equal(await a.start(),null,"existing shared lease");
  assert.equal(await a.runtime.verifyNativeRinging({...fac,homeId:id(12)},staged.callId,staged.expires),false);
  const wake=await a.rendezvous.issue(staged.scope,staged.callId,staged.expires);
  assert.ok(wake);assert.equal(a.seen.length,0,"no fake consumer ring event");
  const claim=await a.rendezvous.redeemAndAttach(a.device,staged.callId,wake.payload.handoff,value=>{
    assert.equal(a.runtime.bindNativeRinging(value,"spoofed",mgr,()=>true),false);
    return a.bind(value);
  });
  assert.equal(claim.callId,staged.callId);
  const request={threadId,callId:staged.callId};
  assert.equal((await a.runtime.dispatch("native","accept",request)).ok,true);
  assert.deepEqual(a.seen.find(x=>x.socket==="native").body.ice,ice);
  assert.equal((await a.runtime.dispatch("native","hangup",request)).ok,true);
  await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(a.rows[0].callId,staged.callId);

  const b=track();await b.desk();await b.rendezvous.register(b.device,"ab".repeat(32));
  const candidate=await b.start(),payload=await b.rendezvous.issue(candidate.scope,candidate.callId,candidate.expires);
  assert.equal((await b.foreground()).ok,false,"waking WebView cannot steal the reserved native seat");
  assert.ok(await b.rendezvous.redeemAndAttach(b.device,candidate.callId,payload.payload.handoff,b.bind));
  assert.equal((await b.runtime.dispatch("native","accept",{threadId,callId:candidate.callId})).ok,true);
  assert.equal((await b.runtime.dispatch("native","hangup",{threadId,callId:candidate.callId})).ok,true);

  const c=track();await c.desk();const gone=await c.start();
  c.runtime.disconnect("desk");
  assert.equal(await c.runtime.verifyNativeRinging(gone.scope,gone.callId,gone.expires),false);

  const job=track(true,true);await job.desk();await job.rendezvous.register(job.device,"ab".repeat(32));
  const work=await job.start();assert.ok(work);
  const jobWake=await job.rendezvous.issue(work.scope,work.callId,work.expires);assert.ok(jobWake);
  assert.equal((await job.foreground()).ok,false,"maintenance wake preserves exact native reservation");
  assert.ok(await job.rendezvous.redeemAndAttach(job.device,work.callId,jobWake.payload.handoff,job.bind));
  assert.equal((await job.runtime.dispatch("native","accept",{threadId,callId:work.callId})).ok,true);
  assert.equal((await job.runtime.dispatch("native","hangup",{threadId,callId:work.callId})).ok,true);
  await new Promise(resolve=>setTimeout(resolve,10));
  assert.deepEqual(job.rows[0].maintenance,maintenance);
  const changed=track(true,true);await changed.desk();const stale=await changed.start();assert.ok(stale);
  generation=id(17);
  assert.equal(await changed.runtime.verifyNativeRinging(stale.scope,stale.callId,stale.expires),false);
  generation=maintenance.assignmentId;
  const d=track();await d.desk();const lost=await d.start();
  allowed=false;
  assert.equal(await d.runtime.verifyNativeRinging(lost.scope,lost.callId,lost.expires),false);
} finally { all.forEach(x=>x.runtime.close()); }
console.log("Native runtime fixture: shared busy lease, exact device-bound synchronous same-call transfer, normal accepted/hangup signaling, foreground collision/cancel/disconnect/authority gates passed.");
