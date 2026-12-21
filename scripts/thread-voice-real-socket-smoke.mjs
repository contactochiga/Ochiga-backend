import {createServer} from "node:http";
import assert from "node:assert/strict";
import {Server} from "socket.io";
const {io:connect}=await import(process.env.SOCKET_IO_CLIENT_MODULE || "socket.io-client");
import {verifyThreadVoiceEvidence,integratedThreadVoiceEnabled} from "../dist/services/internalCalls/threadVoiceAuthority.js";
import {VOICE_V1} from "../dist/services/internalCalls/threadVoiceV1.js";
// Use fake config only to load modules; all security/DB ports in this test
// are explicitly replaced by local fixture evidence and no network other
// than the throwaway loopback Socket.IO server is contacted.
process.env.SUPABASE_URL ||= "http://127.0.0.1:19999";
process.env.SUPABASE_SERVICE_ROLE_KEY ||= "fixture-only";
const {createThreadVoiceSocketRegistrar}=await import("../dist/services/internalCalls/threadVoiceSocketRegistrar.js");
const id=n=>`1463e353-67f6-4156-a648-${String(n).padStart(12,"0")}`;
function make(n){
  const [estateId,homeId,threadId,o,r]=[1,2,3,4,5].map(k=>id(k+n));
  const direct=[o,r].map(user_id=>({user_id,thread_id:threadId,estate_id:estateId,home_id:homeId,is_active:true}));
  const proof={home:{id:homeId,estate_id:estateId},thread:{id:threadId,estate_id:estateId,home_id:homeId,is_archived:false,kind:"direct",user_a_id:o,user_b_id:r},
    estates:[{user_id:o,estate_id:estateId,role:"facility_manager",status:"active"},{user_id:r,estate_id:estateId,role:"member",status:"active"}],
    household:[{user_id:r,home_id:homeId,role:"owner",status:"active"}],direct};
  return {o,r,threadId,estateId,homeId,proof};
}
const a=make(0),b=make(10), seen=[], diagnostics=[];
const http=createServer(), server=new Server(http);
const env={NODE_ENV:"test",OYI_VERIFIED_THREAD_VOICE_ENABLED:"true",OYI_VERIFIED_THREAD_VOICE_TOPOLOGY:"single-instance",
  OYI_VERIFIED_THREAD_VOICE_PRIVATE_DIAGNOSTICS:"true",
  OYI_VERIFIED_THREAD_VOICE_DEVICE_CANARY:[a.threadId,a.estateId,a.homeId,a.o,a.r,new Date(Date.now()+60_000).toISOString()].join(",")};
assert.equal(integratedThreadVoiceEnabled({OYI_VERIFIED_THREAD_VOICE_ENABLED:"true"}),false);
assert.equal(integratedThreadVoiceEnabled({...env,OYI_INTERNAL_CALL_PILOT_ENABLED:"true"}),false);
const registrar=createThreadVoiceSocketRegistrar(server,{env,testPorts:{
  authorize:async scope=>{const proof=[a,b].find(row=>row.threadId===scope.threadId)?.proof;return proof?verifyThreadVoiceEvidence(scope,proof):null;},
  iceConfig:async()=>({iceServers:[],iceTransportPolicy:"all"}),
  diagnostic:event=>diagnostics.push(event),
  persist:async (grant,entry)=>{seen.push({grant,entry});return true;},
}});
const known=new Set([a.o,a.r,b.o,b.r,id(55)]);
server.use((s,next)=>{
  const id=s.handshake.auth.actor;
  if(!known.has(id))return next(new Error("fixture authentication failed"));
  s.data.user={id};s.data.authenticatedTokenExpiresAt=Date.now()+60_000;
  next();
});
server.on("connection",s=>{
  const binding=registrar.attach(s);
  s.on("fixture:scope",()=>{
    s.data.active_scope={estate_id:id(55),home_id:null};
    binding?.scopeChanged(true);
  });
});
await new Promise(resolve=>http.listen(0,"127.0.0.1",resolve));
const url="http://127.0.0.1:"+http.address().port;
const clients=[];
async function join(actor,origin){
  const s=connect(url,{forceNew:true,reconnection:false,transports:["websocket"],auth:{actor},extraHeaders:{Origin:origin}});
  clients.push(s);
  await new Promise((resolve,reject)=>{s.once("connect",resolve);s.once("connect_error",reject);});
  return s;
}
const emit=(s,event,payload)=>new Promise((resolve,reject)=>s.timeout(1_500).emit(VOICE_V1+event,payload,(error,ack)=>error?reject(error):resolve(ack)));
const once=(s,event)=>new Promise((resolve,reject)=>{const t=setTimeout(()=>reject(new Error("no "+event)),1_500);s.once(VOICE_V1+event,payload=>{clearTimeout(t);resolve(payload);});});
const reg=(pair,peerId)=>({threadId:pair.threadId,estateId:pair.estateId,homeId:pair.homeId,peerId});
try {
  const [desk,phone,otherDesk,otherPhone,outsider]=await Promise.all([
    join(a.o,"https://facility.getoyi.com"),join(a.r,"capacitor://localhost"),
    join(b.o,"https://facility.getoyi.com"),join(b.r,"https://app.getoyi.com"),join(id(55),"https://facility.getoyi.com"),
  ]);
  let leaks=0;
  outsider.on(VOICE_V1+"incoming",()=>leaks++);
  assert.equal((await emit(outsider,"register",reg(a,a.r))).ok,false);
  assert.equal((await emit(desk,"register",reg(b,b.r))).ok,false);
  assert.equal((await emit(desk,"register",reg(a,a.r))).ok,true);
  assert.equal((await emit(phone,"register",reg(a,a.o))).ok,true);
  assert.equal((await emit(otherDesk,"register",reg(b,b.r))).ok,true);
  assert.equal((await emit(otherPhone,"register",reg(b,b.o))).ok,true);
  const ringA=once(phone,"incoming"),ringB=once(otherDesk,"incoming");
  const [x,y]=await Promise.all([emit(desk,"start",{threadId:a.threadId}),emit(otherPhone,"start",{threadId:b.threadId})]);
  assert.ok(x.ok&&y.ok);
  assert.deepEqual((await Promise.all([ringA,ringB])).map(r=>[r.threadId,r.homeId,r.callerId]),[[a.threadId,a.homeId,a.o],[b.threadId,b.homeId,b.r]]);
  env.OYI_VERIFIED_THREAD_VOICE_PRIVATE_DIAGNOSTICS="false";
  assert.equal((await emit(phone,"accept",{threadId:a.threadId,callId:y.callId})).ok,false);
  assert.deepEqual(diagnostics,[],"default-off logging");
  env.OYI_VERIFIED_THREAD_VOICE_PRIVATE_DIAGNOSTICS="true";
  assert.equal((await emit(phone,"accept",{threadId:a.threadId,callId:y.callId})).ok,false);
  assert.equal((await emit(phone,"accept",{threadId:a.threadId,callId:x.callId})).ok,true);
  const reverse={threadId:b.threadId,callId:y.callId};
  const reverseSignal=(socket,kind)=>emit(socket,"signal",{...reverse,kind,data:{type:kind,sdp:"v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"}});
  assert.equal((await emit(otherPhone,"accept",reverse)).ok,false,"caller cannot answer on behalf of operator");
  assert.equal((await emit(otherDesk,"accept",reverse)).ok,true);
  const reverseOffer=once(otherDesk,"signal");
  assert.equal((await reverseSignal(otherPhone,"offer")).ok,true);
  assert.equal((await reverseOffer).homeId,b.homeId);
  const reverseAnswer=once(otherPhone,"signal");
  assert.equal((await reverseSignal(otherDesk,"answer")).ok,true);
  assert.equal((await reverseAnswer).threadId,b.threadId);
  await Promise.all([otherPhone,otherDesk].map(async socket=>
    assert.equal((await emit(socket,"media",{...reverse,state:"connected"})).ok,true)));
  const offerDelivery=once(phone,"signal");
  assert.equal((await emit(desk,"signal",{threadId:a.threadId,callId:x.callId,kind:"offer",data:{type:"offer",sdp:"v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"}})).ok,true);
  assert.equal((await offerDelivery).homeId,a.homeId);
  const media = (socket, state, callId = x.callId) => emit(socket,"media",{threadId:a.threadId,callId,state});
  assert.equal((await media(phone,"connected")).ok,false,"connection report before SDP answer");
  assert.equal((await emit(phone,"signal",{threadId:a.threadId,callId:x.callId,kind:"answer",data:{type:"answer",sdp:"v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"}})).ok,true);
  assert.equal((await media(otherDesk,"connected")).ok,false,"wrong scope");
  assert.equal((await media(phone,"connected",y.callId)).ok,false,"wrong call");
  assert.equal((await media(phone,"connected")).ok,true);
  await new Promise(resolve=>setTimeout(resolve,1100));
  assert.equal((await media(desk,"connected")).ok,true);
  assert.equal((await media(desk,"connected")).ok,true,"duplicate report is idempotent");
  await new Promise(resolve=>setTimeout(resolve,1100));
  assert.equal((await media(phone,"reconnecting")).ok,true);
  await new Promise(resolve=>setTimeout(resolve,1100));
  const endA=once(phone,"state");
  desk.emit("fixture:scope");
  assert.equal((await endA).state,"ended");
  assert.equal((await emit(desk,"start",{threadId:a.threadId})).ok,false);
  const reverseHistory=[once(otherDesk,"history"),once(otherPhone,"history")];
  let crossHistory=0;
  phone.on(VOICE_V1+"history",entry=>{if(entry.callId===y.callId)crossHistory++;});
  assert.equal((await emit(otherPhone,"hangup",reverse)).ok,true);
  for(const event of await Promise.all(reverseHistory)) {
    assert.equal(event.callId,y.callId);
    assert.equal(event.threadId,b.threadId);
    assert.equal(event.homeId,b.homeId);
  }
  assert.equal(crossHistory,0);
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(leaks,0);
  assert.deepEqual(seen.map(i=>[i.grant.threadId,i.entry.outcome]).sort(),[[a.threadId,"interrupted"],[b.threadId,"accepted"]]);
  assert.equal(seen.find(i=>i.grant.threadId===a.threadId).entry.durationSeconds,1);
  assert.ok(seen.find(i=>i.grant.threadId===b.threadId).entry.durationSeconds>=3);
  assert.deepEqual(diagnostics,[
    {stage:"accept",result:"call_unavailable"},
    {stage:"accept",result:"accepted"},
    {stage:"end",reason:"disconnected",accepted:true,bothMediaObserved:true}
  ],"emit only a bounded sanitized record for the exact configured conversation; parallel home must not emit");
  console.log("Loopback Socket.IO registrar passed: two parallel homes, authenticated origin/context, exact canonical SDP and scope teardown.");
} finally {
  for(const s of clients)s.disconnect();
  registrar.close();
  await server.close();
}
