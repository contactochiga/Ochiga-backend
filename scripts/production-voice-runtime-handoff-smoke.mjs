import assert from "node:assert/strict";
import {createServer} from "node:http";
import {createHash,generateKeyPairSync,randomUUID,sign} from "node:crypto";
import {WebSocket} from "ws";
import {ThreadVoiceRuntime} from "../dist/services/internalCalls/threadVoiceRuntime.js";
import {productionVoiceCapability,createProductionVoiceCapability} from "../dist/services/internalCalls/productionVoiceCapability.js";
import {createProductionVoiceRuntimeComposition} from "../dist/services/internalCalls/productionVoiceRuntimeComposition.js";
const id=n=>"52aa0000-0000-4000-8000-"+String(n).padStart(12,"0");
const [threadId,estateId,homeId,facility,resident,installationId,sessionId,requestId,assignmentId]=Array.from({length:9},(_,i)=>id(i+1));
const pair={estateId,homeId,facilityActorId:facility,residentActorId:resident};
const fac={threadId,estateId,homeId,surface:"facility",actorId:facility,peerId:resident};
const home={...fac,surface:"consumer",actorId:resident,peerId:facility};
const key=generateKeyPairSync("ec",{namedCurve:"prime256v1"}),spki=key.publicKey.export({type:"spki",format:"der"});
const sha=x=>createHash("sha256").update(x).digest("hex");
const keyDigest=sha(spki),token="ab".repeat(32),tokenDigest=sha(token);
const {createProductionVoiceMaterialSealer}=await import("../dist/services/internalCalls/productionVoiceMaterialSeal.js");
const base={NODE_ENV:"production",OYI_VERIFIED_THREAD_VOICE_ENABLED:"true",OYI_VERIFIED_THREAD_VOICE_TOPOLOGY:"single-instance",OYI_VERIFIED_THREAD_VOICE_DEVICE_CANARY:[threadId,estateId,homeId,facility,resident,new Date(Date.now()+120_000).toISOString()].join(","),
 OYI_PRODUCTION_VOICE_CONSUMER_APP_ID:"ABCDEFGHIJ.com.fixture.oyi",OYI_PRODUCTION_VOICE_MATERIAL_KEY_ID:"fixture",OYI_PRODUCTION_VOICE_MATERIAL_KEY_BASE64URL:Buffer.alloc(32,3).toString("base64url")};
for(const k of ["RUNTIME_HANDOFF","NATIVE_DELIVERY","DELIVERY_LEASE","NATIVE_PERMIT","LATE_BIND","ENROLLMENT_HTTP","APP_ATTEST_VERIFIER","INSTALL_AUTHORITY","LOGIN_AUTHORITY"])base["OYI_PRODUCTION_VOICE_"+k+"_ENABLED"]="true";
const s={actorId:resident,estateId,homeId,surface:"consumer",installationId,sessionId,expires:Date.now()+90000};
const sealer=createProductionVoiceMaterialSealer(base),envelope=sealer.seal("apns-production-token",s,tokenDigest,Buffer.from(token));
const ice={iceServers:[{urls:"turn:fixture.invalid",username:"fixture",credential:"fixture"}],iceTransportPolicy:"relay"};
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function run(mode,maintenance=false){
 const env={...base},rows=[],seen=[],sends=[],claims=new Set();let current=true,grantCurrent=true,comp,leaseExpires=s.expires;
 const grant={threadId,pair,...(maintenance?{maintenance:{requestId,assignmentId}}:{})};
 const authorize=async scope=>grantCurrent&&scope.threadId===threadId&&scope.estateId===estateId&&scope.homeId===homeId&&[facility,resident].includes(scope.actorId)?grant:null;
 const runtime=new ThreadVoiceRuntime({authorize,iceConfig:async()=>ice,publish:(socket,event,body)=>{seen.push({socket,event,body});comp?.dispatchEvent(socket,event,body);},persist:async(g,e)=>{rows.push({g,e});return true;},wakeNative:id=>comp.wake(id)},env);
 const rpc=async(name,args)=>{
  let data=null;
  if(name==="lookup_leased_production_voice_delivery_seats")data=current?[{session:s,keyDigest,tokenDigest,envelope}]:[];
  if(name==="claim_leased_production_voice_delivery"){data=current&&!claims.has(args.c);if(data)claims.add(args.c);}
  if(name==="production_voice_delivery_lease_current")data=current;
  if(name==="read_production_voice_handoff_seat"&&args.sid===sessionId&&args.i===installationId&&args.k===keyDigest&&args.t===tokenDigest)data=current?{session:s,spki:spki.toString("base64url"),leaseExpires}:null;
  return {data,error:null};
 };
 comp=createProductionVoiceRuntimeComposition(env,{runtime,rpc,authorizeScope:authorize,authorize:async c=>authorize(c.scope),callerIdentity:async()=>({displayName:"Fixture Technician",estateRoleLabel:"Maintenance"}),providerToken:async()=>"a.b.c",send:async req=>{sends.push(JSON.parse(req.payload));return {status:mode==="failed"?400:mode==="ambiguous"?503:200};}});
 assert.ok(comp);
 assert.equal(await productionVoiceCapability(fac),null);
 const http=createServer();comp.attach(http);
 const ready=await productionVoiceCapability(fac);assert.equal(ready.canStart,true);assert.equal(ready.canReceive,false);
 if(maintenance)assert.deepEqual(ready.maintenance,{requestId,assignmentId});
 assert.equal(await productionVoiceCapability(home),null);
 assert.equal(await productionVoiceCapability({...fac,homeId:id(99)}),null);
 assert.equal(await createProductionVoiceCapability(env,{isMounted:()=>false,authorize,rpc})(fac),null);
 grantCurrent=false;assert.equal(await productionVoiceCapability(fac),null);grantCurrent=true;
 current=false;assert.equal(await productionVoiceCapability(fac),null);current=true;
 leaseExpires=Date.now()-1;assert.equal(await productionVoiceCapability(fac),null);leaseExpires=s.expires;
 env.OYI_PRODUCTION_VOICE_RUNTIME_HANDOFF_ENABLED="false";assert.equal(await productionVoiceCapability(fac),null);env.OYI_PRODUCTION_VOICE_RUNTIME_HANDOFF_ENABLED="true";
await new Promise(r=>http.listen(0,"127.0.0.1",r));
 const url="ws://127.0.0.1:"+http.address().port+"/voice/production/socket";
 let ws;
 try{
  assert.equal((await runtime.register(fac,"desk",()=>true)).ok,true);
  if(["foreground","failed","ambiguous"].includes(mode))assert.equal((await runtime.register(home,"web",()=>true)).ok,true);
  const started=await runtime.dispatch("desk","start",{threadId});if(mode==="failed"){assert.equal(started.ok,false);assert.equal(seen.length,0);assert.equal(rows.length,0);return;}
  assert.equal(started.ok,true,JSON.stringify(started));
  if(mode==="ambiguous"){assert.equal(seen.length,0);assert.equal(rows.length,0);return;}
  const payload=sends[0];assert.deepEqual(Object.keys(payload).sort(),["aps","callId","expiresAt","handoff","v"]);
  assert.equal((await runtime.register(home,"other",()=>true)).ok,false);
  const headers={"X-Oyi-Voice-Installation":installationId,"X-Oyi-Voice-Call":payload.callId,"X-Oyi-Voice-Handoff":payload.handoff};
  if(mode==="wrong")headers["X-Oyi-Voice-Installation"]=id(99);
  ws=new WebSocket(url,{headers});const frames=[];
  ws.on("message",raw=>frames.push(JSON.parse(raw.toString())));ws.on("error",()=>{});
  const waitFrame=async pred=>{for(let i=0;i<120;i++){const f=frames.find(pred);if(f)return f;await pause(15);}throw Error("missing frame "+JSON.stringify(frames));};
  if(mode==="wrong"){await new Promise(r=>ws.once("close",r));assert.equal(frames.length,0);return;}
  const challenge=await waitFrame(f=>f.t==="challenge");
  const proof=(action)=>({v:1,t:action,requestId:randomUUID(),callId:payload.callId,handoff:payload.handoff,signature:sign("sha256",Buffer.from(["oyi-production-voice-handoff-"+action+"-v1",challenge.challenge,payload.callId,payload.handoff,installationId,sessionId].join("\n")),key.privateKey).toString("base64url")});
  ws.send(JSON.stringify(proof("preview")));
  const preview=await waitFrame(f=>f.t==="previewed");assert.equal(preview.callerIdentity.displayName,"Fixture Technician");assert.equal(preview.threadId,undefined);assert.equal(rows.length,0);assert.equal(seen.length,0);
  if(mode==="cancel"){await runtime.dispatch("desk","hangup",{threadId,callId:payload.callId});await pause(50);ws.send(JSON.stringify(proof("bind")));const no=await waitFrame(f=>f.t==="ack");assert.equal(no.ok,false);assert.equal(rows.length,1);return;}
  if(mode==="revoked")current=false;
  if(mode==="reassigned")grantCurrent=false;
  ws.send(JSON.stringify(proof("bind")));
  if(!current||!grantCurrent){const no=await waitFrame(f=>f.t==="ack");assert.equal(no.ok,false);return;}
  const bound=await waitFrame(f=>f.t==="bound");assert.equal(bound.threadId,threadId);assert.equal(bound.callerIdentity.displayName,"Fixture Technician");
  const cmd=(name)=>({v:1,t:"command",name,requestId:randomUUID(),body:{threadId,callId:payload.callId}});
  const ac=cmd("accept");ws.send(JSON.stringify(ac));assert.equal((await waitFrame(f=>f.t==="ack"&&f.requestId===ac.requestId)).ok,true);
  assert.ok(await waitFrame(f=>f.t==="event"&&f.name==="state"&&f.body.state==="accepted"));
  const duplicate=cmd("accept");ws.send(JSON.stringify(duplicate));assert.equal((await waitFrame(f=>f.t==="ack"&&f.requestId===duplicate.requestId)).ok,false);
  ws.send(JSON.stringify(cmd("hangup")));await pause(100);
  assert.equal(rows.length,1);assert.equal(rows[0].e.callId,payload.callId);if(maintenance)assert.deepEqual(rows[0].g.maintenance,{requestId,assignmentId});
 }finally{ws?.terminate();comp.close();runtime.close();await new Promise(r=>http.close(r));}
}
assert.equal(createProductionVoiceRuntimeComposition({...base,OYI_PRODUCTION_VOICE_RUNTIME_HANDOFF_ENABLED:"false"},{}),null);
for(const mode of ["wrong","cancel","revoked","reassigned","success","foreground","failed","ambiguous"])await run(mode,mode==="reassigned"||mode==="success");
console.log("Production handoff: real WebSocket, opaque push, verified preview without media seat, exact bound key, current lease/assignment recheck, cancel, accepted terminal maintenance history passed.");
