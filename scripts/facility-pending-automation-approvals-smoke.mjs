import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
process.env.SUPABASE_URL = "http://127.0.0.1:54321";
process.env.SUPABASE_SERVICE_ROLE_KEY = "local-fixture-only";
const redisId = require.resolve("ioredis");
class NoNetworkRedis { on() { return this; } quit() { return Promise.resolve(); } disconnect() {} }
NoNetworkRedis.default = NoNetworkRedis;
NoNetworkRedis.Redis = NoNetworkRedis;
require.cache[redisId] = { id: redisId, filename: redisId, loaded: true, exports: NoNetworkRedis };
const queueId = require.resolve("bullmq");
require.cache[queueId] = { id: queueId, filename: queueId, loaded: true, exports: { Queue: class {}, Worker: class {} } };
const { supabaseAdmin } = require("../dist/supabase/supabaseClient.js");
const { ensureRegistered } = require("../dist/oyi-core/orchestration/ConversationOrchestrator.js");
const { capabilityService } = require("../dist/oyi-core/capabilities/CapabilityService.js");
const { parseSemanticFrame } = require("../dist/oyi-core/interpretation/SemanticFrameParser.js");
ensureRegistered();
const { loadFacilityAutomationApprovals } = require("../dist/oyi-core/domains/automations/facilityAutomationApprovalsRead.js");
const now = new Date("2026-12-20T12:00:00Z");
const facts = [
  { estate_id: "estate-1", status: "pending_approval", expires_at: "2026-12-20T13:00:00Z" },
  { estate_id: "estate-1", status: "pending_approval", expires_at: "2026-12-20T10:00:00Z" },
  { estate_id: "estate-2", status: "pending_approval", expires_at: "2026-12-20T13:00:00Z" },
  { estate_id: "estate-1", status: "succeeded", expires_at: "2026-12-20T13:00:00Z" },
];
let reads = 0;
let outage = false;
supabaseAdmin.from = (table) => {
  assert.equal(table, "automation_approvals");
  reads++;
  let rows = [...facts];
  const chain = {
    select(column, options) { assert.equal(column, "id"); assert.deepEqual(options, { head: true, count: "exact" }); return chain; },
    eq(column, value) { rows = rows.filter(row => row[column] === value); return chain; },
    gte(column, value) { rows = rows.filter(row => new Date(row[column]) >= new Date(value)); return chain; },
    then(resolve) { return resolve(outage ? { error: new Error("fixture outage") } : { count: rows.length, error: null }); },
  };
  return chain;
};
const actor = { id: "operator-1", estate_id: "estate-1", role: "facility_manager", permissions: [] };
const oisContext = { actor_id: actor.id, estate_id: actor.estate_id, role: actor.role, surface: "facility" };
function args(message, surface = "facility") {
  return { actor, oisContext, input: { message, surface, estate_id: actor.estate_id },
    resolvedTurn: { semantic_frame: parseSemanticFrame(message, surface) } };
}
const intent = args("Show pending automation approvals");
const selection = capabilityService.resolve(intent);
assert.equal(selection.capability?.key, "facility.automations.approvals.read");
assert.equal(selection.authority?.allowed, true);
assert.deepEqual((await loadFacilityAutomationApprovals(intent, now)).value, { count: 1 });
const before = reads;
assert.equal((await loadFacilityAutomationApprovals({ ...intent, input: { ...intent.input, estate_id: "estate-2" } }, now)).truth_state, "unavailable");
assert.equal((await loadFacilityAutomationApprovals({ ...intent, actor: { ...actor, role: "resident" } }, now)).truth_state, "unavailable");
assert.equal(reads, before);
outage = true;
assert.deepEqual((await loadFacilityAutomationApprovals(intent, now)).value, { count: null });
for (const phrase of ["Show pending approvals for this facility.", "How many automation approvals are pending for this facility?"]) {
  const candidate = capabilityService.resolve(args(phrase));
  assert.equal(candidate.capability?.key, "facility.automations.approvals.read", phrase);
  assert.equal(candidate.authority?.allowed, true, phrase);
}
for (const example of ["Show pending approvals", "Show pending approvals for another estate", "Show pending maintenance approvals for this facility", "Show pending approvals for this facility and approve one", "Approve pending automation approvals", "Show pending automation approvals and approve the first one"]) {
  assert.notEqual(capabilityService.resolve(args(example)).capability?.key, selection.capability.key);
}
assert.equal(capabilityService.resolve(args("Show pending automation approvals", "consumer")).authority.allowed, false);
console.log("Facility pending automation approval read: only active same-estate queue entries; no data changes; no mutation selection.");
