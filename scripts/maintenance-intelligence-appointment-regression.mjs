import assert from "node:assert/strict";
import { parseSemanticFrame } from "../dist/oyi-core/interpretation/SemanticFrameParser.js";
import { domainForCurrentTurn } from "../dist/oyi-core/interpretation/conversationIntentRouting.js";
import { buildMaintenanceDetailAnswer } from "../dist/oyi-core/presentation/conversationAnswerPresentation.js";
const prompt="When is the technician coming to fix my toilet water problem, who has been assigned, and what is the current status of my request?";
for (const message of [prompt,"When is my maintenance appointment?","Who is assigned to repair my light?","What is the status of my maintenance request?"]) {
  assert.equal(domainForCurrentTurn(message),"maintenance",message);
  const frame=parseSemanticFrame(message);
  assert.equal(frame.domain,"maintenance",message);
  assert.ok(!frame.operation.startsWith("device."),message);
}
assert.equal(parseSemanticFrame("What is the status of my living room light?").domain,"devices");
assert.equal(parseSemanticFrame("Show offline devices").domain,"devices");
const fact=(id,title,value)=>({fact_type:"maintenance_request",truth_state:"confirmed",object:{canonical_id:id,label:title},value:{title,status:"accepted",...value}});
const water=fact("water","My toilet water stopped flowing",{assigned_to:true,assigned_professional:{display_name:"Test Facility",role:"maintenance_operator"},appointment_status:"confirmed",scheduled_at:"2026-12-05T07:24:00Z",scheduled_end_at:"2026-12-05T08:24:00Z"});
const power=fact("power","Please I don't have light",{status:"open"});
const answer=buildMaintenanceDetailAnswer([water,power],prompt);
assert.match(answer,/toilet water/i);assert.match(answer,/Test Facility/);assert.match(answer,/Confirmed visit/);assert.match(answer,/5 Dec 2026/);assert.match(answer,/08:24/);assert.match(answer,/09:24/);assert.doesNotMatch(answer,/don't have light/);
assert.match(buildMaintenanceDetailAnswer([water,power],"When is the technician coming?"),/Which maintenance request/);
assert.match(buildMaintenanceDetailAnswer([water,power],"When is the technician coming?","water"),/Confirmed visit/);
assert.match(buildMaintenanceDetailAnswer([{...water,value:{...water.value,appointment_status:"rescheduling_requested"}}],prompt),/no longer a confirmed/);
assert.match(buildMaintenanceDetailAnswer([{...water,value:{...water.value,appointment_status:"proposed"}}],prompt),/Awaiting resident confirmation/);
assert.match(buildMaintenanceDetailAnswer([{...water,value:{...water.value,assigned_professional:null}}],prompt),/identity could not be verified/);
assert.doesNotMatch(buildMaintenanceDetailAnswer([water,power],prompt,"other-home"),/Test Facility/);
console.log("Maintenance appointment intent and answer regression passed");
