import assert from "node:assert/strict";
import { createRequire } from "node:module";

process.env.SUPABASE_URL = "http://127.0.0.1:1";
process.env.SUPABASE_SERVICE_ROLE_KEY = "visitor-regression-fixture-only";

const require = createRequire(import.meta.url);
const { supabaseAdmin } = require("../dist/supabase/supabaseClient.js");
const { buildPhaseBReadCapabilities } = require("../dist/oyi-core/capabilities/ReadCapabilityModules.js");
const { capabilityDomainResultToConversationResponse } = require("../dist/oyi-core/capabilities/CapabilityResponseAdapter.js");
const { parseSemanticFrame } = require("../dist/oyi-core/interpretation/SemanticFrameParser.js");
const { requestsPendingVisitorAccess } = require("../dist/oyi-core/domains/visitors/visitorEvidence.js");
const cap = buildPhaseBReadCapabilities().find(({ key }) => key === "visitors.pending.read");
const actor_id = "00000000-0000-4000-8000-000000000001";
const estate_id = "estate-a";
const home_id = "home-a";
const scope = { estate_id, home_id };
const calls = [];
let rows = [];
let dbError = null;
supabaseAdmin.from = (table) => {
  assert.equal(table, "visitor_access");
  const q = { then(resolve) { resolve({ data: rows, error: dbError }); } };
  for (const op of ["select", "order", "limit", "eq", "in", "gt", "or"]) {
    q[op] = (...args) => { calls.push([op, ...args]); return q; };
  }
  return q;
};
const makeContext = (message, oisContext = { ...scope, actor_id, role: "resident" }) => ({
  input: { message, surface: "consumer", estate_id: "wrong-estate", home_id: "wrong-home" },
  oisContext,
  resolvedTurn: { request_id: "pending-visitor-test", scope, semantic_frame: parseSemanticFrame(message), target: null },
});
const list = async (message, oisContext) => {
  const context = makeContext(message, oisContext);
  const evidence = await cap.collectEvidence(context);
  const result = await cap.buildReadResponse(context, evidence);
  return { evidence, result, response: capabilityDomainResultToConversationResponse({ context, capability: cap, evidence, result }) };
};
const pending = "Show me my pending visitors.";
assert.ok(cap.supports(makeContext(pending).resolvedTurn.semantic_frame));
assert.equal(requestsPendingVisitorAccess("Which visitor requests are pending?"), true);
assert.equal(requestsPendingVisitorAccess("Show me my visitor history."), false);
const empty = await list(pending);
assert.equal(empty.result.status, "empty");
assert.match(empty.response.answer, /no pending visitor requests/);
assert.deepEqual(calls.filter(([op]) => op === "eq"), [["eq", "estate_id", estate_id], ["eq", "home_id", home_id]]);
assert.ok(calls.some(([op, field, val]) => op === "in" && field === "status" && JSON.stringify(val)==JSON.stringify(["active","pending"])));
assert.ok(calls.some(([op, value]) => op === "or" && value===`created_by.eq.${actor_id},resident_id.eq.${actor_id}`));
assert.ok(calls.some(([op, field, val]) => op === "gt" && field === "expires_at" && Number.isFinite(Date.parse(val))));

rows = [{ id: "pass-a", visitor_name: "Expected visitor", status: "active", expires_at:new Date(Date.now()+3600000).toISOString(), access_code: "SECRET_VISITOR_CODE" }];
const found = await list(pending);
assert.match(found.response.answer, /1 pending visitor request/);
assert.doesNotMatch(JSON.stringify(found), /SECRET_VISITOR_CODE/);

calls.length = 0;
rows = [{ id: "pass-b", visitor_name: "Old visitor", status: "expired" }];
const history = await list("Show me my visitor history.");
assert.match(history.response.answer, /1 visitor access record/);
assert.ok(!calls.some(([op]) => ["in", "gt"].includes(op)));
assert.ok(calls.some(([op,value])=>op==="or"&&value===`created_by.eq.${actor_id},resident_id.eq.${actor_id}`));

calls.length = 0;
const notScoped = await list(pending, null);
assert.equal(notScoped.result.status, "unavailable");
assert.equal(calls.length, 0);
dbError = { message: "fixture database unavailable" };
const unavailable = await list(pending);
assert.equal(unavailable.result.status, "unavailable");
assert.doesNotMatch(unavailable.response.answer, /no pending visitor requests/);
console.log("PASS Consumer pending visitor routing, authorized query, no-code evidence, history and unavailable behavior");
process.exit(0);
