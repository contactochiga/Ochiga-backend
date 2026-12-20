import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require = createRequire(import.meta.url);
const {parseSemanticFrame} = require("../dist/oyi-core/interpretation/SemanticFrameParser.js");
const {buildFacilityAssetInventoryCapability} = require("../dist/oyi-core/capabilities/FacilityAssetInventoryCapability.js");
const {buildPhaseBReadCapabilities} = require("../dist/oyi-core/capabilities/ReadCapabilityModules.js");
const {capabilityRegistry} = require("../dist/oyi-core/capabilities/CapabilityRegistry.js");
const {capabilityService} = require("../dist/oyi-core/capabilities/CapabilityService.js");
const {resolveTurnAuthority} = require("../dist/oyi-core/orchestration/TurnAuthorityResolver.js");
const {supabaseAdmin} = require("../dist/supabase/supabaseClient.js");
const cap = buildFacilityAssetInventoryCapability();
for(const c of [...buildPhaseBReadCapabilities(),cap]) capabilityRegistry.register(c);
const prompt = "Show the current Facility asset inventory.";
const actor = {id:"operator",role:"facility_manager",permissions:["devices.read"]};
const makeContext = (message=prompt,surface="facility",user=actor) => {
  const input = {message,surface};
  const oisContext = {actor_id:actor.id, estate_id:"estate"};
  return {actor:user,oisContext,input,resolvedTurn:resolveTurnAuthority({actor:user,oisContext,request:input,frame:parseSemanticFrame(message,surface)})};
};
const ctx=makeContext();
assert.equal(capabilityService.resolve(ctx).capability.key,cap.key);
const deniedActor={...actor,role:"fixture_operator",permissions:[]};
assert.equal(capabilityService.resolve(makeContext(prompt,"facility",deniedActor)).authority.reason,"missing_permission");
assert.notEqual(parseSemanticFrame(prompt,"consumer").operation,"facility.assets.inventory");
assert.notEqual(parseSemanticFrame("Show the current Facility asset inventory and turn on the pump.","facility").operation,"facility.assets.inventory");
let rows=[
 {name:"Booster pump",estate_id:"estate",ownership_class:"building_managed"},
 {name:"Legacy shared device",estate_id:"estate",home_id:"flat"},
 {name:"Explicitly visible resident device",estate_id:"estate",ownership_class:"resident_owned",visibility_policy:{facility_visible:true}},
 {name:"Private legacy resident device",estate_id:"estate",owner_user_id:"resident"},
 {name:"Hidden equipment",estate_id:"estate",technical_visibility:"hidden_from_residents"},
 {name:"Other estate pump",estate_id:"other-estate",ownership_class:"building_managed"},
];
let calls=0,fail=false;
const original=supabaseAdmin.from;
supabaseAdmin.from=table=>{
 calls++;
 assert.equal(table,"devices");
 return {select(fields){assert.doesNotMatch(fields,/current_state|registry_status|room_id|select\(\*/);return this;},
 eq(key,value){assert.equal(key,"estate_id");assert.equal(value,"estate");return this;},
 order(){return this;},limit(count){assert.equal(count,1000);return Promise.resolve(fail?{error:{code:"FIXTURE_ERROR"}}:{data:rows});}};
};
try {
  const result=await cap.buildReadResponse(ctx,await cap.collectEvidence(ctx));
  assert.equal(result.status,"answered");
  assert.match(result.answer,/1 registered facility-managed asset/);
  assert.match(result.answer,/Booster pump/);
  assert.doesNotMatch(result.answer,/shared device|resident device|Hidden equipment|Other estate pump/);
  const before=calls;
  assert.deepEqual(await cap.collectEvidence({...ctx,oisContext:{...ctx.oisContext,estate_id:"other-estate"}}),[]);
  assert.deepEqual(await cap.collectEvidence({...ctx,oisContext:{...ctx.oisContext,home_id:"flat"}}),[]);
  assert.equal(calls,before);
  rows = [];
  assert.match((await cap.buildReadResponse(ctx,await cap.collectEvidence(ctx))).answer,/No facility-managed assets/);
  rows=Array.from({length:1000},()=>({estate_id:"estate",ownership_class:"building_managed"}));
  assert.equal((await cap.buildReadResponse(ctx,await cap.collectEvidence(ctx))).status,"unavailable");
  fail=true;
  assert.equal((await cap.buildReadResponse(ctx,await cap.collectEvidence(ctx))).status,"unavailable");
} finally { supabaseAdmin.from=original; }
console.log("PASS Facility asset inventory source, privacy projection, routing and availability");
