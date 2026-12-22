import { test } from "node:test";
import assert from "node:assert/strict";
import { verifyThreadVoiceEvidence, threadVoiceEnabled } from "../dist/services/internalCalls/threadVoiceAuthority.js";
import { ThreadVoiceRuntime } from "../dist/services/internalCalls/threadVoiceRuntime.js";
const id = n => `1463e353-67f6-4156-a648-${String(n).padStart(12,"0")}`;
function sample(n=0) {
  const [estateId,homeId,threadId,facility,resident] = [1,2,3,4,5].map(i=>id(n+i));
  const office = {actorId:facility,peerId:resident,surface:"facility",estateId,homeId,threadId};
  const app = {...office,actorId:resident,peerId:facility,surface:"consumer"};
  return {office, app, proof:{home:{id:homeId,estate_id:estateId},thread:{id:threadId,estate_id:estateId,home_id:homeId,kind:"direct",is_archived:false,user_a_id:resident,user_b_id:facility},
    estates:[{estate_id:estateId,user_id:facility,role:"facility_manager",status:"active"},{estate_id:estateId,user_id:resident,role:"member",status:"active"}],
    household:[{home_id:homeId,user_id:resident,role:"owner",status:"active"}],
    direct:[resident,facility].map(user_id=>({user_id,is_active:true,thread_id:threadId,estate_id:estateId,home_id:homeId}))}};
}
test("only current canonical home, exact authorized direct actors and explicit scope, on either surface",()=>{
  const a=sample();
  assert.deepEqual(verifyThreadVoiceEvidence(a.office,a.proof),verifyThreadVoiceEvidence(a.app,a.proof));
  assert.ok(verifyThreadVoiceEvidence(a.office,a.proof));
  for(const patch of [{estateId:id(91)},{homeId:id(92)},{threadId:id(93)},{peerId:id(94)},{actorId:id(95)},{surface:"consumer"}])
    assert.equal(verifyThreadVoiceEvidence({...a.office,...patch},a.proof),null);
  for(const patch of [{home_id:null},{is_archived:true},{kind:"group"},{user_b_id:id(99)}])
    assert.equal(verifyThreadVoiceEvidence(a.office,{...a.proof,thread:{...a.proof.thread,...patch}}),null);
  assert.equal(verifyThreadVoiceEvidence(a.office,{...a.proof,direct:[...a.proof.direct,{...a.proof.direct[0],user_id:id(90)}]}),null);
  assert.equal(verifyThreadVoiceEvidence(a.office,{...a.proof,direct:[{...a.proof.direct[0],is_active:false},a.proof.direct[1]]}),null);
});
test("base actor role and another estate never grant operator permission; revoked/member denial wins",()=>{
  const a=sample();
  const [manager,resident] = a.proof.estates;
  for (const unauthorized of [{role:"resident"},{status:"invited"},{status:"suspended"},{permissions:{"community.write":false}},{estate_id:id(999)}]){
    assert.equal(verifyThreadVoiceEvidence(a.office,{...a.proof,estates:[{...manager,...unauthorized},resident]}),null);
  }
  assert.equal(verifyThreadVoiceEvidence(a.office,{...a.proof,household:[{...a.proof.household[0],permissions:{"community.read":false}}]}),null);
  assert.equal(verifyThreadVoiceEvidence(a.office,{...a.proof,household:[]}),null);
  assert.equal(verifyThreadVoiceEvidence(a.office,{...a.proof,household:[...a.proof.household,{...a.proof.household[0],user_id:a.office.actorId}]}),null);
});
function fixture(samples, env={OYI_VERIFIED_THREAD_VOICE_ENABLED:"true"}) {
  const events=[], history=[];
  const runtime = new ThreadVoiceRuntime({
    authorize: async scope=>{
      const proof = samples.find(row=>row.office.threadId===scope.threadId)?.proof;
      return proof ? verifyThreadVoiceEvidence(scope,proof) : null;
    },
    iceConfig: async()=>({iceServers:[],iceTransportPolicy:"all"}),
    publish:(socketId,event,body)=>events.push({socketId,event,body}),
    persist:async(grant,entry)=>{history.push({grant,entry});return true;},
  },env);
  return {runtime,events,history};
}
test("off by default; two exact independent pairs can ring concurrently with no cross-thread leak", async()=>{
  const a=sample(), b=sample(10);
  const off=fixture([a],{});
  assert.equal(threadVoiceEnabled({OYI_INTERNAL_CALL_PILOT_ENABLED:"true"}),false);
  assert.equal((await off.runtime.register(a.office,"off",()=>true)).error,"not_available");
  off.runtime.close();
  const {runtime,events,history}=fixture([a,b]);
  try{
    for(const [scope,socket] of [[a.office,"desk-a"],[a.app,"phone-a"],[b.office,"desk-b"],[b.app,"phone-b"]]) assert.equal((await runtime.register(scope,socket,()=>true)).ok,true);
    assert.equal((await runtime.register({...a.office,threadId:b.office.threadId},"other-a",()=>true)).error,"already_registered");
    assert.equal((await runtime.dispatch("desk-a","start",{threadId:b.office.threadId})).error,"not_available");
    const [callA,callB]=await Promise.all([runtime.dispatch("desk-a","start",{threadId:a.office.threadId}),
      runtime.dispatch("phone-b","start",{threadId:b.office.threadId})]);
    assert.ok(callA.ok && callB.ok);
    assert.equal((await runtime.dispatch("phone-a","start",{threadId:a.office.threadId})).error,"call_in_progress");
    assert.equal((await runtime.dispatch("phone-a","accept",{threadId:a.office.threadId,callId:callB.callId})).error,"call_unavailable");
    assert.deepEqual(events.filter(x=>x.event.endsWith(":incoming")).map(x=>[x.socketId,x.body.threadId]).sort(),
      [["desk-b",b.office.threadId],["phone-a",a.office.threadId]]);
    await runtime.dispatch("phone-a","accept",{threadId:a.office.threadId,callId:callA.callId});
    await runtime.dispatch("desk-a","hangup",{threadId:a.office.threadId,callId:callA.callId});
    runtime.disconnect("desk-b");
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(history.length,2);
    assert.deepEqual(history.map(row=>[row.entry.callerId,row.entry.outcome]).sort(),
      [[a.office.actorId,"accepted"],[b.app.actorId,"interrupted"]]);
  } finally { runtime.close(); }
});
test("unarmed peer, flood, revocation and half-open disconnect cannot leak or create ghost history", async()=>{
  const a=sample();
  const {runtime,events,history}=fixture([a]);
  try {
    assert.equal((await runtime.register(a.office,"desk",()=>true)).ok,true);
    assert.equal((await runtime.dispatch("desk","start",{threadId:a.office.threadId})).error,"peer_not_ready");
    assert.equal((await runtime.dispatch("desk","start",{threadId:a.office.threadId})).error,"retry_later");
    assert.equal(events.length,0);
    let live=true;
    const register=runtime.register(a.app,"phone",()=>live);
    live=false;
    runtime.disconnect("phone");
    assert.equal((await register).ok,false);
    assert.equal((await runtime.register(a.app,"phone2",()=>true)).ok,true);
    const ring=await runtime.dispatch("phone2","start",{threadId:a.office.threadId});
    assert.equal(ring.ok,true);
    a.proof.household[0].status="suspended";
    assert.equal((await runtime.dispatch("desk","accept",{threadId:a.office.threadId,callId:ring.callId})).ok,false);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(history.length,0);
    assert.ok(events.every(e=>!e.body.ice));
  } finally { runtime.close(); }
});

test("draft wire enforces current socket auth, a versioned bounded capability and exact outbound scope", async()=>{
  const {attachThreadVoiceV1, makeThreadVoiceCapability, standardThreadVoicePacket,VOICE_V1}=await import("../dist/services/internalCalls/threadVoiceV1.js");
  const a=sample(), grant=verifyThreadVoiceEvidence(a.office,a.proof);
  const c=makeThreadVoiceCapability(a.office,grant,0);
  assert.equal(c.mode,"standard"); assert.equal(c.version,1); assert.equal(c.expiresAt,"1970-01-01T00:00:30.000Z");
  assert.equal(makeThreadVoiceCapability({...a.office,peerId:id(99)},grant),null);
  assert.deepEqual(standardThreadVoicePacket("internal-call:signal",a.office,{threadId:"forged",homeId:"wrong",kind:"offer"}),{
    event:VOICE_V1+"signal",body:{threadId:a.office.threadId,homeId:a.office.homeId,kind:"offer"}});
  assert.equal(standardThreadVoicePacket("message:new",a.office,{}),null);
  const {runtime,events}=fixture([a]);
  const handlers=new Map(), sock={id:"wire",connected:true,on(event,fn){handlers.set(event,fn);}};
  let resolved={actorId:a.office.actorId,estateId:a.office.estateId,surface:"facility"};
  attachThreadVoiceV1(sock,runtime,()=>resolved);
  const emit=(event,body)=>new Promise(resolve=>handlers.get(VOICE_V1+event)(body,resolve));
  try{
    const scope={threadId:a.office.threadId,homeId:a.office.homeId,estateId:a.office.estateId,peerId:a.office.peerId};
    assert.equal((await emit("register",{...scope,estateId:id(89),actorId:a.office.actorId})).ok,false);
    assert.equal((await emit("register",{...scope,actorId:id(99)})).ok,true);
    resolved={...resolved,actorId:id(90)};
    assert.equal((await emit("start",{threadId:a.office.threadId})).ok,false);
    assert.equal(events.length,0);
    handlers.get("disconnect")();
  } finally { runtime.close(); }
});

test("assignment generation changes fence previously registered Maintenance calls",async()=>{
 const a=sample();const ordinary=verifyThreadVoiceEvidence(a.office,a.proof);
 let marker={requestId:id(30),assignmentId:id(31)};
 const history=[],events=[];
 const runtime=new ThreadVoiceRuntime({
  authorize:async()=>({...ordinary,maintenance:{...marker}}),
  iceConfig:async()=>({iceServers:[],iceTransportPolicy:"all"}),
  publish:(socketId,event,body)=>events.push({socketId,event,body}),
  persist:async(grant,entry)=>{history.push({grant,entry});return true;}
 },{OYI_VERIFIED_THREAD_VOICE_ENABLED:"true"});
 try{
  assert.equal((await runtime.register(a.office,"job-desk",()=>true)).ok,true);
  assert.equal((await runtime.register(a.app,"job-phone",()=>true)).ok,true);
  const ring=await runtime.dispatch("job-desk","start",{threadId:a.office.threadId});
  assert.equal(ring.ok,true);
  marker={requestId:id(30),assignmentId:id(32)};
  assert.equal((await runtime.dispatch("job-phone","accept",{threadId:a.office.threadId,callId:ring.callId})).ok,false);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(history.length,0);
 }finally{runtime.close();}
});
