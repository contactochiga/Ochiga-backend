import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const supabasePath=require.resolve("../dist/supabase/supabaseClient.js");
const id=n=>`730eb8b1-b883-406d-b7a8-${String(n).padStart(12,"0")}`;
const [job,estate,home,resident,technician,threadId,outsider]=[1,2,3,4,5,6,7].map(id);
const thread={id:threadId,estate_id:estate,home_id:home,user_a_id:resident,user_b_id:technician,kind:"maintenance",title:"Electrical\u202e fault"};
const records={
  maintenance_communication_bindings:[{request_id:job,resident_id:resident,technician_id:technician,estate_id:estate,home_id:home,thread_id:threadId}],
  homes:[{id:home,estate_id:estate}],
  dm_thread_members:[{thread_id:threadId,estate_id:estate,home_id:home,user_id:resident,is_active:true},{thread_id:threadId,estate_id:estate,home_id:home,user_id:technician,is_active:true}],
  home_memberships:[{home_id:home,user_id:resident,status:"active"}],
  estate_memberships:[{estate_id:estate,user_id:technician,status:"active",role:"maintenance_operator"}]
};
let calls=0;
require.cache[supabasePath]={id:supabasePath,filename:supabasePath,loaded:true,exports:{supabaseAdmin:{from(table){
  calls++;
  const rows=records[table];
  if(!rows)throw Error("unexpected table "+table);
  const filters=[];
  const result=()=>({data:rows.filter(row=>filters.every(([k,v])=>row[k]===v)),error:null});
  return {select(){return this;},eq(k,v){filters.push([k,v]);return this;},maybeSingle(){const r=result();return {...r,data:r.data[0]??null};},then(resolve){return Promise.resolve(result()).then(resolve);}};
}}}};
const {readMaintenanceInboxContext}=require("../dist/services/maintenanceCommunicationInbox.js");
const base={thread,actorId:resident,estateId:estate,activeHomeId:home,surface:"consumer"};
delete process.env.OYI_MAINTENANCE_COMMUNICATION_READ_ENABLED;
assert.equal(await readMaintenanceInboxContext(base),null);
assert.equal(calls,0);
process.env.OYI_MAINTENANCE_COMMUNICATION_READ_ENABLED="true";
const pilotFor=(seat,from=Date.now()-60000,to=Date.now()+60000)=>[estate,home,job,resident,seat,new Date(from).toISOString(),new Date(to).toISOString()].join(",");
process.env.OYI_MAINTENANCE_COMMUNICATION_PILOT=pilotFor(technician);
const expected={kind:"maintenance",request_id:job,title:"Electrical fault",contact_state:"history_only"};
assert.deepEqual(await readMaintenanceInboxContext(base),expected);
const facility={...base,actorId:technician,activeHomeId:null,surface:"facility"};
assert.deepEqual(await readMaintenanceInboxContext(facility),expected);
for(const change of [{actorId:outsider},{activeHomeId:outsider},{estateId:outsider},{surface:"facility"},{thread:{...thread,kind:"direct"}},{thread:{...thread,user_b_id:outsider}}])
  assert.equal(await readMaintenanceInboxContext({...base,...change}),null);
records.home_memberships[0].status="inactive";
assert.equal(await readMaintenanceInboxContext(base),null);
records.estate_memberships[0].status="inactive";
assert.equal(await readMaintenanceInboxContext(facility),null);
console.log("Job inbox: default off, exact verified participants, safe label, history only, no writes.");
