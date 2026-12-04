import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { parseSemanticFrame } = require("../dist/oyi-core/interpretation/SemanticFrameParser.js");
const { buildPhaseBReadCapabilities } = require("../dist/oyi-core/capabilities/ReadCapabilityModules.js");
const { supabaseAdmin } = require("../dist/supabase/supabaseClient.js");
const capability = buildPhaseBReadCapabilities().find(c => c.key === "devices.integrations.read");
assert.ok(capability);
assert.deepEqual(capability.supported_surfaces, ["consumer"]);
assert.deepEqual(capability.permission_requirements, ["devices.read"]);
for (const message of ["Show integrations", "Which integrations are connected?", "Is Tuya working?"]) {
  const frame = parseSemanticFrame(message);
  assert.equal(frame.operation, "integrations.status", message);
  assert.equal(capability.supports(frame), true, message);
}
for (const message of ["Disconnect Tuya", "Sync Tuya", "Turn on my light", "Delete my automation"]) {
  assert.equal(capability.supports(parseSemanticFrame(message)), false, message);
}
const ctx = { actor: {id:"actor-1"}, oisContext:{actor_id:"actor-1",home_id:"home-1",estate_id:"estate-1"}, resolvedTurn:{request_id:"test",scope:{home_id:"home-1",estate_id:"estate-1"}} };
let mode = "success";
let calls = [];
const original = supabaseAdmin.from;
supabaseAdmin.from = function(table) {
  const filters = {};
  calls.push({table,filters});
  const query = {
    select(columns){ assert.doesNotMatch(columns,/provider_account_id|external_user_id|\*/); return this; },
    eq(k,v){filters[k]=v;return this;},
    is(k,v){filters[k]=v;return this;},
    maybeSingle(){return Promise.resolve(mode==="outage"?{error:{code:"TIMEOUT"}}:{data:mode==="denied"?null:{id:"membership-1",homes:{estate_id:"estate-1"}}});},
    limit(){return Promise.resolve({data:[{provider:"tuya",status:"active",last_successful_sync_at:"2026-01-01T00:00:00Z"}]});}
  };
  return query;
};
try {
  const evidence = await capability.collectEvidence(ctx);
  const result = await capability.buildReadResponse(ctx,evidence);
  assert.equal(result.status,"answered");
  assert.match(result.answer,/link recorded/);
  assert.match(result.answer,/do not prove devices are online/);
  assert.deepEqual(calls.map(c=>c.table),["home_memberships","provider_connections"]);
  assert.deepEqual(calls[1].filters,{owner_user_id:"actor-1",home_id:"home-1",estate_id:"estate-1",home_membership_id:"membership-1",disconnected_at:null});
  calls=[];
  const wrongScope={...ctx,resolvedTurn:{...ctx.resolvedTurn,scope:{home_id:"other-home",estate_id:"estate-1"}}};
  assert.deepEqual(await capability.collectEvidence(wrongScope),[]);
  assert.equal(calls.length,0);
  mode="denied";
  assert.deepEqual(await capability.collectEvidence(ctx),[]);
  assert.equal(calls.length,1);
  mode="outage";
  const unavailable=await capability.buildReadResponse(ctx,await capability.collectEvidence(ctx));
  assert.equal(unavailable.status,"unavailable");
  assert.match(unavailable.answer,/temporarily unavailable/);
} finally {supabaseAdmin.from=original;}
console.log("PASS integration read routing, scope, outage and truth boundaries");
