import assert from "node:assert/strict";
import {queuePrivateConsumerMissedVoiceAlert as queue} from "../dist/services/internalCalls/standardVoiceMissedAlert.js";
const id=n=>`1463e353-67f6-4156-a648-${String(n).padStart(12,"0")}`;
const [threadId,estateId,homeId,facilityActorId,residentActorId,installationId,callId]=[1,2,3,4,5,6,7].map(id);
const grant={threadId,pair:{estateId,homeId,facilityActorId,residentActorId}};
const entry={threadId,callId,callerId:facilityActorId,outcome:"missed",endedAt:new Date().toISOString()};
const env={NODE_ENV:"production",OYI_PRIVATE_MISSED_VOICE_ALERT_ENABLED:"true",OYI_VERIFIED_THREAD_VOICE_ENABLED:"true",
  OYI_VERIFIED_THREAD_VOICE_TOPOLOGY:"single-instance",OYI_VOIP_SANDBOX_INSTALLATION_ID:installationId,
  OYI_VERIFIED_THREAD_VOICE_DEVICE_CANARY:[threadId,estateId,homeId,facilityActorId,residentActorId,new Date(Date.now()+60_000).toISOString()].join(",")};
const binding={kind:"ordinary_apns_alert",topic:"com.ochiga.oyios",environment:"sandbox",installationId,actorId:residentActorId,activeUntil:Date.now()+30_000};
const rows=new Map();
const ports={policy:async()=>"push",currentAndDurablyMissed:async()=>true,pinnedOrdinaryAlertInstallation:async()=>binding,
  enqueueOnce:async(intent,payload)=>{if(rows.has(intent.key))return false;rows.set(intent.key,{intent,payload});return true;}};
const run=(patch={},deps={},e=entry,g=grant)=>queue(g,e,{...env,...patch},{...ports,...deps});
assert.equal(await run({OYI_PRIVATE_MISSED_VOICE_ALERT_ENABLED:undefined}),false);
assert.equal(await run({}, {policy:async()=>"suppress"}),false);
assert.equal(await run({}, {currentAndDurablyMissed:async()=>false}),false);
for(const bad of [null,{...binding,installationId:id(50)},{...binding,actorId:facilityActorId},{...binding,environment:"production"},
  {...binding,topic:"com.ochiga.oyios.voip"},{...binding,kind:"voip"},{...binding,activeUntil:Date.now()-1}]){
  assert.equal(await run({}, {pinnedOrdinaryAlertInstallation:async()=>bad}),false);
}
assert.equal(await run({}, {}, {...entry,callerId:residentActorId}),false,"do not route reverse misses to the resident");
assert.equal(await run({}, {}, {...entry,outcome:"interrupted"}),false);
assert.equal(await run({}, {}, {...entry,endedAt:new Date(Date.now()-61_000).toISOString()}),false);
assert.equal(await run({}, {}, entry,{...grant,threadId:id(50)}),false);
assert.equal(rows.size,0);
assert.deepEqual((await Promise.all([run(),run()])).sort(),[false,true]);
const {intent,payload}=Array.from(rows.values())[0];
assert.equal(intent.actorId,residentActorId);
assert.equal(intent.threadId,threadId);
assert.deepEqual(payload,{aps:{alert:{title:"Missed voice call",body:"Open Oyi to see the call."}},v:1,kind:"missed_voice_call",ref:callId});
console.log("Dormant sandbox missed-alert contract: exact install, opt-in policy, exact durable row, scoped opaque envelope and idempotency passed.");
