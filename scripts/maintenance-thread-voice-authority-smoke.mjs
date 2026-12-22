import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {maintenanceVoiceLease,verifyMaintenanceThreadVoiceEvidence,verifyProductionMaintenanceVoiceEvidence}=require("../dist/services/internalCalls/maintenanceThreadVoiceAuthority.js");
const id=n=>`10000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const [estate,home,job,assignment,thread,resident,technician,other]=[1,2,3,4,5,6,7,8].map(id);
const now=Date.now(),iso=t=>new Date(t).toISOString();
const env={OYI_MAINTENANCE_VOICE_ENABLED:"true",OYI_MAINTENANCE_VOICE_PILOT:[estate,home,job,assignment,thread,resident,technician,iso(now-5000),iso(now+60000)].join(",")};
const c={actorId:resident,peerId:technician,estateId:estate,homeId:home,threadId:thread,surface:"consumer"};
const f={...c,actorId:technician,peerId:resident,surface:"facility"};
const evidence={
  thread:{id:thread,estate_id:estate,home_id:home,user_a_id:resident,user_b_id:technician,kind:"maintenance",is_archived:false},
  home:{id:home,estate_id:estate},job:{id:job,estate_id:estate,home_id:home,resident_id:resident,assigned_to:technician,status:"accepted"},
  assignment:{assignment_id:assignment,request_id:job,estate_id:estate,home_id:home,resident_id:resident,technician_id:technician,thread_id:thread,revoked_at:null,accepted_at:iso(now-1200),opened_at:iso(now-1000)},
  accounts:[resident,technician].map(id=>({id,account_status:"active"})),
  estates:[{user_id:resident,estate_id:estate,status:"active",role:"resident"},{user_id:technician,estate_id:estate,status:"active",role:"maintenance_operator"}],
  household:[{user_id:resident,home_id:home,status:"active",role:"resident"}],
  direct:[resident,technician].map(user_id=>({user_id,thread_id:thread,estate_id:estate,home_id:home,is_active:true}))
};
const grant=scope=>verifyMaintenanceThreadVoiceEvidence(scope,evidence,env,now);
assert.deepEqual(grant(c),grant(f));assert.equal(grant(c)?.maintenance.assignmentId,assignment);
for(const changed of [{actorId:other},{peerId:other},{threadId:other},{homeId:other},{estateId:other},{surface:"facility"}])assert.equal(grant({...c,...changed}),null);
const denied=[
 {thread:{...evidence.thread,kind:"direct"}},{thread:{...evidence.thread,is_archived:true}},
 {assignment:{...evidence.assignment,assignment_id:other}},{assignment:{...evidence.assignment,revoked_at:iso(now)}},
 {assignment:{...evidence.assignment,opened_at:null}},{assignment:{...evidence.assignment,request_id:other}},
 {job:{...evidence.job,assigned_to:other}},{job:{...evidence.job,assigned_to:"Legacy display name"}},
 {job:{...evidence.job,status:"closed"}},{job:{...evidence.job,resident_id:other}},
 {accounts:[...evidence.accounts.slice(0,1),{id:technician,account_status:"suspended"}]},
 {direct:[...evidence.direct,{...evidence.direct[0],user_id:other}]},
 {direct:[{...evidence.direct[0],is_active:false},evidence.direct[1]]},
 {household:[{...evidence.household[0],status:"revoked"}]},
 {household:[...evidence.household,{user_id:technician,home_id:home,status:"active",role:"resident"}]},
 {estates:[evidence.estates[0],{...evidence.estates[1],role:"security"}]},
 {estates:[evidence.estates[0],{...evidence.estates[1],permissions:{"support.read":false}}]},
];
for(const patch of denied)assert.equal(verifyMaintenanceThreadVoiceEvidence(c,{...evidence,...patch},env,now),null,JSON.stringify(patch));
assert.equal(maintenanceVoiceLease({},now),null);
assert.equal(maintenanceVoiceLease({...env,OYI_MAINTENANCE_VOICE_ENABLED:"false"},now),null);
assert.equal(maintenanceVoiceLease(env,now+60001),null);
assert.equal(maintenanceVoiceLease({...env,OYI_MAINTENANCE_VOICE_PILOT:env.OYI_MAINTENANCE_VOICE_PILOT+",x"},now),null);
console.log("Maintenance voice authority: exact live assignment, two seats, separate expiring opt-in, active accounts/roles, wrong-job and reassignment denial passed.");
const dbPath=require.resolve("../dist/supabase/supabaseClient.js");
const calls=[], alerts=[];
const noticePath=require.resolve("../dist/services/NotificationService.js");
require.cache[noticePath]={id:noticePath,filename:noticePath,loaded:true,exports:{NotificationService:{async sendToUser(who,payload){alerts.push({who,payload});return {data:{id:payload.entityId}};}}}};
let insert=true,mutateOnBindingRead=null,bindingReads=0,errorTable=null;
const rows={dm_threads:[evidence.thread],homes:[evidence.home],estate_memberships:evidence.estates,home_memberships:evidence.household,
  dm_thread_members:evidence.direct,users:evidence.accounts,maintenance_communication_bindings:[evidence.assignment],maintenance_requests:[evidence.job]};
require.cache[dbPath]={id:dbPath,filename:dbPath,loaded:true,exports:{supabaseAdmin:{
  from(table){const predicates=[]; const results=()=>rows[table].filter(r=>predicates.every(f=>f(r)));return {
    select(){return this},eq(key,value){predicates.push(row=>row[key]===value);return this},in(key,values){predicates.push(row=>values.includes(row[key]));return this},
    maybeSingle(){if(table==="maintenance_communication_bindings"){bindingReads++;if(mutateOnBindingRead)mutateOnBindingRead(bindingReads);}return Promise.resolve({data:structuredClone(results()[0]||null),error:errorTable===table?{message:"fixture outage"}:null})},then(resolve){return Promise.resolve({data:structuredClone(results()),error:errorTable===table?{message:"fixture outage"}:null}).then(resolve)}
  }},
  rpc(name,args){calls.push({name,args});return Promise.resolve({data:insert,error:null});}
}}};
Object.assign(process.env,env,{NODE_ENV:"production",OYI_VERIFIED_THREAD_VOICE_ENABLED:"true",OYI_VERIFIED_THREAD_VOICE_TOPOLOGY:"single-instance",OYI_INTERNAL_CALL_PILOT_ENABLED:"false",
  OYI_VERIFIED_THREAD_VOICE_DEVICE_CANARY:[thread,estate,home,technician,resident,iso(now+60000)].join(",")});
const {authorizeThreadVoiceFromStore,standardThreadVoiceInboxCapability}=require("../dist/services/internalCalls/threadVoiceAuthorityStore.js");
const {persistStandardVoiceHistory}=require("../dist/services/internalCalls/threadVoiceHistoryStore.js");
const verified=await authorizeThreadVoiceFromStore(c);assert.deepEqual(verified,grant(c));
const cap=await standardThreadVoiceInboxCapability({actorId:resident,estateId:estate,homeId:home,surface:"consumer",thread:evidence.thread});
assert.deepEqual(cap?.maintenance,{requestId:job,assignmentId:assignment});
assert.equal(await persistStandardVoiceHistory(verified,{threadId:thread,callId:id(66),callerId:resident,outcome:"accepted",durationSeconds:11,endedAt:iso(now)}),true);
assert.equal(calls.length,1);assert.equal(calls[0].name,"append_maintenance_voice_terminal_history");assert.equal(calls[0].args.p_assignment,assignment);
assert.equal(alerts.length,0);
const missed={threadId:thread,callId:id(67),callerId:technician,outcome:"missed",endedAt:iso(now)};
assert.equal(await persistStandardVoiceHistory(verified,missed),true);
assert.equal(alerts.length,1);assert.equal(alerts[0].who,resident);
assert.equal(alerts[0].payload.payload.maintenance_request_id,job);
assert.equal(alerts[0].payload.payload.notification_key,"thread-voice:v1:"+missed.callId);
insert=false;
assert.equal(await persistStandardVoiceHistory(verified,missed),false);
assert.equal(alerts.length,1);insert=true;
process.env.OYI_MAINTENANCE_VOICE_ENABLED="false";
assert.equal(await authorizeThreadVoiceFromStore(c),null);
assert.equal(await persistStandardVoiceHistory(verified,{threadId:thread,callId:id(67),callerId:resident,outcome:"missed",endedAt:iso(now)}),false);
assert.equal(calls.length,3);assert.equal(alerts.length,1);
process.env.OYI_MAINTENANCE_VOICE_ENABLED="true";
process.env.OYI_VERIFIED_THREAD_VOICE_DEVICE_CANARY=[other,estate,home,technician,resident,iso(now+60000)].join(",");
assert.equal(await authorizeThreadVoiceFromStore(c),null);
console.log("Store integration: double canary, scoped capability marker, history RPC dispatch, no fallback on denied lease.");

// The separate authority preview uses the existing exact production canary,
// does not require a job-specific pilot lease, and never exposes call-ready
// runtime capability by itself.
const productionEnv={NODE_ENV:"production",OYI_MAINTENANCE_PRODUCTION_VOICE_AUTHORITY_ENABLED:"true",OYI_MAINTENANCE_VOICE_ENABLED:"true",
 OYI_VERIFIED_THREAD_VOICE_ENABLED:"true",OYI_VERIFIED_THREAD_VOICE_TOPOLOGY:"single-instance",OYI_INTERNAL_CALL_PILOT_ENABLED:"false",
 OYI_VERIFIED_THREAD_VOICE_DEVICE_CANARY:[thread,estate,home,technician,resident,iso(now+60000)].join(",")};
const prodGrant=(scope=c,e=evidence,flags=productionEnv)=>verifyProductionMaintenanceVoiceEvidence(scope,e,flags,now);
assert.deepEqual(prodGrant(),grant(c));assert.deepEqual(prodGrant(f),grant(f));
assert.equal(prodGrant(c,evidence,{}),null);
for(const patch of [{OYI_MAINTENANCE_PRODUCTION_VOICE_AUTHORITY_ENABLED:"false"},{OYI_MAINTENANCE_VOICE_ENABLED:"false"},{OYI_VERIFIED_THREAD_VOICE_ENABLED:"false"},
 {OYI_VERIFIED_THREAD_VOICE_TOPOLOGY:"multi-instance"},{OYI_INTERNAL_CALL_PILOT_ENABLED:"true"},{OYI_VERIFIED_THREAD_VOICE_DEVICE_CANARY:""},
 {OYI_VERIFIED_THREAD_VOICE_DEVICE_CANARY:[other,estate,home,technician,resident,iso(now+60000)].join(",")},
 {OYI_VERIFIED_THREAD_VOICE_DEVICE_CANARY:[thread,estate,home,technician,resident,iso(now-1000)].join(",")}])assert.equal(prodGrant(c,evidence,{...productionEnv,...patch}),null,JSON.stringify(patch));
assert.equal(prodGrant(c,evidence,{...productionEnv,OYI_MAINTENANCE_PRODUCTION_VOICE_AUTHORITY_ENABLED:"false",OYI_MAINTENANCE_COMMUNICATION_READ_ENABLED:"true",OYI_MAINTENANCE_COMMUNICATION_MESSAGE_ENABLED:"true",OYI_MAINTENANCE_COMMUNICATION_PRODUCTION_TEXT_ENABLED:"true"}),null);
for(const changed of [{actorId:other},{peerId:other},{threadId:other},{homeId:other},{estateId:other},{surface:"facility"}])assert.equal(prodGrant({...c,...changed}),null);
for(const patch of denied.filter(p=>p.assignment?.assignment_id!==other))assert.equal(prodGrant(c,{...evidence,...patch}),null,JSON.stringify(patch));
for(const patch of [
 {assignment:{...evidence.assignment,assignment_id:"not-a-uuid"}},
 {assignment:{...evidence.assignment,accepted_at:iso(now-100),opened_at:iso(now-500)}},
 {estates:[...evidence.estates,{...evidence.estates[0]}]},
 {accounts:[evidence.accounts[0],evidence.accounts[0]]},
 {household:[{...evidence.household[0],permissions:{"community.write":false}}]},
 {job:{...evidence.job,status:"completed"}},
 {job:{...evidence.job,home_id:other}},
 {job:{...evidence.job,estate_id:other}},
])assert.equal(prodGrant(c,{...evidence,...patch}),null,JSON.stringify(patch));
Object.assign(process.env,productionEnv);
delete process.env.OYI_MAINTENANCE_VOICE_PILOT;
const {authorizeProductionMaintenanceVoiceEvidenceFromStore}=require("../dist/services/internalCalls/productionMaintenanceVoiceAuthorityStore.js");
assert.deepEqual(await authorizeProductionMaintenanceVoiceEvidenceFromStore(c),grant(c));
assert.deepEqual(await authorizeProductionMaintenanceVoiceEvidenceFromStore(f),grant(f));
assert.equal(await authorizeThreadVoiceFromStore(c),null,"existing runtime must remain pilot-only");
assert.equal(await standardThreadVoiceInboxCapability({actorId:resident,estateId:estate,homeId:home,surface:"consumer",thread:evidence.thread}),null);
assert.equal(await persistStandardVoiceHistory(verified,{threadId:thread,callId:id(68),callerId:resident,outcome:"accepted",durationSeconds:3,endedAt:iso(now)}),false);
for(const patch of [{estateId:other},{homeId:other},{actorId:other},{peerId:other},{threadId:other}])assert.equal(await authorizeProductionMaintenanceVoiceEvidenceFromStore({...c,...patch}),null);
for(const [table,answer] of [["users",[evidence.accounts[0],{...evidence.accounts[1],account_status:"inactive"}]],
 ["estate_memberships",[evidence.estates[0],{...evidence.estates[1],status:"inactive"}]],
 ["home_memberships",[{...evidence.household[0],status:"inactive"}]],
 ["maintenance_requests",[{...evidence.job,status:"completed"}]],
 ["maintenance_requests",[{...evidence.job,assigned_to:other}]],
 ["maintenance_communication_bindings",[{...evidence.assignment,revoked_at:iso(now)}]]]){
 const prior=rows[table];rows[table]=answer;assert.equal(await authorizeProductionMaintenanceVoiceEvidenceFromStore(c),null,table);rows[table]=prior;
}
for(const table of Object.keys(rows)){errorTable=table;assert.equal(await authorizeProductionMaintenanceVoiceEvidenceFromStore(c),null,table);}
errorTable=null;
bindingReads=0;
mutateOnBindingRead=n=>{if(n===2)rows.maintenance_communication_bindings=[{...evidence.assignment,revoked_at:iso(now)}];};
assert.equal(await authorizeProductionMaintenanceVoiceEvidenceFromStore(c),null,"revocation interleaving");
mutateOnBindingRead=null;rows.maintenance_communication_bindings=[evidence.assignment];
bindingReads=0;mutateOnBindingRead=n=>{if(n===2)rows.users=[evidence.accounts[0],{...evidence.accounts[1],account_status:"inactive"}];};
assert.equal(await authorizeProductionMaintenanceVoiceEvidenceFromStore(c),null,"account revoked during lookup");
mutateOnBindingRead=null;rows.users=evidence.accounts;
bindingReads=0;mutateOnBindingRead=n=>{if(n===2)rows.home_memberships=[{...evidence.household[0],status:"revoked"}];};
assert.equal(await authorizeProductionMaintenanceVoiceEvidenceFromStore(c),null,"membership revoked during lookup");
mutateOnBindingRead=null;rows.home_memberships=evidence.household;
assert.deepEqual(await authorizeProductionMaintenanceVoiceEvidenceFromStore(c),grant(c));
console.log("Production authority preview: default-off, independent proof, exact canary, revoked/closed/reassigned and cross-tenant denial, no runtime or ready marker.");

// Real delivery authority store: maintenance exact grant, current accounts
// and no fallback from an ordinary direct thread to maintenance.
const {authorizeProductionVoiceDeliveryFromStore}=require("../dist/services/internalCalls/productionVoiceDeliveryAuthorityStore.js");
const deliveryCall={scope:c,callId:id(80),deadline:now+15000,maintenance:{requestId:job,assignmentId:assignment}};
assert.deepEqual(await authorizeProductionVoiceDeliveryFromStore(deliveryCall),grant(c));
assert.equal(await authorizeProductionVoiceDeliveryFromStore({...deliveryCall,maintenance:{requestId:job,assignmentId:other}}),null);
assert.equal(await authorizeProductionVoiceDeliveryFromStore({...deliveryCall,scope:{...c,homeId:other}}),null);
rows.users=[evidence.accounts[0],{...evidence.accounts[1],account_status:"inactive"}];
assert.equal(await authorizeProductionVoiceDeliveryFromStore(deliveryCall),null);rows.users=evidence.accounts;
assert.equal(await authorizeProductionVoiceDeliveryFromStore({...deliveryCall,maintenance:undefined}),null);
rows.dm_threads=[{...evidence.thread,kind:"direct"}];
rows.estate_memberships=[evidence.estates[0],{...evidence.estates[1],role:"facility_manager"}];
assert.ok(await authorizeProductionVoiceDeliveryFromStore({...deliveryCall,maintenance:undefined}));
assert.equal(await authorizeProductionVoiceDeliveryFromStore(deliveryCall),null);
rows.users=[{...evidence.accounts[0],account_status:"inactive"},evidence.accounts[1]];
assert.equal(await authorizeProductionVoiceDeliveryFromStore({...deliveryCall,maintenance:undefined}),null);
console.log("Delivery authority store: direct/maintenance exact grants and both current accounts passed.");
