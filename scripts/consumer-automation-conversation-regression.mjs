import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require=createRequire(import.meta.url);
const {parseSemanticFrame}=require("../dist/oyi-core/interpretation/SemanticFrameParser.js");
const {parseDailyRoomLighting,canonicalConsumerSchedule}=require("../dist/services/consumerAutomationProposal.js");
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
