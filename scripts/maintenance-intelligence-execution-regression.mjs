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
const db={homes:[{id:"home",estate_id:"estate"}],rooms:[{id:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",name:"Kitchen",estate_id:"estate",home_id:"home"}],maintenance_requests:[row],home_memberships:[{id:"membership",home_id:"home",user_id:"resident",status:"active"}],estate_memberships:[{estate_id:"estate",user_id:"cccccccc-cccc-4ccc-8ccc-cccccccccccc",role:"maintenance_operator",status:"active"}],users:[{id:"cccccccc-cccc-4ccc-8ccc-cccccccccccc",account_status:"active"}]};
class Query{
 constructor(table){this.table=table;this.filters=[];this.patch=null;this.payload=null;}
 select(){return this;} eq(k,v){this.filters.push([k,v]);return this;} order(){return this;} limit(){return this;} in(k,v){this.filters.push([k,v]);return this;} is(k,v){return this.eq(k,v);}
 upsert(p){this.payload=structuredClone(p);return this;}
 update(p){this.patch=p;return this;} insert(p){if(this.table==="maintenance_requests"){this.newRow=structuredClone(p);return this;}return Promise.resolve({data:null,error:null});}
 async single(){if(this.newRow){if(db.maintenance_requests.some(r=>r.id===this.newRow.id))return {data:null,error:{message:"duplicate key"}};db.maintenance_requests.push(this.newRow);writes++;return {data:structuredClone(this.newRow),error:null};}return this.maybeSingle();}
 async run(){if(this.payload){const list=db[this.table]||=([]);const key=this.table==="maintenance_request_timeline"?"id":this.payload.action_id?"action_id":"workflow_id";const index=list.findIndex(r=>r[key]===this.payload[key]);if(index>=0)list[index]=this.payload;else list.push(this.payload);return {data:[structuredClone(this.payload)],error:null};}const data=(db[this.table]||[]).filter(r=>this.filters.every(([k,v])=>Array.isArray(v)?v.includes(r[k]):r[k]===v));if(this.patch){if(this.table==="maintenance_requests")writes+=data.length;for(const r of data)Object.assign(r,this.patch);}return {data:structuredClone(data),error:null};}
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

for(const [instruction,operation,expected] of [
 ["Verify completed maintenance request for toilet water","maintenance.review.verify","verified"],
 ["Reopen maintenance request for toilet water because water still does not flow","maintenance.review.reopen","open"],
]){
 const frame=parseSemanticFrame(instruction);
 assert.equal(frame.operation,operation);
 assert.equal(frame.mutationIntent,true);
 assert.equal(capability.supports(frame),true);
 Object.assign(row,{status:"completed",verified_by_resident:false,updated_at:new Date(Date.now()-5000).toISOString(),appointment_status:"cancelled",scheduled_at:null,scheduled_end_at:null});
 const reviewContext={...context,input:{...context.input,message:instruction},resolvedTurn:{...context.resolvedTurn,request_id:operation,thread_id:operation,operation,semantic_frame:frame}};
 const before=writes;
 const reviewDraft=await capability.createDraft(reviewContext);
 assert.equal(reviewDraft.status,"awaiting_confirmation",JSON.stringify(reviewDraft));
 assert.equal(writes,before);
 const reviewAction=await actionService.get(reviewDraft.metadata.action_id);
 assert.equal(reviewAction.target.canonical_id,row.id);
 const reviewAdapter=new MaintenanceAppointmentAdapter(reviewContext);
 assert.equal((await foreign.execute(reviewAction)).status,"provider_rejected");
 const snapshot=row.updated_at;
 row.updated_at=new Date().toISOString();
 assert.equal((await reviewAdapter.execute(reviewAction)).status,"provider_rejected");
 assert.equal(writes,before);
 row.updated_at=snapshot;
 const reviewed=await actionService.executeWithAdapter(await actionService.approve(reviewAction,actor.id),reviewAdapter);
 assert.equal(reviewed.status,"confirmed",JSON.stringify(reviewed.safe_error||reviewed.result));
 assert.equal(row.status,expected);
 assert.equal(row.verified_by_resident,expected==="verified");
 assert.equal(writes,before+1);
 assert.equal(db.maintenance_requests.length,1);
 assert.equal((await workflowService.advanceToTerminal(await workflowService.get(reviewDraft.metadata.workflow_id),reviewed)).status,"completed");
}
assert.equal(parseSemanticFrame("Is my maintenance request resolved?").mutationIntent,false);
const createPrompt="Report a maintenance issue. The kitchen sink is leaking underneath and requires a plumber.";
const createFrame=parseSemanticFrame(createPrompt);
assert.equal(createFrame.operation,"maintenance.request.create");
assert.equal(createFrame.mutationIntent,true);
assert.equal(capability.supports(createFrame),true);
const createContext={...context,input:{...context.input,message:createPrompt},resolvedTurn:{...context.resolvedTurn,request_id:"creation",thread_id:"creation",operation:createFrame.operation,semantic_frame:createFrame}};
const beforeCreate=writes;
const creation=await capability.createDraft(createContext);
assert.equal(creation.status,"awaiting_confirmation",JSON.stringify(creation));
assert.equal(writes,beforeCreate);
const createAction=await actionService.get(creation.metadata.action_id);
assert.equal(createAction.requested_state.category,"water");
assert.equal(createAction.requested_state.room_id,"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
const createAdapter=new MaintenanceAppointmentAdapter(createContext);
assert.equal((await createAdapter.execute(createAction)).status,"provider_rejected");
assert.equal((await foreign.execute(createAction)).status,"provider_rejected");
assert.equal(writes,beforeCreate);
const approvedCreate=await actionService.approve(createAction,actor.id);
const created=await actionService.executeWithAdapter(approvedCreate,createAdapter);
assert.equal(created.status,"confirmed",JSON.stringify(created.safe_error||created.result));
assert.equal(writes,beforeCreate+1);
assert.equal(db.maintenance_requests.length,2);
assert.equal(db.maintenance_requests[1].id,createAction.target.canonical_id);
assert.equal(db.maintenance_requests[1].status,"open");
assert.equal(db.maintenance_requests[1].resident_id,"resident");
assert.equal((await createAdapter.execute(approvedCreate)).status,"provider_accepted");
assert.equal(writes,beforeCreate+1);
assert.equal(db.maintenance_request_timeline.filter(t=>t.maintenance_request_id===createAction.target.canonical_id&&t.action==="maintenance_created").length,1);
assert.equal((await workflowService.advanceToTerminal(await workflowService.get(creation.metadata.workflow_id),created)).status,"completed");
assert.notEqual(parseSemanticFrame("Show my maintenance requests").operation,"maintenance.request.create");
const {maintenanceDraftDetails,maintenanceCreationMatches}=await import("../dist/oyi-core/domains/maintenance/maintenanceDraftDetails.js");
assert.deepEqual(maintenanceDraftDetails("Kitchen sink leaking. High priority"),{category:"water",priority:"high",priorityConflict:false});
assert.equal(maintenanceDraftDetails("Socket broken, priority: low").category,"electricity");
assert.equal(maintenanceDraftDetails("Socket broken, priority: low").priority,"low");
assert.equal(maintenanceDraftDetails("Air conditioner broken").category,"hvac");
assert.equal(maintenanceDraftDetails("Generator broken").category,"generator");
assert.equal(maintenanceDraftDetails("Water leaking near electrical socket").category,"general");
assert.equal(maintenanceDraftDetails("Low priority, high priority").priorityConflict,true);
const stored=db.maintenance_requests.find(r=>r.id===createAction.target.canonical_id);
assert.equal(maintenanceCreationMatches(stored,createAction.requested_state),true);
for(const [field,bad] of [["description","different"],["category","general"],["priority","high"],["room_id",null]]){
 const prior=stored[field];stored[field]=bad;
 assert.equal((await createAdapter.verify(createAction,{status:"provider_accepted",result:{}})).status,"unobservable",field);
 stored[field]=prior;
}
assert.equal((await createAdapter.verify(createAction,{status:"provider_accepted",result:{}})).status,"confirmed");
const duplicateRoom={...db.rooms[0],id:"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"};db.rooms.push(duplicateRoom);
const ambiguous=await capability.createDraft({...createContext,resolvedTurn:{...createContext.resolvedTurn,request_id:"ambiguous-room",thread_id:"ambiguous-room"}});
assert.equal(ambiguous.status,"answered");
assert.match(ambiguous.answer,/More than one room/);
assert.equal(writes,beforeCreate+1);
db.rooms.pop();
const naturalPrompt="Oyi, report that my kitchen sink is leaking.";
const naturalFrame=parseSemanticFrame(naturalPrompt);
assert.equal(naturalFrame.operation,"maintenance.request.create");
assert.equal(naturalFrame.domain,"maintenance");
assert.equal(naturalFrame.mutationIntent,true);
const naturalDraft=await capability.createDraft({...createContext,input:{...createContext.input,message:naturalPrompt},resolvedTurn:{...createContext.resolvedTurn,request_id:"natural-create",thread_id:"natural-create",operation:naturalFrame.operation,semantic_frame:naturalFrame}});
assert.equal(naturalDraft.status,"awaiting_confirmation",JSON.stringify(naturalDraft));
const naturalAction=await actionService.get(naturalDraft.metadata.action_id);
assert.equal(naturalAction.requested_state.description,"my kitchen sink is leaking.");
assert.equal(naturalAction.requested_state.category,"water");
assert.equal(writes,beforeCreate+1);
for(const prompt of ["My kitchen sink is leaking","Is my kitchen sink leaking?","Report that my kitchen sink is leaking and then buy electricity","Report a security incident at the door","Turn off the kitchen light"]){
 assert.notEqual(parseSemanticFrame(prompt).operation,"maintenance.request.create",prompt);
}
const {continueMaintenanceClarification}=await import("../dist/oyi-core/capabilities/MaintenanceAppointmentCapability.js");
const {capabilityRegistry}=await import("../dist/oyi-core/capabilities/CapabilityRegistry.js");
capabilityRegistry.register(capability);
const emptyPrompt="Create a maintenance request";
const emptyFrame=parseSemanticFrame(emptyPrompt);
const emptyContext={...createContext,input:{...createContext.input,message:emptyPrompt,thread_id:"missing-details"},resolvedTurn:{...createContext.resolvedTurn,thread_id:"missing-details",request_id:"missing-details",operation:emptyFrame.operation,semantic_frame:emptyFrame}};
const missing=await capability.createDraft(emptyContext);
assert.equal(missing.status,"draft",JSON.stringify(missing));
const pending=await workflowService.get(missing.metadata.workflow_id);
assert.equal(pending.status,"awaiting_clarification");
assert.equal(pending.action_id,null);
assert.equal(writes,beforeCreate+1);
const reply={...emptyContext,input:{...emptyContext.input,message:"The kitchen sink is clogged."}};
assert.equal((await continueMaintenanceClarification({...reply,oisContext:{...oisContext,home_id:"foreign"}},pending)).status,"permission_restricted");
assert.equal((await continueMaintenanceClarification({...reply,input:{...reply.input,thread_id:"foreign"}},pending)).status,"permission_restricted");
assert.equal((await continueMaintenanceClarification(reply,{...pending,expires_at:new Date(Date.now()-1000).toISOString()})).status,"permission_restricted");
assert.equal(await continueMaintenanceClarification({...reply,input:{...reply.input,message:"Show wallet balance"}},pending),null);
assert.equal(await continueMaintenanceClarification({...reply,input:{...reply.input,message:"Yes"}},pending),null);
assert.equal(writes,beforeCreate+1);
const continued=await continueMaintenanceClarification(reply,pending);
assert.equal(continued.status,"awaiting_confirmation",JSON.stringify(continued));
assert.equal(continued.metadata.workflow_id,pending.workflow_id);
const continuedAction=await actionService.get(continued.metadata.action_id);
assert.equal(continuedAction.target.canonical_id,pending.target.canonical_id);
assert.equal(continuedAction.requested_state.description,"The kitchen sink is clogged.");
assert.equal(writes,beforeCreate+1);
assert.equal((await new MaintenanceAppointmentAdapter(reply).execute(continuedAction)).status,"provider_rejected");
assert.equal((await workflowService.get(pending.workflow_id)).status,"awaiting_approval");
console.log("Maintenance conversational execution regression passed");
process.exit(0);
