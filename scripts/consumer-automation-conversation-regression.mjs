import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require=createRequire(import.meta.url);
const {parseSemanticFrame}=require("../dist/oyi-core/interpretation/SemanticFrameParser.js");
const {parseDailyNamedPower,parseDailyRoomLighting,canonicalConsumerSchedule}=require("../dist/services/consumerAutomationProposal.js");
const {nextAutomationRunAt}=require("../dist/services/automationScheduleService.js");
const message="Create an automation to turn off my living room lights every day at 9:30 PM";
const frame=parseSemanticFrame(message);
assert.equal(frame.operation,"automation.create");
assert.equal(frame.domain,"automations");
assert.deepEqual(parseDailyRoomLighting(message),{room:"living room",desired:false,local_time:"21:30",timezone:null});
assert.equal(parseSemanticFrame("Turn off my living room light").operation,"device.power.off");
for(const input of [message+" and turn on the AC",message+" unless someone is home",message.replace("9:30 PM","13:30 PM"),message.replace("9:30 PM","9:99 PM")])assert.equal(parseDailyRoomLighting(input),null,input);
assert.equal(parseDailyRoomLighting(message.replace("9:30 PM","12:00 AM")).local_time,"00:00");
assert.equal(parseDailyRoomLighting(message.replace("9:30 PM","12:00 PM")).local_time,"12:00");
const trigger=canonicalConsumerSchedule({type:"schedule",schedule_type:"daily",local_time:"21:30",timezone:"Africa/Lagos"},"Africa/Lagos");
assert.ok(trigger);
assert.equal(nextAutomationRunAt(trigger,new Date("2026-12-05T10:00:00Z")).toISOString(),"2026-12-05T20:30:00.000Z");
assert.equal(canonicalConsumerSchedule({...trigger,timezone:"Invalid/Zone"},"Invalid/Zone"),null);
assert.equal(canonicalConsumerSchedule(trigger,"America/New_York"),null);
console.log("PASS conversational schedule routing, exact parsing, immediate command separation and timezone semantics");

const {findRoomDeviceCandidates,selectRoomDeviceCandidate}=require("../dist/oyi-core/runtime/roomDeviceCandidates.js");
const rooms=[{id:"living",name:"Living Room"},{id:"master",name:"Master bedroom"}];
const inventory=[
 {id:"gang",name:"3Gang  Living room",category:"switch",room_id:null},
 {id:"other",name:"Living Room switch",category:"unknown",room_id:"master"},
 {id:"tv",name:"Smart IR TV",category:"television",room_id:"living"},
 {id:"ac",name:"Living Room AC switch",category:"switch",room_id:"living"},
 {id:"unrelated",name:"Bedroom Light switch",category:"switch",room_id:"master"}
];
const candidates=findRoomDeviceCandidates(rooms[0],inventory,rooms);
assert.deepEqual(candidates.map(c=>c.id),["gang","other"]);
assert.ok(candidates.every(c=>c.roomConflict));
assert.equal(candidates[0].roomLabel,null);
assert.equal(candidates[1].roomLabel,"Master bedroom");
assert.equal(selectRoomDeviceCandidate(candidates,"Use 3Gang Living room").id,"gang");
assert.equal(selectRoomDeviceCandidate(candidates,"Living room"),null);
assert.equal(selectRoomDeviceCandidate([...candidates,{...candidates[0],id:"duplicate"}],"3Gang Living room"),null);
assert.equal(selectRoomDeviceCandidate(candidates,"TV"),null);
console.log("PASS DT3 room conflict fixture, exact selection and non-lighting exclusions");

const {sameConsumerSchedule,sameAutomationRevision,describeScheduledAutomation}=require("../dist/services/consumerAutomationProposal.js");
const approved={type:"schedule",schedule_type:"daily",local_time:"21:30",timezone:"Africa/Lagos"};
const persisted={type:"schedule",timezone:"Africa/Lagos",local_time:"21:30",schedule_type:"daily"};
assert.equal(sameConsumerSchedule(persisted,approved),true);
assert.equal(sameConsumerSchedule({...persisted,local_time:"21:31"},approved),false);
assert.equal(sameConsumerSchedule({...persisted,timezone:"UTC"},approved),false);
assert.equal(sameAutomationRevision("2026-12-05T13:12:36.636316+00:00","2026-12-05T13:12:36.636316Z"),true);
assert.equal(sameAutomationRevision("2026-12-05T13:12:36.636316+00:00","2026-12-05T13:12:36.636317Z"),false);
const description=describeScheduledAutomation(approved,[{device_id:"gang",command:{switch_1:false}},{device_id:"gang",command:{switch_2:false}}],inventory);
assert.match(description,/Every day at 9:30 PM/);
assert.match(description,/Channel 1 — Turn off/);
assert.doesNotMatch(description,/[{}]|switch_1|false/);
console.log("PASS JSONB order independent schedule verification and resident confirmation presentation");

const wholeHour="Create an automation to turn on my living room lights every day at 7 PM.";
assert.equal(parseSemanticFrame(wholeHour).operation,"automation.create");
assert.deepEqual(parseDailyRoomLighting(wholeHour),{room:"living room",desired:true,local_time:"19:00",timezone:null});
for(const [input,expected] of [["7pm","19:00"],["7 AM","07:00"],["12 AM","00:00"],["12 PM","12:00"],["7:00 PM","19:00"],["19:00","19:00"]])assert.equal(parseDailyRoomLighting(wholeHour.replace("7 PM",input)).local_time,expected,input);
for(const input of ["7","19","0 PM","13 PM","7:60 PM","7 PM and turn off the AC"])assert.equal(parseDailyRoomLighting(wholeHour.replace("7 PM",input)),null,input);
assert.equal(parseDailyRoomLighting(wholeHour.replace("7 PM","7 PM Africa/Lagos")).timezone,"Africa/Lagos");
console.log("PASS natural whole-hour schedules, ambiguous-time rejection and timezone retention");

const {consumerTimedPowerRequest,implicitRecurringRoomLighting}=require("../dist/services/consumerAutomationProposal.js");
// This fixture exercises the conversation capability, not its background jobs.
for(const worker of ["intentWorker","intentDlqWorker"]){
 const workerPath=require.resolve(`../dist/workers/${worker}.js`);
 require.cache[workerPath]={id:workerPath,filename:workerPath,loaded:true,exports:{}};
}
const {buildConsumerAutomationLifecycleCapability}=require("../dist/oyi-core/capabilities/ConsumerAutomationLifecycleCapability.js");
const {supabaseAdmin}=require("../dist/supabase/supabaseClient.js");
const natural=[
 "Make sure the living room lights go off every night at 10 pm",
 "Switch off the living room lights every night at 10 pm",
 "Every night at 10 pm, turn off the living room lights",
 "Could you please turn the living room lights off every night at 10 pm?",
 "Please turn off the living room lights at 10 pm each night"
];
const capability=buildConsumerAutomationLifecycleCapability();
for(const input of natural){
 const frame=parseSemanticFrame(input,"consumer");
 assert.equal(frame.operation,"automation.create",input);
 assert.equal(frame.mutationIntent,true,input);
 assert.equal(capability.supports(frame),true,input);
 assert.deepEqual(parseDailyRoomLighting(input),{room:"living room",desired:false,local_time:"22:00",timezone:null},input);
}
assert.equal(parseSemanticFrame(natural[1],"facility").operation,"device.power.off");
assert.equal(parseSemanticFrame("Switch off the living room light","consumer").operation,"device.power.off");
assert.equal(implicitRecurringRoomLighting("What time do the living room lights go off each night?"),false);
const timedDevicePrompts = [
 "Create a daily automation to turn off the Room 2 Ac switch at 6:30 a.m. Africa/Lagos time. Schedule it only; do not turn it off now.",
 "Create an automation named Room 2 AC off 06:30 to turn OFF only the device named Room 2 Ac switch at 6:30 a.m. every day in Africa/Lagos. This is a schedule only; do not switch the device now.",
 "Turn my AC on every day at 10 p.m.",
 "Turn on the TV at 7:30",
 "In 30 minutes, turn off the bedroom switch",
 "Switch off the AC when I leave",
 "Turn the AC off tomorrow"
];
for (const prompt of timedDevicePrompts) {
 assert.equal(consumerTimedPowerRequest(prompt),true,prompt);
 assert.equal(parseSemanticFrame(prompt,"consumer").operation,"automation.create",prompt);
 assert.equal(parseDailyRoomLighting(prompt),null,prompt);
}
assert.equal(consumerTimedPowerRequest("Turn off the AC now"),false);
assert.equal(parseSemanticFrame("Turn off the AC now","consumer").operation,"device.power.off");
assert.equal(consumerTimedPowerRequest("What time do the living room lights turn off every day?"),false);
assert.equal(consumerTimedPowerRequest(natural[1]),true);
assert.ok(parseDailyRoomLighting(natural[1]));
const unsafe=[
 "Switch off the living room lights every night at 10",
 "Switch off the living room lights every night at 10 pm unless someone is home",
 "Switch off the living room lights every night at 10 pm and turn on the AC",
 "Switch off the living room lights every Friday at 10 pm",
 "Switch off the living room and dining room lights every night at 10 pm",
 "Switch off the living room lights every night at 11:99 pm",
];
let reads=0;
const realFrom=supabaseAdmin.from;
supabaseAdmin.from=()=>{reads++;throw Error("Unsupported instructions must not reach storage or dispatch");};
try{
 for(const input of unsafe){
  const frame=parseSemanticFrame(input,"consumer");
  assert.equal(frame.operation,"automation.create",input);
  assert.equal(parseDailyRoomLighting(input),null,input);
  const result=await capability.createDraft({input:{surface:"consumer",message:input},actor:{id:"actor"},oisContext:{actor_id:"actor",home_id:"home",estate_id:"estate"},resolvedTurn:{semantic_frame:frame}});
  assert.equal(result.status,"answered",input);
  assert.match(result.answer,/Nothing was saved or switched/,input);
  assert.equal(result.actions?.length||0,0,input);
 }
 assert.equal(reads,0);
}finally{supabaseAdmin.from=realFrom;}
console.log("PASS Consumer recurring everyday wording, approval routing and ambiguous instruction no-op");

// Exercise the real creation draft from resident wording through review.
// All state and providers are fixtures; this path must not dispatch or save a rule.
const authorityMod=require("../dist/services/consumerAutomationAuthority.js");
const sceneRoutes=require("../dist/routes/scenes.js");
const {workflowService,actionService}=require("../dist/oyi-core/workflows/defaultWorkflowActionServices.js");
const originalAuthority=authorityMod.resolveConsumerAutomationAuthority;
const originalResolve=sceneRoutes.resolveRoomLightingActions;
const originalCreateWorkflow=workflowService.create;
const originalAttach=workflowService.attachAction;
const originalCreateAction=actionService.create;
const runtimeLookup=require("../dist/services/deviceRuntimeService.js");
const {deviceRuntimeStateService}=require("../dist/services/deviceRuntimeStateService.js");
const originalLookup=runtimeLookup.resolveVisibleDevice;
const originalRuntime=deviceRuntimeStateService.getOrHydrate;
const fixtureAc={id:"ac-switch",name:"Room 2 Ac switch",room_id:"bedroom",category:"switch"};
const fixtureDevice={id:"switch-1",name:"Living room wall switch",room_id:"living",category:"switch"};
let pendingAction=null;
try{
 authorityMod.resolveConsumerAutomationAuthority=async scope=>{
  assert.deepEqual(scope,{created_by:"actor",home_id:"home",estate_id:"estate"});
  return {req:{user:{id:"actor",home_id:"home",estate_id:"estate"}}};
 };
 sceneRoutes.resolveRoomLightingActions=async (_req,devices,desired)=>{
  assert.deepEqual(devices,[fixtureDevice]);
  assert.equal(desired,false);
  return [{device_id:"switch-1",command:{switch:false}}];
 };
 supabaseAdmin.from=table=>{
  assert.ok(["rooms","devices"].includes(table),table);
  const scope={};
  return {
   select(){return this;},
   eq(k,v){scope[k]=v;return this;},
   limit(max){
    assert.equal(max,501);
    assert.deepEqual(scope,{home_id:"home",estate_id:"estate"});
    return Promise.resolve({data:table==="rooms"?[{id:"living",name:"Living Room"}]:[fixtureDevice,fixtureAc]});
   }
  };
 };
 workflowService.create=async (_turn,status)=>{
  assert.equal(status,"awaiting_approval");
  return {workflow_id:"fixture-workflow",expires_at:"2030-01-01T00:00:00Z"};
 };
 actionService.create=async input=>{
  pendingAction=input;
  return {workflow_id:"fixture-workflow",action_id:"fixture-action"};
 };
 workflowService.attachAction=async (workflow,id)=>{
  assert.equal(workflow.workflow_id,"fixture-workflow");
  assert.equal(id,"fixture-action");
 };
 const message=natural[0];
 const frame=parseSemanticFrame(message,"consumer");
 const draft=await capability.createDraft({input:{surface:"consumer",message,context:{timezone:"Africa/Lagos"}},actor:{id:"actor"},oisContext:{actor_id:"actor",home_id:"home",estate_id:"estate"},resolvedTurn:{semantic_frame:frame}});
 assert.equal(draft.status,"awaiting_confirmation");
 assert.equal(pendingAction.requestedOperation,"automation.create");
 assert.equal(pendingAction.target.home_id,"home");
 assert.deepEqual(pendingAction.requestedState.trigger,{type:"schedule",schedule_type:"daily",local_time:"22:00",timezone:"Africa/Lagos"});
 assert.deepEqual(pendingAction.requestedState.actions,[{device_id:"switch-1",command:{switch:false}}]);
 assert.deepEqual(draft.actions.map(a=>a.action_type),["approval","cancel"]);
 assert.match(draft.answer,/Every day at 10:00 PM/);
 assert.match(draft.answer,/No device will be operated now/);
 assert.doesNotMatch(draft.answer,/[{}]|fixture-action/);
 const off=timedDevicePrompts[0],on="Turn on the Room 2 Ac switch at 10 p.m. every day Africa/Lagos";
 assert.deepEqual(parseDailyNamedPower(off),{device:"Room 2 Ac switch",desired:false,local_time:"06:30",timezone:"Africa/Lagos"});
 assert.deepEqual(parseDailyNamedPower(on),{device:"Room 2 Ac switch",desired:true,local_time:"22:00",timezone:"Africa/Lagos"});
 for(const bad of [off.replace("6:30 a.m.","6"),on+" unless the window is open",on.replace("every day","every Tuesday"),on.replace("every day",""),on+" and switch off the lights"])assert.equal(parseDailyNamedPower(bad),null,bad);
 let validDevice=fixtureAc, channelCodes=["switch_1"];
 runtimeLookup.resolveVisibleDevice=async(_actor,id,scope)=>{
  assert.equal(id,fixtureAc.id);
  assert.deepEqual(scope,{estateId:"estate",homeId:"home"});
  return validDevice;
 };
 deviceRuntimeStateService.getOrHydrate=async()=>({freshness:"fresh",summary:{device_family:validDevice.category,control_profile:validDevice.category,capability_codes:channelCodes,channel_definitions:channelCodes.map(code=>({code,controllable:true,name:"Channel 1"}))}});
 const draftFor=async(message)=>capability.createDraft({input:{surface:"consumer",message},actor:{id:"actor"},oisContext:{actor_id:"actor",home_id:"home",estate_id:"estate"},resolvedTurn:{semantic_frame:parseSemanticFrame(message,"consumer")}});
 for(const [prompt,local_time,desired] of [[off,"06:30",false],[on,"22:00",true]]){
  const powerDraft=await draftFor(prompt);
  assert.equal(powerDraft.status,"awaiting_confirmation",powerDraft.answer);
  assert.deepEqual(pendingAction.requestedState.trigger,{type:"schedule",schedule_type:"daily",local_time,timezone:"Africa/Lagos"});
  assert.deepEqual(pendingAction.requestedState.actions,[{device_id:"ac-switch",command:{switch_1:desired}}]);
  assert.deepEqual(powerDraft.actions.map(a=>a.action_type),["approval","cancel"]);
  assert.match(powerDraft.answer,/No device will be operated now/);
 }
 for(const [category,codes] of [["switch",[]],["switch",["switch_1","switch_2"]],["ir_remote",["switch_1"]],["lock",["switch_1"]]]){
  validDevice={...fixtureAc,category};channelCodes=codes;pendingAction=null;
  const blocked=await draftFor(off);
  assert.match(blocked.answer,/Nothing was saved or switched/);
  assert.equal(pendingAction,null,"Unsupported devices must not produce an approval");
 }
 console.log("PASS named single-relay scheduling proposes exact AC times; multi-channel, unknown, IR and lock devices rejected");

}finally{
 supabaseAdmin.from=realFrom;
 authorityMod.resolveConsumerAutomationAuthority=originalAuthority;
 sceneRoutes.resolveRoomLightingActions=originalResolve;
 runtimeLookup.resolveVisibleDevice=originalLookup;
 deviceRuntimeStateService.getOrHydrate=originalRuntime;
 workflowService.create=originalCreateWorkflow;
 workflowService.attachAction=originalAttach;
 actionService.create=originalCreateAction;
}
console.log("PASS recurring resident request builds a truthful approval card without activating any rule");
