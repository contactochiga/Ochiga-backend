import assert from "node:assert/strict";
import { sendSandboxVoip, sandboxVoipHttp2 } from "../dist/services/internalCalls/standardVoiceSandboxApns.js";
let now=Date.now();
const callId="01234567-89ab-4def-8123-456789abcdef";
const fixture={token:"ab".repeat(32),topic:"com.ochiga.oyios.voip",sandbox:true,
  payload:{v:1,callId,expiresAt:new Date(now+24_000).toISOString(),handoff:"A".repeat(43),unapproved:"not on the wire"}};
let observed=[],status=200, signCount=0;
const ports={now:()=>now,providerToken:async()=>{signCount++;return "fixture.jwt.signer";},send:async(request,signal)=>{observed.push([request,signal]);return {status};}};
for (const candidate of [
  {...fixture,sandbox:false},
  {...fixture,topic:"com.ochiga.oyios"},
  {...fixture,token:fixture.token+"/private"},
  {...fixture,payload:{...fixture.payload,handoff:"https://example.invalid"}},
  {...fixture,payload:{...fixture.payload,expiresAt:new Date(now+31_000).toISOString()}},
]) assert.equal(await sendSandboxVoip(candidate,ports),"invalid");
assert.equal(signCount,0);
assert.equal(await sendSandboxVoip(fixture,ports),"accepted");
assert.equal(observed.length,1);
const [request,signal]=observed[0];
assert.equal(request.origin,"https://api.sandbox.push.apple.com");
assert.deepEqual(request.headers,{
  ":method":"POST",":path":"/3/device/"+fixture.token,"content-type":"application/json",
  authorization:"bearer fixture.jwt.signer","apns-push-type":"voip","apns-topic":"com.ochiga.oyios.voip",
  "apns-priority":"10","apns-expiration":"0"
});
assert.deepEqual(JSON.parse(request.payload),{aps:{},v:1,callId,expiresAt:fixture.payload.expiresAt,handoff:fixture.payload.handoff});
assert.equal(signal.aborted,false);
// Verify these guards reject before opening a real socket; never call the
// driver with an eligible live request during the fixture suite.
await assert.rejects(()=>sandboxVoipHttp2({...request,origin:"https://api.push.apple.com"},signal),/invalid_request/);
await assert.rejects(()=>sandboxVoipHttp2({...request,headers:{...request.headers,"apns-topic":"wrong"}},signal),/invalid_request/);

for (const [code,outcome] of [[410,"unregistered"],[403,"rejected"],[503,"unavailable"],[429,"unavailable"]]) {
  status=code;
  const before=observed.length;
  assert.equal(await sendSandboxVoip(fixture,ports),outcome);
  assert.equal(observed.length,before+1,"no retry");
}
assert.equal(await sendSandboxVoip(fixture,{...ports,providerToken:async()=>"invalid\r\nheader"}),"not_ready");
assert.equal(await sendSandboxVoip(fixture,{...ports,providerToken:async()=>{throw new Error("secret from signer");}}),"not_ready");
assert.equal(await sendSandboxVoip(fixture,{...ports,send:async()=>{throw new Error("do not return provider failures");}}),"unavailable");
const before=observed.length;
assert.equal(await sendSandboxVoip(fixture,{...ports,providerToken:async()=>{ now+=25_000;return "fixture.jwt.signer"; }}),"expired");
assert.equal(observed.length,before);
const short={...fixture,payload:{...fixture.payload,expiresAt:new Date(Date.now()+80).toISOString()}};
let cancelled=false;
const result=await sendSandboxVoip(short,{providerToken:ports.providerToken,send:async(_,s)=>new Promise(resolve=>s.addEventListener("abort",()=>{cancelled=true;resolve({status:503});}))});
assert.equal(result,"expired");
assert.ok(cancelled,"hung transport was aborted");
console.log("Sandbox VoIP adapter verified against injected fixture: origin, topic, expiration, minimized envelope, abortion and sanitized outcomes.");
