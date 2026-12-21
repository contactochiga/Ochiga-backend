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

const rows = {
  consumer_automations: [
    { id: "a", estate_id: "e1", surface: "facility", name: "Estate corridor lights", enabled: true },
    { id: "b", estate_id: "e1", surface: "facility", name: "Paused grounds lighting", enabled: false },
    { id: "c", estate_id: "e1", surface: "consumer", name: "Private household rule", enabled: true },
    { id: "d", estate_id: "e2", surface: "facility", name: "Other estate rule", enabled: true },
  ],
  facility_automation_event_rules: [
    { id: "x", estate_id: "e1", name: "Work order alert", enabled: true },
    { id: "y", estate_id: "e2", name: "Other estate event rule", enabled: false },
  ],
};
const reads = [];
let unavailable = "";
let noCustomRules = false;
supabaseAdmin.rpc = () => { throw new Error("No RPC should be invoked"); };
supabaseAdmin.from = (table) => {
  assert.ok(Object.hasOwn(rows, table), `Unexpected read or write on ${table}`);
  const query = { table, filters: {}, projection: "", limit: null };
  reads.push(query);
  const builder = {
    select(columns) { query.projection = columns; return builder; },
    eq(key, value) { query.filters[key] = value; return builder; },
    order() { return builder; },
    limit(value) {
      query.limit = value;
      const filtered = rows[table].filter(row => Object.entries(query.filters).every(([key, expected]) => row[key] === expected));
      return Promise.resolve(table === unavailable ? { data: null, error: new Error("test outage") } : { data: noCustomRules ? [] : filtered.slice(0, value), error: null });
    },
  };
  return builder;
};

const actor = { id: "actor-1", role: "facility_manager", estate_id: "e1", permissions: ["devices.read"] };
function callArgs(message, surface = "facility", override = {}) {
  const home_id = surface === "consumer" ? "h1" : null;
  const oisContext = { actor_id: actor.id, surface, role: actor.role, estate_id: "e1", home_id };
  return {
    actor: { ...actor, home_id, ...(surface === "consumer" ? { role: "resident" } : {}) },
    oisContext, input: { surface, estate_id: "e1", home_id, message, ...override },
    resolvedTurn: { semantic_frame: parseSemanticFrame(message, surface) },
  };
}
for (const [prompt, expected] of [
  ["Show automations", /2 scheduled rules/],
  ["Show active automations", /1 enabled scheduled rule/],
  ["Which Facility automations are paused?", /1 paused scheduled rule/],
  ["What’s the Facility automation status?", /2 scheduled rules/],
]) {
  const args = callArgs(prompt);
  const resolved = capabilityService.resolve(args);
  assert.equal(args.resolvedTurn.semantic_frame.domain, "automations", prompt);
  assert.equal(resolved.capability?.key, "facility.automations.list.read", prompt);
  assert.equal(resolved.authority.allowed, true);
  const evidence = await resolved.capability.collectEvidence(args);
  const response = await resolved.capability.buildReadResponse(args, evidence);
  assert.equal(response.status, "answered");
  assert.match(response.answer, expected);
  assert.doesNotMatch(response.answer, /Other estate|Private household/);
  assert.deepEqual(response.presentation_policy.allowed_action_types, []);
}
assert.equal(capabilityService.resolve(callArgs("List the facility’s active automations.")).capability?.key, "facility.automations.list.read");
const activeArgs = callArgs("List the facility’s active automations.");
const activeModule = capabilityService.resolve(activeArgs).capability;
noCustomRules = true;
const empty = await activeModule.buildReadResponse(activeArgs, await activeModule.collectEvidence(activeArgs));
noCustomRules = false;
assert.equal(empty.status, "empty");
assert.match(empty.answer, /custom Facility rules only/);
assert.match(empty.answer, /does not include the built-in rules labeled System-managed/);
assert.match(empty.answer, /0 enabled scheduled rules.+0 enabled event-triggered rules/);
assert.deepEqual(empty.presentation_policy.allowed_action_types, []);
for (const prompt of ["List another estate’s active automations", "List the facility’s active automations and run the first one", "Run the automation", "Enable the automation", "Show automations and cancel the first one", "Approve automation approvals", "Show automation approvals", "Show failed automations"]) {
  const resolved = capabilityService.resolve(callArgs(prompt));
  assert.notEqual(resolved.capability?.key, "facility.automations.list.read", prompt);
}
assert.equal(capabilityService.resolve(callArgs("Show automations", "consumer")).capability?.key, "automations.list.read");
const denied = callArgs("Show automations");
denied.actor = null;
assert.equal(capabilityService.resolve(denied).authority.allowed, false);
const compromised = callArgs("Show automations", "facility", { estate_id: "e2" });
const module = capabilityService.describe("facility.automations.list.read");
const before = reads.length;
const fenced = await module.collectEvidence(compromised);
assert.equal(reads.length, before, "Mismatched estate must not access either table");
assert.ok(fenced.every(item => item.truth_class === "unavailable"));
unavailable = "facility_automation_event_rules";
const partialArgs = callArgs("Show automations");
const partial = await module.buildReadResponse(partialArgs, await module.collectEvidence(partialArgs));
assert.equal(partial.status, "unavailable");
assert.match(partial.answer, /does not include the built-in rules labeled System-managed/);
assert.match(partial.answer, /2 scheduled rules.+Event-triggered rule records are unavailable/);
for (const read of reads) {
  assert.equal(read.filters.estate_id, "e1");
  if (read.table === "consumer_automations") assert.equal(read.filters.surface, "facility");
  assert.equal(read.limit, 50);
  assert.doesNotMatch(read.projection, /\*|actions|params|conditions|payload/);
}
console.log("Facility automation inventory: separate schedule and event sources, estate-and-surface fenced, enabled/paused filters, safe partials and no actions.");
