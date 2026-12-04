import assert from "node:assert/strict";
delete process.env.OYI_WORKFLOW_MEMORY_REPOSITORY;
delete process.env.OYI_ACTION_MEMORY_REPOSITORY;
const {parseSemanticFrame}=await import("../dist/oyi-core/interpretation/SemanticFrameParser.js");
const {buildMaintenanceAppointmentCapability,chooseAppointmentRequest,MaintenanceAppointmentAdapter}=await import("../dist/oyi-core/capabilities/MaintenanceAppointmentCapability.js");
const {supabaseAdmin}=await import("../dist/supabase/supabaseClient.js");
const {actionService,workflowService}=await import("../dist/oyi-core/workflows/defaultWorkflowActionServices.js");
const prompt="Oyi, confirm the proposed appointment for my toilet water maintenance request on 5 December.";
assert.equal(parseSemanticFrame(prompt).operation,"maintenance.appointment.confirm");
assert.equal(parseSemanticFrame("Reschedule my maintenance appointment for the toilet").operation,"maintenance.appointment.reschedule");
assert.equal(parseSemanticFrame("When is my maintenance appointment?").mutationIntent,false);
assert.equal(buildMaintenanceAppointmentCapability().supports(parseSemanticFrame(prompt)),true);
const now=new Date().toISOString(),start=new Date(Date.now()+86400000).toISOString(),end=new Date(Date.now()+90000000).toISOString();
const row={id:"water",title:"my toliet water stopped flowing",estate_id:"estate",home_id:"home",resident_id:"resident",status:"accepted",appointment_status:"proposed",scheduled_at:start,scheduled_end_at:end,updated_at:now,assigned_to:"cccccccc-cccc-4ccc-8ccc-cccccccccccc"};
const rows=[row,{id:"light",title:"Please I don't have light"}];
assert.equal(chooseAppointmentRequest(rows,prompt).id,"water");
assert.equal(chooseAppointmentRequest(rows,"Confirm my water maintenance appointment").id,"water");
assert.equal(chooseAppointmentRequest([...rows,{id:"other",title:"Toilet water leaking"}],prompt),null);
assert.equal(chooseAppointmentRequest(rows,"Confirm my refrigerator maintenance appointment"),null);
assert.equal(chooseAppointmentRequest(rows,"Confirm my maintenance appointment"),null);
assert.equal(chooseAppointmentRequest(rows,prompt,"foreign"),null);
let writes=0;
const db={maintenance_requests:[row],home_memberships:[{id:"membership",home_id:"home",user_id:"resident",status:"active"}],estate_memberships:[{estate_id:"estate",user_id:"cccccccc-cccc-4ccc-8ccc-cccccccccccc",role:"maintenance_operator",status:"active"}],users:[{id:"cccccccc-cccc-4ccc-8ccc-cccccccccccc",account_status:"active"}]};
class Query{
 constructor(table){this.table=table;this.filters=[];this.patch=null;this.payload=null;}
 select(){return this;} eq(k,v){this.filters.push([k,v]);return this;} order(){return this;} limit(){return this;} in(k,v){this.filters.push([k,v]);return this;} is(k,v){return this.eq(k,v);}
 upsert(p){this.payload=structuredClone(p);return this;}
 update(p){this.patch=p;return this;} insert(){return Promise.resolve({data:null,error:null});}
 async run(){if(this.payload){const list=db[this.table]||=([]);const key=this.payload.action_id?"action_id":"workflow_id";const index=list.findIndex(r=>r[key]===this.payload[key]);if(index>=0)list[index]=this.payload;else list.push(this.payload);return {data:[structuredClone(this.payload)],error:null};}const data=(db[this.table]||[]).filter(r=>this.filters.every(([k,v])=>Array.isArray(v)?v.includes(r[k]):r[k]===v));if(this.patch){if(this.table==="maintenance_requests")writes+=data.length;for(const r of data)Object.assign(r,this.patch);}return {data:structuredClone(data),error:null};}
 then(a,b){return this.run().then(a,b);} async maybeSingle(){const r=await this.run();return {data:r.data[0]||null,error:null};}
}
supabaseAdmin.from=t=>new Query(t);
const actor={id:"resident",role:"resident",permissions:["support.read"]};
const oisContext={actor_id:"resident",estate_id:"estate",home_id:"home",surface:"consumer"};
const context={actor,oisContext,input:{surface:"consumer",message:prompt},resolvedTurn:{thread_id:"thread",request_id:"request",actor,context:oisContext,domain:"maintenance",operation:"maintenance.appointment.confirm",semantic_frame:parseSemanticFrame(prompt),authority:{allowed:true},target:null}};
const capability=buildMaintenanceAppointmentCapability();
const draft=await capability.createDraft(context);
assert.equal(draft.status,"awaiting_confirmation");
assert.equal(writes,0);
const action=await actionService.get(draft.metadata.action_id);
assert.equal(action.requested_state.expected_updated_at,now);
assert.equal(action.target.canonical_id,"water");
assert.equal(action.target.estate_id,"estate");
assert.equal(action.target.home_id,"home");
const foreign=new MaintenanceAppointmentAdapter({...context,oisContext:{...oisContext,home_id:"foreign"}});
assert.equal((await foreign.execute(action)).status,"provider_rejected");
assert.equal(writes,0);
const adapter=new MaintenanceAppointmentAdapter(context);
row.updated_at=new Date(Date.now()+1000).toISOString();
assert.equal((await adapter.execute(action)).status,"provider_rejected");
assert.equal(writes,0);
row.updated_at=now;
const approved=await actionService.approve(action,actor.id);
const completed=await actionService.executeWithAdapter(approved,adapter);
assert.equal(completed.status,"confirmed",JSON.stringify(completed.safe_error||completed.result));
assert.equal(row.appointment_status,"confirmed");
assert.equal((await actionService.get(action.action_id)).target.home_id,"home");
assert.equal(writes,1);
const workflow=await workflowService.get(draft.metadata.workflow_id);
assert.equal((await workflowService.advanceToTerminal(workflow,completed)).status,"completed");
console.log("Maintenance conversational execution regression passed");
process.exit(0);
