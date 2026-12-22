import assert from "node:assert/strict";
import {createHash,generateKeyPairSync,sign,randomBytes} from "node:crypto";
import jwtLib from "jsonwebtoken";
import {createNativeForegroundVerifier} from "../dist/services/internalCalls/standardVoiceNativeForeground.js";
import {createServer} from "node:http";
import express from "express";
import {WebSocket} from "ws";
import {createNativeVoiceActorAssertions} from "../dist/services/internalCalls/standardVoiceNativeActorAssertion.js";
import {createStandardNativeComposition} from "../dist/services/internalCalls/standardVoiceNativeComposition.js";
import {ThreadVoiceRuntime} from "../dist/services/internalCalls/threadVoiceRuntime.js";

const id=n=>`01234567-0000-4000-8000-${String(n).padStart(12,"0")}`;
const [threadId,estateId,homeId,fac,res,installationId]=Array.from({length:6},(_,i)=>id(i+1));
const pair={estateId,homeId,facilityActorId:fac,residentActorId:res};
const scope={threadId,estateId,homeId,actorId:fac,peerId:res,surface:"facility"};
const key=generateKeyPairSync("ec",{namedCurve:"prime256v1"}),spki=key.publicKey.export({type:"spki",format:"der"});
const pin=createHash("sha256").update(spki).digest("hex");
const voiceToken="ab".repeat(32);
const fixtureKey="foreground-fixture-only-key";
const jwt=(actor,extra={},key=fixtureKey)=>jwtLib.sign({id:actor,oyiSessionPurpose:"interactive_password_login",...extra},key,{expiresIn:"1h"});
const env={NODE_ENV:"production",OYI_NATIVE_VOIP_SANDBOX_ENABLED:"true",OYI_VERIFIED_THREAD_VOICE_ENABLED:"true",OYI_VERIFIED_THREAD_VOICE_TOPOLOGY:"single-instance",
  OYI_VERIFIED_THREAD_VOICE_DEVICE_CANARY:[threadId,estateId,homeId,fac,res,new Date(Date.now()+120_000).toISOString()].join(","),
  OYI_VOIP_SANDBOX_INSTALLATION_ID:installationId,OYI_VOIP_SANDBOX_INSTALLATION_SPKI_SHA256:pin};
let transport,authorized=true,delivery,deliveries=0,used=false;
const desk=[];
const authorize=async sc=>authorized&&sc.threadId===threadId&&sc.homeId===homeId&&sc.estateId===estateId?{threadId,pair}:null;
const runtime=new ThreadVoiceRuntime({authorize,
  iceConfig:async()=>({iceTransportPolicy:"relay",iceServers:[{urls:"turn:fixture.invalid",username:"fixture",credential:"fixture"}]}),
  publish:(socket,event,body)=>{ if(!transport?.dispatchEvent(socket,event,body))desk.push({socket,event,body}); },
  wakeNative:id=>transport?.wake(id)??Promise.resolve(null),persist:async()=>true},env);
const actorAssertions=createNativeVoiceActorAssertions({keyId:"fixture",key:Buffer.alloc(32,9)});
const bootstrap=randomBytes(32).toString("base64url");
const identityCalls=[];
const adapters={callerIdentity:async (scope)=>{identityCalls.push(scope);return {displayName:"Facility Test Operator",estateRoleLabel:"Facility Manager",unexpected:"never expose"};},actorAssertions,runtime,authorize,pinnedPublicKeySpki:spki,
  consumeApprovedVoucher:async (s,candidate)=>{if(candidate!==bootstrap||used||s.installationId!==installationId)return false;used=true;return true;},
  apns:{providerToken:async()=>jwt(fac),send:async request=>{delivery=request;deliveries++;return {status:process.env.OYI_FIXTURE_AMBIGUOUS_APNS==="1"?503:200};}},
  verifyConsumerBearer:createNativeForegroundVerifier({appJwtKey:fixtureKey,residentActorId:res,deadline:Date.now()+120_000,
    accountIsCurrent:async id=>authorized&&id===res})};
const signal=new AbortController().signal;
for(const bearer of [jwt(res,{oyiSessionPurpose:undefined}),jwt(res,{typ:"otp"}),jwt(res,{iat:Math.floor(Date.now()/1000)-301}),jwt(res,{},"another-key"),jwt(fac)]){
  assert.equal(await adapters.verifyConsumerBearer(bearer,signal),null);
}
authorized=false;assert.equal(await adapters.verifyConsumerBearer(jwt(res),signal),null);authorized=true;
assert.equal((await adapters.verifyConsumerBearer(jwt(res),signal)).actorId,res);
assert.equal(createStandardNativeComposition({...env,OYI_NATIVE_VOIP_SANDBOX_ENABLED:"false"},adapters),null);
transport=createStandardNativeComposition(env,adapters);
assert.ok(transport);
const app=express();app.use(transport.router);app.get("/unrelated",(_q,s)=>s.sendStatus(200));
const server=createServer(app),detach=transport.attach(server);
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const host="127.0.0.1:"+server.address().port;
const path="/voice/native";
const headers={authorization:"Bearer "+jwt(res),"content-type":"application/json","x-oyi-native-installation":installationId};
const post=(sub,body,h=headers)=>fetch("http://"+host+path+sub,{method:"POST",headers:h,body:JSON.stringify(body)});
const signed=lines=>sign("sha256",Buffer.from(lines.join("\n")),key.privateKey).toString("base64url");
async function wsDenied(pathSuffix,h){
  const ws=new WebSocket("ws://"+host+path+pathSuffix,{headers:h});
  return new Promise((resolve,reject)=>{ws.on("error",()=>resolve());ws.on("open",()=>{ws.terminate();reject(new Error("unexpected websocket"));});});
}
let ws;
try {
  assert.equal((await fetch("http://"+host+"/unrelated")).status,200);
  const exchangeHeaders={"content-type":"application/json","x-oyi-native-installation":installationId};
  assert.equal((await post("/permit",{installationId,actorId:res})).status,400);
  assert.equal((await post("/permit",{installationId},{...exchangeHeaders,origin:"capacitor://localhost"})).status,403);
  await new Promise(resolve=>setTimeout(resolve,2050));
  assert.equal((await post("/permit",{installationId},{...headers,authorization:"Bearer "+jwt(fac)})).status,403);
  await new Promise(resolve=>setTimeout(resolve,2050));
  const permission=await (await post("/permit",{installationId})).json();
  const signedRequest={installationId,bootstrap,permit:permission.permit,
    signature:signed(["oyi-native-voip-exchange-v1",permission.permit,installationId,bootstrap])};
  assert.equal((await post("/exchange",{...signedRequest,signature:signed(["different"])},exchangeHeaders)).status,403);
  assert.equal((await post("/exchange",signedRequest,headers)).status,400);
  const resp=await post("/exchange",signedRequest,exchangeHeaders);
  assert.equal(resp.status,200);assert.equal(resp.headers.get("cache-control"),"no-store");
  const exchanged=await resp.json(),nativeHeaders={...headers,authorization:"Bearer "+exchanged.nativeActorAssertion,"x-oyi-native-pilot":exchanged.nativeToken};
  const oldBearer={...nativeHeaders,authorization:headers.authorization};
  const nativeIdentity=actorAssertions.verify(exchanged.nativeActorAssertion);
  const incorrectGeneration=actorAssertions.issue({...nativeIdentity,sessionId:id(89)},installationId);
  assert.equal((await post("/challenge",{installationId},oldBearer)).status,403);
  assert.equal((await post("/challenge",{installationId},{...nativeHeaders,authorization:"Bearer "+incorrectGeneration})).status,403);
  assert.equal((await post("/exchange",signedRequest,exchangeHeaders)).status,403);
  assert.equal((await post("/challenge",{installationId},{...nativeHeaders,"x-oyi-native-installation":id(99)})).status,403);
  assert.equal((await post("/challenge",{installationId})).status,403);
  const c=await (await post("/challenge",{installationId},nativeHeaders)).json();
  const enroll=await post("/register",{installationId,challengeId:c.challengeId,publicKeySpki:spki.toString("base64url"),token:voiceToken,
    signature:signed(["oyi-native-voip-register-v1",c.challengeId,c.challenge,installationId,voiceToken])},nativeHeaders);
  assert.equal(enroll.status,200);
  await wsDenied("/socket",headers);
  await wsDenied("/socket",oldBearer);
  await wsDenied("/socket?x=1",nativeHeaders);
  assert.deepEqual(identityCalls,[],"unbound and unauthorized sockets must never look up identity");
  const started=await runtime.register(scope,"desk",()=>authorized);assert.ok(started.ok);
  assert.equal((await runtime.dispatch("desk","start",{threadId:id(404)})).ok,false);
  assert.equal(deliveries,0);
  const foreground={...scope,actorId:res,peerId:fac,surface:"consumer"};
  assert.equal((await runtime.register(foreground,"resident-web",()=>authorized)).ok,true);
  const seat=await runtime.dispatch("desk","start",{threadId});assert.ok(seat.ok);
  assert.ok(!desk.some(x=>x.socket==="resident-web"),"native preference must not ring foreground");
  assert.equal((await runtime.dispatch("resident-web","accept",{threadId,callId:seat.callId})).ok,false);
  const wake={payload:JSON.parse(delivery.payload)};
  assert.equal(deliveries,1);
  assert.equal(delivery.origin,"https://api.sandbox.push.apple.com");
  assert.deepEqual(Object.keys(wake.payload).sort(),["aps","callId","expiresAt","handoff","v"]);
  assert.equal(wake.payload.callId,seat.callId);
  assert.equal((await runtime.dispatch("desk","start",{threadId})).ok,false);
  assert.equal(deliveries,1);
  async function lookup(displayCall, domain){
    const probe=new WebSocket("ws://"+host+path+"/socket",{headers:nativeHeaders});
    return await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{probe.terminate();reject(new Error("preview timeout"));},4000);
      probe.on("close",()=>{clearTimeout(timer);resolve(null);});
      probe.on("error",reject);
      probe.on("message",raw=>{
        const frame=JSON.parse(raw.toString());
        if(frame.t==="challenge"){
          probe.send(JSON.stringify({v:1,t:"preview",requestId:id(93),callId:displayCall,handoff:wake.payload.handoff,
            signature:signed([domain,frame.challenge,displayCall,wake.payload.handoff,installationId])}));
        }else{clearTimeout(timer);probe.terminate();resolve(frame);}
      });
    });
  }
  const domain="oyi-native-voip-caller-display-v1";
  for(const [wrongCall,wrongDomain] of [[id(404),domain],[seat.callId,"oyi-native-voip-bind-v1"]])
    assert.notEqual((await lookup(wrongCall,wrongDomain))?.t,"caller_display");
  assert.deepEqual(identityCalls,[]);
  const preview=await lookup(seat.callId,domain);
  assert.equal(preview.t,"caller_display");assert.equal(preview.callId,seat.callId);
  assert.deepEqual(preview.callerIdentity,{displayName:"Facility Test Operator",estateRoleLabel:"Facility Manager"});
  assert.notEqual((await lookup(seat.callId,domain))?.t,"caller_display");
  assert.equal(identityCalls.length,1,"duplicate lookup must not hit identity store");
  ws=new WebSocket("ws://"+host+path+"/socket",{headers:nativeHeaders});
  const frames=[],wait=async pred=>{
    for(let i=0;i<100;i++){const found=frames.find(pred);if(found)return found;await new Promise(r=>setTimeout(r,15));}
    throw new Error("no expected frame");
  };
  ws.on("message",x=>frames.push(JSON.parse(x.toString())));
  const challenge=await wait(x=>x.t==="challenge");
  ws.send(JSON.stringify({v:1,t:"bind",requestId:id(90),callId:seat.callId,handoff:wake.payload.handoff,
    signature:signed(["oyi-native-voip-bind-v1",challenge.challenge,seat.callId,wake.payload.handoff,installationId])}));
  const bound=await wait(x=>x.t==="bound");
  assert.equal(bound.callId,seat.callId);
  assert.deepEqual(identityCalls,Array(2).fill({threadId,homeId,estateId,callerId:fac,recipientId:res}));
  assert.deepEqual(bound.callerIdentity,{displayName:"Facility Test Operator",estateRoleLabel:"Facility Manager"});
  assert.equal((await runtime.dispatch("resident-web","accept",{threadId,callId:seat.callId})).ok,false);
  ws.send(JSON.stringify({v:1,t:"command",requestId:id(91),name:"accept",body:{threadId,callId:seat.callId}}));
  const accepted=await wait(x=>x.t==="event"&&x.name==="state"&&x.body.state==="accepted");
  assert.equal(accepted.body.callId,seat.callId);
  assert.equal(accepted.body.ice.iceTransportPolicy,"relay");
  const closed=new Promise(resolve=>ws.once("close",resolve));
  assert.equal((await post("/revoke",{installationId},nativeHeaders)).status,200);
  ws.send(JSON.stringify({v:1,t:"command",requestId:id(92),name:"hangup",body:{threadId,callId:seat.callId}}));
  await closed;
  assert.ok(desk.some(x=>x.body?.state==="ended"));
  assert.equal((await post("/challenge",{installationId},nativeHeaders)).status,403);
  await new Promise(resolve=>setTimeout(resolve,8050));
  const fallback=await runtime.dispatch("desk","start",{threadId});
  assert.equal(fallback.ok,true,"idle web restores after native departure; expired enrollment uses foreground");
  assert.equal(deliveries,1);
  assert.ok(desk.some(x=>x.socket==="resident-web"&&x.event==="internal-call:incoming"&&x.body.callId===fallback.callId));
  actorAssertions.close();
  assert.equal(actorAssertions.verify(exchanged.nativeActorAssertion),null);
}finally{
  ws?.terminate();transport.close();detach();runtime.close();
  await new Promise(resolve=>server.close(resolve));
}
console.log("Actual HTTP and WebSocket loopback: exact routes, signed actor/bootstrap/installation, challenge handoff, relay accepted, revocation and deny fixtures passed.");
