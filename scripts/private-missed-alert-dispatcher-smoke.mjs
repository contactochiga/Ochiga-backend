import assert from "node:assert/strict";
import {createPrivateMissedAlertDispatcher as build} from "../dist/services/internalCalls/privateMissedAlertDispatcher.js";
const id=n=>`1463e353-67f6-4156-a648-${String(n).padStart(12,"0")}`;
const [threadId,estateId,homeId,facilityId,recipientId,installationId,callId,generationId]=[1,2,3,4,5,6,7,8].map(id);
const now=Date.now();
const row={threadId,estateId,homeId,recipientId,installationId,callId,generationId,expiresAt:now+30_000};
const env={NODE_ENV:"production",OYI_PRIVATE_MISSED_VOICE_ALERT_ENABLED:"true",OYI_VERIFIED_THREAD_VOICE_ENABLED:"true",
  OYI_VERIFIED_THREAD_VOICE_TOPOLOGY:"single-instance",OYI_VOIP_SANDBOX_INSTALLATION_ID:installationId,
  OYI_VERIFIED_THREAD_VOICE_DEVICE_CANARY:[threadId,estateId,homeId,facilityId,recipientId,new Date(now+60_000).toISOString()].join(",")};
const binding={actorId:recipientId,installationId,generationId,topic:"com.ochiga.oyios",kind:"ordinary_apns_alert",environment:"sandbox",activeUntil:now+20_000};
const scenario=(options={},overrides={})=>{
 let claimed=false;
 const ops=[];
 const dispatch=build({...env,...overrides},{
  async currentAndDurablyMissed(r,caller){ops.push("authority");assert.deepEqual(r,row);assert.equal(caller,facilityId);return options.scopeAfterClaim!==false||!claimed;},
  async policy(){ops.push("preferences");if(options.policyError&&claimed)throw new Error("fixture unavailable");return options.allowPreferencesAfterClaim!==false||!claimed?"push":"suppress";},
  async binding(){ops.push("binding");return options.rotate&&claimed?{...binding,generationId:id(9)}:binding;},
  async claimOnce(){ops.push("claim");if(claimed)return false;claimed=true;if(options.uncertainClaim)throw new Error("fixture disconnect");return true;},
  async sendExactlyBoundAlert(b,p){ops.push("send");assert.deepEqual(b,binding);assert.deepEqual(p,{aps:{alert:{title:"Missed voice call",body:"Open Oyi to see the call."}},v:1,kind:"missed_voice_call",ref:callId});if(options.fail)throw new Error("fixture timeout");return "accepted";},
  async finish(_r,_c,outcome){ops.push("finish:"+outcome);if(options.failFinish)throw new Error("fixture disconnect");return true;},
 },()=>now);
 return {dispatch,ops};
};
let s=scenario({}, {OYI_PRIVATE_MISSED_VOICE_ALERT_ENABLED:"false"});
assert.equal(await s.dispatch(row),"not_claimed");assert.deepEqual(s.ops,[]);
s=scenario();
for(const wrong of [{recipientId:id(9)},{homeId:id(9)},{installationId:id(9)},{expiresAt:now-1}]){
 assert.equal(await s.dispatch({...row,...wrong}),"not_claimed");
}
assert.deepEqual(s.ops,[]);
assert.deepEqual((await Promise.all([s.dispatch(row),s.dispatch(row)])).sort(),["accepted","not_claimed"]);
assert.equal(s.ops.filter(op=>op==="send").length,1);
for (const options of [{rotate:true},{policyError:true},{scopeAfterClaim:false},{allowPreferencesAfterClaim:false}]){
 s=scenario(options);assert.equal(await s.dispatch(row),"suppressed");assert.ok(!s.ops.includes("send"));assert.equal(s.ops.at(-1),"finish:suppressed");
}
s=scenario({uncertainClaim:true});assert.equal(await s.dispatch(row),"not_claimed");assert.ok(!s.ops.includes("send"));
s=scenario({fail:true,failFinish:true});assert.equal(await s.dispatch(row),"unknown");assert.equal(await s.dispatch(row),"not_claimed");assert.equal(s.ops.filter(op=>op==="send").length,1);
console.log("PASS dormant missed-alert dispatcher: double-checks authority, installation and preferences; exact payload; one attempt even on failures");
