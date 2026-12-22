import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const supabasePath=require.resolve("../dist/supabase/supabaseClient.js");
const id=n=>`730eb8b1-b883-406d-b7a8-${String(n).padStart(12,"0")}`;
const [job,estate,home,resident,technician,thread,outsider,assignment]=[1,2,3,4,5,6,7,8].map(id);
const current={id:job,estate_id:estate,home_id:home,resident_id:resident,assigned_to:technician,status:"accepted"};
const accepted={assignment_id:assignment,request_id:job,estate_id:estate,home_id:home,resident_id:resident,technician_id:technician,thread_id:null,revoked_at:null};
const records={maintenance_requests:[current],maintenance_communication_bindings:[]};
const calls=[];
require.cache[supabasePath]={id:supabasePath,filename:supabasePath,loaded:true,exports:{supabaseAdmin:{
  from(table){const filters=[];const result=()=>({data:records[table].filter(r=>filters.every(f=>f(r))),error:null});return {
    select(){return this;},eq(k,v){filters.push(x=>x[k]===v);return this;},is(k,v){filters.push(x=>x[k]===v);return this;},in(k,v){filters.push(x=>v.includes(x[k]));return this;},
    maybeSingle(){const r=result();return {...r,data:r.data[0]??null};},then(resolve){return Promise.resolve(result()).then(resolve);}};},
  async rpc(name,args){calls.push({name,args});if(name.startsWith("accept")){records.maintenance_communication_bindings=[accepted];return {data:assignment,error:null};}
    return {data:thread,error:null};}
}}};
const storePath=require.resolve("../dist/services/internalCalls/threadVoiceAuthorityStore.js");
let grant=null;const grantScopes=[];
require.cache[storePath]={id:storePath,filename:storePath,loaded:true,exports:{async authorizeThreadVoiceFromStore(scope){grantScopes.push(scope);return grant;}}};
const {maintenanceCommunicationAction,projectMaintenanceCommunication}=require("../dist/services/maintenanceCommunicationActions.js");
const req=(surface,actor,est=estate,h=surface==="consumer"?home:null)=>({user:{id:actor},params:{id:job},oisContext:{surface,estate_id:est,home_id:h},body:{actor_id:outsider,peer_id:outsider}});
const run=async(handler,input)=>{const res={code:200,result:null,status(n){this.code=n;return this;},json(v){this.result=v;return this;}};await handler(input,res);return [res.code,res.result];};
const open=maintenanceCommunicationAction("thread","consumer"),accept=maintenanceCommunicationAction("accept","facility");
assert.equal((await run(open,req("consumer",resident)))[0],404);
process.env.OYI_MAINTENANCE_COMMUNICATION_READ_ENABLED="true";
const pilotFor=(seat,from=Date.now()-60000,to=Date.now()+60000)=>[estate,home,job,resident,seat,new Date(from).toISOString(),new Date(to).toISOString()].join(",");
process.env.OYI_MAINTENANCE_COMMUNICATION_PILOT=pilotFor(technician);
process.env.OYI_MAINTENANCE_COMMUNICATION_MESSAGE_ENABLED="true";
assert.equal((await run(open,req("consumer",resident)))[0],409);
assert.equal((await run(open,req("consumer",outsider)))[0],404);
assert.equal((await run(open,req("consumer",resident,estate,outsider)))[0],404);
assert.equal((await run(accept,req("facility",outsider)))[0],404);
assert.equal((await run(accept,req("consumer",technician)))[0],404);
assert.equal(calls.length,0);
assert.deepEqual((await projectMaintenanceCommunication([current],technician,estate,"facility")).get(job),{can_accept:true,can_message:false,can_call:false});
assert.equal((await run(accept,req("facility",technician)))[0],200);
assert.equal(calls[0].args.p_technician,technician);
assert.deepEqual((await run(open,req("consumer",resident)))[1],{thread_id:thread,estate_id:estate,home_id:home,request_id:job});
assert.equal(calls[1].args.p_actor,resident);
assert.deepEqual((await projectMaintenanceCommunication([current],resident,estate,"consumer")).get(job),{can_accept:false,can_message:true,can_call:false});
// A verified assignment thread is callable only with double authorization.
accepted.thread_id=thread;
const voiceLease=[estate,home,job,assignment,thread,resident,technician,new Date(Date.now()-1000).toISOString(),new Date(Date.now()+60000).toISOString()].join(",");
process.env.OYI_MAINTENANCE_VOICE_ENABLED="true";
process.env.OYI_MAINTENANCE_VOICE_PILOT=voiceLease;
assert.equal((await projectMaintenanceCommunication([current],resident,estate,"consumer")).get(job).can_call,false);
assert.deepEqual(grantScopes.at(-1),{actorId:resident,peerId:technician,threadId:thread,estateId:estate,homeId:home,surface:"consumer"});
grant={maintenance:{requestId:job,assignmentId:outsider}};
assert.equal((await projectMaintenanceCommunication([current],resident,estate,"consumer")).get(job).can_call,false);
grant={maintenance:{requestId:job,assignmentId:assignment}};
assert.equal((await projectMaintenanceCommunication([current],resident,estate,"consumer")).get(job).can_call,true);
assert.equal((await projectMaintenanceCommunication([current],technician,estate,"facility")).get(job).can_call,true);
process.env.OYI_MAINTENANCE_VOICE_ENABLED="false";
assert.equal((await projectMaintenanceCommunication([current],resident,estate,"consumer")).get(job).can_call,false);
delete process.env.OYI_MAINTENANCE_VOICE_PILOT;
delete process.env.OYI_MAINTENANCE_VOICE_ENABLED;
// No activation with missing, malformed, expired or oversized authorization.
for(const gate of ["",pilotFor(technician,Date.now()-120000,Date.now()-60000),
  pilotFor(technician,Date.now()-1000,Date.now()+3*3600000),pilotFor(technician)+","+outsider]){
  process.env.OYI_MAINTENANCE_COMMUNICATION_PILOT=gate;
  assert.equal((await run(open,req("consumer",resident)))[0],404);
  assert.equal((await projectMaintenanceCommunication([current],resident,estate,"consumer")).size,0);
}
process.env.OYI_MAINTENANCE_COMMUNICATION_PILOT=pilotFor(technician);
for(const override of [{id:outsider},{home_id:outsider},{estate_id:outsider},{resident_id:outsider},{assigned_to:outsider}]){
  const wrong={...current,...override};
  assert.equal((await projectMaintenanceCommunication([wrong],resident,estate,"consumer")).size,0);
}
assert.equal((await run(open,{...req("consumer",resident),params:{id:outsider}}))[0],404);
current.assigned_to=outsider;
assert.equal((await run(open,req("consumer",resident)))[0],404);
current.status="closed";
assert.equal((await run(open,req("consumer",resident)))[0],404);
assert.equal(calls.length,2);
console.log("Job contact actions: dormant by default, exact context, explicit assignee acceptance and scoped inbox receipt passed.");
