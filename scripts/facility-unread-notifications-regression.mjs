import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { parseSemanticFrame } = require("../dist/oyi-core/interpretation/SemanticFrameParser.js");
const { buildFacilityUnreadNotificationsCapability } = require("../dist/oyi-core/capabilities/FacilityUnreadNotificationsCapability.js");
const { buildPhaseBReadCapabilities } = require("../dist/oyi-core/capabilities/ReadCapabilityModules.js");
const { capabilityRegistry } = require("../dist/oyi-core/capabilities/CapabilityRegistry.js");
const { capabilityService } = require("../dist/oyi-core/capabilities/CapabilityService.js");
const { resolveTurnAuthority } = require("../dist/oyi-core/orchestration/TurnAuthorityResolver.js");
const { supabaseAdmin } = require("../dist/supabase/supabaseClient.js");
for (const cap of [...buildPhaseBReadCapabilities(), buildFacilityUnreadNotificationsCapability()]) capabilityRegistry.register(cap);
const actor = { id: "actor", role: "fixture_custom", permissions: ["notifications.read"] };
const prompt = "How many unread notifications do I have?";
function context(message = prompt, surface = "facility", user = actor) {
  const input = { message, surface, estate_id: "estate" };
  const oisContext = { actor_id: actor.id, estate_id: "estate", home_id: null };
  return { actor: user, input, oisContext, resolvedTurn: resolveTurnAuthority({ actor: user, oisContext, request: input, frame: parseSemanticFrame(message, surface) }) };
}
const capabilityKey = "notifications.facility_unread.read";
const ctx = context();
const selection = capabilityService.resolve(ctx);
assert.equal(selection.capability?.key, capabilityKey);
assert.ok(selection.authority.allowed);
assert.equal(capabilityService.resolve(context(prompt, "facility", {...actor, permissions: []})).authority.reason, "missing_permission");
for (const phrase of ["Show recent unread notifications.", "Show my unread notifications", "Any unread notifications for this facility?"]) {
  assert.equal(capabilityService.resolve(context(phrase)).capability?.key, capabilityKey, phrase);
}
for (const phrase of ["Show recent unread notifications for another estate", "Show recent unread notifications and mark them read", "Show unread notifications and mark them read", "Show me Sara's unread notifications", "Show unread messages and notifications", "Show my unread notifications for another estate"]) {
  assert.notEqual(capabilityService.resolve(context(phrase)).capability?.key, capabilityKey, phrase);
}
assert.notEqual(capabilityService.resolve(context(prompt, "consumer")).capability?.key, capabilityKey);
const cap = selection.capability;
let rows = [
  ["actor", "estate", null, "unread"], ["actor", null, null, null],
  ["actor", "estate", null, "read"], ["actor", "other-estate", null, "unread"],
  ["different-actor", "estate", null, "unread"], ["actor", "estate", "flat", "unread"],
];
let fail = false, calls = [];
const original = supabaseAdmin.from;
supabaseAdmin.from = table => {
  calls.push(["from", table]);
  let filtered = rows.slice();
  return {
    select(...args) { calls.push(["select", ...args]); return this; },
    eq(field, value) { assert.equal(field, "user_id"); filtered = filtered.filter(r => r[0] === value); return this; },
    is(field, value) { assert.equal(field, "home_id"); filtered = filtered.filter(r => r[2] === value); return this; },
    or(expr) {
      if (expr === "status.is.null,status.neq.read") filtered = filtered.filter(r => r[3] !== "read");
      else {
        const match = /^estate_id.is.null,estate_id.eq.(.+)$/.exec(expr);
        assert.ok(match);
        filtered = filtered.filter(r => r[1] === null || r[1] === match[1]);
      }
      return this;
    },
    then(resolve, reject) {
      return Promise.resolve(fail ? {error:{code:"FIXTURE_ERROR"}} : {count:filtered.length}).then(resolve,reject);
    },
  };
};
try {
  const answer = await cap.buildReadResponse(ctx, await cap.collectEvidence(ctx));
  assert.equal(answer.status, "answered");
  assert.match(answer.answer, /2 unread notifications/);
  assert.match(answer.answer, /Nothing was marked as read/);
  assert.deepEqual(calls, [["from","notifications"],["select","id",{head:true,count:"exact"}]]);
  calls = [];
  for (const invalid of [{actor_id:"different-actor"}, {estate_id:"other-estate"}, {home_id:"flat"}, {estate_id:null}]) {
    const wrong = { ...ctx, oisContext: {...ctx.oisContext, ...invalid} };
    assert.deepEqual(await cap.collectEvidence(wrong), []);
  }
  assert.deepEqual(calls, []);
  rows = [];
  assert.match((await cap.buildReadResponse(ctx, await cap.collectEvidence(ctx))).answer, /0 unread/);
  fail = true;
  const unavailable = await cap.buildReadResponse(ctx, await cap.collectEvidence(ctx));
  assert.equal(unavailable.status, "unavailable");
  assert.doesNotMatch(unavailable.answer, /0 unread/);
} finally { supabaseAdmin.from = original; }
console.log("PASS Facility unread notification intent, authorization, inbox semantics and count-only evidence");
