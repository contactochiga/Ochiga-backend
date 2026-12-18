import assert from "node:assert/strict";
import {StandardVoiceNativeGeneration} from "../dist/services/internalCalls/standardVoiceNativeGeneration.js";
const uuid=n=>`01234567-0000-4000-8000-${String(n).padStart(12,"0")}`;
const [threadId,estateId,homeId,facility,resident,install]=Array.from({length:6},(_,i)=>uuid(i+1));
let now=Date.now(), active=true, approved=false, revoked=[], block=null;
const env={NODE_ENV:"production",OYI_NATIVE_VOIP_SANDBOX_ENABLED:"true",OYI_VERIFIED_THREAD_VOICE_ENABLED:"true",OYI_VERIFIED_THREAD_VOICE_TOPOLOGY:"single-instance",
  OYI_VERIFIED_THREAD_VOICE_DEVICE_CANARY:[threadId,estateId,homeId,facility,resident,new Date(now+20*60_000).toISOString()].join(","),
  OYI_VOIP_SANDBOX_INSTALLATION_ID:install};
const generation=new StandardVoiceNativeGeneration(env,{
  approvePilot:async s=>approved&&s.threadId===threadId&&s.facilityActorId===facility,
  scopeIsCurrent:async s=>block?block():active&&s.residentActorId===resident,
  onRevoke:g=>revoked.push(g),
},()=>now);
assert.equal(await generation.mintApproved(),null);
approved=true;
const bundle=await generation.mintApproved();
assert.equal(Date.parse(bundle.expiresAt),now+10*60_000);
assert.equal(await generation.mintApproved(),null);
assert.equal(await generation.exchange(facility,install,bundle.bootstrap),null);
assert.equal(await generation.exchange(resident,uuid(90),bundle.bootstrap),null);
assert.equal(await generation.exchange(resident,install,"not-a-voucher"),null);
const [a,b]=await Promise.all([generation.exchange(resident,install,bundle.bootstrap),generation.exchange(resident,install,bundle.bootstrap)]);
assert.ok(a);assert.equal(b,null);assert.notEqual(a.nativeToken,bundle.bootstrap);assert.equal(a.session.expires,Date.parse(bundle.expiresAt));
assert.equal(await generation.authenticate(resident,install,bundle.bootstrap),null);
assert.equal(await generation.authenticate(resident,uuid(80),a.nativeToken),null);
assert.deepEqual(await generation.authenticate(resident,install,a.nativeToken),a.session);
assert.equal(await generation.isCurrent({...a.session,expires:a.session.expires+1000}),false);
active=false;
assert.equal(await generation.isCurrent(a.session),false);assert.deepEqual(revoked,[a.session]);
active=true;
assert.equal(await generation.exchange(resident,install,bundle.bootstrap),null);
const second=await generation.mintApproved();
let unblock;
block=()=>new Promise(r=>{unblock=r;});
const attempt=generation.exchange(resident,install,second.bootstrap);
generation.revoke();unblock(true);
assert.equal(await attempt,null,"revocation wins outright during membership verification");
block=null;
const third=await generation.mintApproved(),g=await generation.exchange(resident,install,third.bootstrap);
now+=10*60_000;
assert.equal(await generation.authenticate(resident,install,g.nativeToken),null);
assert.equal(await generation.exchange(resident,install,third.bootstrap),null);
env.OYI_NATIVE_VOIP_SANDBOX_ENABLED="false";
assert.equal(await generation.mintApproved(),null);
console.log("Native test generation: operator approval, exact actor/install, no bearer refresh, expiry, membership and async revocation passed.");
