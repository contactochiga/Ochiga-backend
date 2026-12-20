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
const { FacilityEventRulePauseAdapter, buildFacilityEventRulePauseCapability, facilityEventRulePauseName, facilityEventRulePauseKey } =
  require("../dist/oyi-core/capabilities/FacilityEventRulePauseCapability.js");
const { actionService, workflowService } = require("../dist/oyi-core/workflows/defaultWorkflowActionServices.js");
const ruleName = "Work-order reminder";
const revision = "2026-12-20T17:00:00.000Z";
const ownRule = { id: "rule-1", estate_id: "estate-1", name: ruleName, enabled: true, updated_at: revision };
const otherRule = { ...ownRule, id: "rule-2", estate_id: "estate-2" };
const rows = [ownRule, otherRule];
const audit = [];
let member = "facility_manager";
let writes = 0;
supabaseAdmin.from = (table) => {
  if (table === "audit_events") return { insert: async row => { audit.push(row); return { error: null }; } };
  assert.ok(["estate_memberships", "facility_automation_event_rules"].includes(table));
  let selected = table === "estate_memberships" ? [{ user_id: "actor-1", estate_id: "estate-1", status: "active", role: member }] : [...rows];
  let patch;
  const query = {
    select() { return query; },
    eq(key, val) { selected = selected.filter(row => row[key] === val); return query; },
    limit(n) { return Promise.resolve({ data: selected.slice(0,n), error: null }); },
    update(val) { assert.equal(table,"facility_automation_event_rules"); patch = val; return query; },
    maybeSingle() { if (patch && selected.length === 1) { writes++; Object.assign(selected[0], patch); } return Promise.resolve({ data: selected[0] || null, error: null }); },
  };
  return query;
};
let action, workflow;
workflowService.create = async (turn, status, metadata) => { workflow = { ...metadata, workflow_id: "review-1", status, thread_id: "thread-1", capability_key: turn.capability_key }; return workflow; };
workflowService.attachAction = async (_workflow, id) => { workflow.action_id = id; };
actionService.create = async ({workflow, actorId, target, requestedOperation, requestedState}) => {
  action = { capability_key: workflow.capability_key, workflow_id: workflow.workflow_id, action_id: "action-1", thread_id: workflow.thread_id,
    actor_id: actorId, target, requested_operation: requestedOperation, requested_state: requestedState, status: "awaiting_confirmation" };
  return action;
};
const actor = { id: "actor-1", estate_id: "estate-1", role: "facility_manager" };
const context = { actor, oisContext: { actor_id: actor.id, role: actor.role, estate_id: actor.estate_id, surface: "facility", home_id: null },
  input: { surface: "facility", estate_id: actor.estate_id, thread_id: "thread-1", message: 'Pause event rule "Work-order reminder"' },
  resolvedTurn: { semantic_frame: { domain: "automations", operation: "automation.pause" } } };
const capability = buildFacilityEventRulePauseCapability();
assert.deepEqual(capability.supported_surfaces, ["facility"]);
assert.equal(capability.key, facilityEventRulePauseKey);
for (const prompt of ['Resume event rule "Work-order reminder"', 'Pause event rule "Work-order reminder" and run another', "Pause that rule"]) {
  assert.equal(facilityEventRulePauseName(prompt), null);
}
rows.push({ ...ownRule, id: "duplicate" });
assert.match((await capability.createDraft(context)).answer, /More than one/);
rows.pop();
assert.equal((await capability.createDraft(context)).status, "awaiting_confirmation");
assert.equal(action.requested_state.rule_kind, "facility_event");
assert.equal(action.target.canonical_id, ownRule.id);
assert.equal(writes, 0);
const adapter = new FacilityEventRulePauseAdapter(context);
assert.equal((await adapter.execute(action)).status, "provider_rejected");
assert.equal(writes, 0);
const approved = { ...action, status: "sent", approved_at: revision };
member = "resident";
assert.equal((await adapter.execute(approved)).status, "provider_rejected");
member = "facility_manager";
assert.equal((await adapter.execute({ ...approved, thread_id: "other-thread" })).status, "provider_rejected");
ownRule.updated_at = "2026-12-20T17:02:00.000Z";
assert.equal((await adapter.execute(approved)).status, "provider_rejected");
assert.equal(writes, 0);
assert.equal((await capability.createDraft(context)).status, "awaiting_confirmation");
const sent = { ...action, status: "sent", approved_at: revision };
const executed = await adapter.execute(sent);
assert.equal(executed.status, "provider_accepted");
assert.equal(ownRule.enabled, false);
assert.equal(otherRule.enabled, true);
assert.equal((await adapter.verify(sent, executed)).status, "confirmed");
assert.equal(audit.length, 1);
assert.equal(audit[0].estate_id, context.actor.estate_id);
assert.equal((await adapter.execute(sent)).status, "provider_rejected");
assert.equal(writes, 1);
console.log("Facility event rule pause fixtures: exact name, no draft write, authority, stale revision, verified pause, audit and replay passed.");

// Exercise the canonical conversation entry point with the real workflow,
// action transitions, approval binding and adapter, using in-memory stores.
const { conversationOrchestrator } = require("../dist/oyi-core/orchestration/ConversationOrchestrator.js");
const { InMemoryActionRepository } = require("../dist/oyi-core/actions/ActionRepository.js");
const { ActionService } = require("../dist/oyi-core/actions/ActionService.js");
const { InMemoryWorkflowRepository } = require("../dist/oyi-core/workflows/WorkflowRepository.js");
const { WorkflowService } = require("../dist/oyi-core/workflows/WorkflowService.js");
for (const [singleton, prototype, repo] of [
  [workflowService, WorkflowService.prototype, new InMemoryWorkflowRepository()],
  [actionService, ActionService.prototype, new InMemoryActionRepository()],
]) {
  for (const name of Object.getOwnPropertyNames(prototype)) if (name !== "constructor") singleton[name] = prototype[name];
  singleton.repository = repo;
}
const thread = "12345678-1234-4123-a123-123456789012";
const fixtureFrom = supabaseAdmin.from;
const conversationMessages = [];
const { mapOyiRouteBodyToConversationRequest } = require("../dist/oyi-core/api/ConversationRequestMapper.js");
supabaseAdmin.from = table => {
  if (["facility_automation_event_rules", "estate_memberships", "audit_events"].includes(table)) return fixtureFrom(table);
  if (table === "oyi_conversation_threads") {
    const q = { select: () => q, eq: () => q, update: () => q, upsert: () => q, then: resolve => resolve({ error: null, data: [] }),
      maybeSingle: async () => ({ error: null, data: { id: thread, user_id: "actor-1", surface: "facility", estate_id: "estate-1", home_id: null } }) };
    return q;
  }
  if (table === "oyi_conversation_messages") {
    let found = [...conversationMessages];
    const q = { select: () => q, order: () => q, limit: n => { found = found.slice(0,n); return q; },
      eq: (k,v) => { found = found.filter(row => row[k] === v); return q; },
      in: (k,values) => { found = found.filter(row => values.includes(row[k])); return q; },
      upsert: row => { conversationMessages.push(...(Array.isArray(row) ? row : [row])); return q; },
      insert: row => q.upsert(row),
      delete: () => q, then: resolve => resolve({ data: found, count: found.length, error: null }) };
    return q;
  }
  // Only conversation bookkeeping/diagnostics may touch other tables.
  const allowed = /^oyi_(conversation_|runtime_|intelligence_|turn_|interaction_)|^ai_(turn_|conversation_)|^user_settings$|^knowledge_/;
  assert.match(table, allowed, `Unexpected dependency: ${table}`);
  const empty = { data: [], error: null };
  const q = { then: resolve => resolve(empty), maybeSingle: async () => ({ data: null, error: null }), single: async () => ({ data: null, error: null }) };
  for (const name of ["select", "eq", "not", "is", "in", "limit", "lt", "gte", "order", "insert", "update", "upsert"]) q[name] = () => q;
  return q;
};
supabaseAdmin.rpc = async () => { throw new Error("No RPC in canonical pause fixture"); };
ownRule.enabled = true;
ownRule.updated_at = "2026-12-20T18:00:00.000Z";
const oisContext = { ...context.oisContext, permissions: ["devices.control"], module: "automation" };
const run = (message, binding) => conversationOrchestrator.run({
  actor, oisContext,
  input: mapOyiRouteBodyToConversationRequest({ thread_id: thread, message,
    conversation_context: binding ? { facility_decision: binding } : {} }, oisContext, "runtime"),
});
const draftTurn = await run(context.input.message);
assert.equal(draftTurn.execution.orchestrator_v2.capability_key, facilityEventRulePauseKey, draftTurn.answer);
const draftWorkflow = await workflowService.restoreActive({threadId: thread, actorId: actor.id});
assert.equal(draftWorkflow?.capability_key, facilityEventRulePauseKey, draftTurn.answer);
assert.equal(draftTurn.execution.status, "pending_confirmation");
assert.equal(draftTurn.execution.workflow_id, draftWorkflow.workflow_id);
assert.equal(draftTurn.execution.action_id, draftWorkflow.action_id);
assert.ok(draftTurn.confirmations.some(card => card.capability_key === facilityEventRulePauseKey &&
  card.workflow_id === draftWorkflow.workflow_id && card.action_id === draftWorkflow.action_id));
assert.equal(draftTurn.persistence_saved, true);
assert.equal(ownRule.enabled, true, "canonical draft must not pause");
const decision = { workflow_id: draftWorkflow.workflow_id, action_id: draftWorkflow.action_id, decision: "confirm" };
const unbound = await run("confirm");
assert.match(unbound.answer, /review card/i);
assert.equal(ownRule.enabled, true);
const wrong = await run("confirm", { ...decision, action_id: "different-action" });
assert.match(wrong.answer, /review card/i);
assert.equal(ownRule.enabled, true);
const confirmed = await run("confirm", decision);
assert.match(confirmed.answer, /paused/i);
assert.equal(ownRule.enabled, false);
assert.equal((await actionService.get(decision.action_id)).status, "confirmed");
const previousWrites = writes;
await run("confirm", decision);
assert.equal(writes, previousWrites, "canonical replay must not pause again");
console.log("Canonical Facility conversation pause: only the bound review decision makes the mocked rule paused.");

ownRule.enabled = true;
ownRule.updated_at = "2026-12-20T18:30:00.000Z";
await run(context.input.message);
const secondReview = await workflowService.restoreActive({threadId: thread, actorId: actor.id});
const cancelled = await run("cancel", { workflow_id: secondReview.workflow_id, action_id: secondReview.action_id, decision: "cancel" });
assert.match(cancelled.answer, /Cancelled/);
assert.equal((await actionService.get(secondReview.action_id)).status, "cancelled");
assert.equal(ownRule.enabled, true);
assert.equal(writes, previousWrites, "bound cancellation must not pause");
