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

const { facilityReportWindow, loadFacilityOperationalReport } = require("../dist/oyi-core/domains/reports/facilityOperationalReport.js");
const { evidenceFromFact } = require("../dist/oyi-core/capabilities/ReadCapabilityModules.js");
const now = new Date("2026-12-20T23:25:00.000Z"); // Monday 00:25 in Lagos.
assert.equal(facilityReportWindow("today", now, "Africa/Lagos").from, "2026-12-20T23:00:00.000Z");
assert.equal(facilityReportWindow("this week", now, "Africa/Lagos").from, "2026-12-20T23:00:00.000Z");
assert.equal(facilityReportWindow("last 7 days", now, "Africa/Lagos").from, "2026-12-14T23:00:00.000Z");
assert.equal(facilityReportWindow("last 7 days", new Date("2026-03-10T15:00:00.000Z"), "America/New_York").from, "2026-03-04T05:00:00.000Z");
const actor = { id: "operator", role:"facility_manager", estate_id:"e1", permissions:["support.read"] };
const monthOld = "2026-11-30T12:00:00.000Z";
const atStart = "2026-12-20T23:00:00.000Z";
const atEnd = now.toISOString();
const rows = {
  maintenance_requests: [
    { estate_id: "e1", created_at: monthOld }, { estate_id: "e1", created_at: atStart, status:"accepted" },
    { estate_id: "e1", created_at: atEnd }, { estate_id: "e2", created_at: atStart },
  ],
  facility_incidents: [
    { estate_id: "e1", opened_at: atStart }, { estate_id: "e2", opened_at: atStart },
  ],
};
let fail = "";
let truncateStatus = false;
let configuredTimezone = "Africa/Lagos";
const reads = [];
supabaseAdmin.from = table => {
  reads.push(table);
  if (table === "estates") return {
    select(columns) { assert.equal(columns, "timezone"); return this; },
    eq(column, value) { assert.equal(column, "id"); assert.equal(value, "e1"); return this; },
    maybeSingle() { return Promise.resolve({ data: { timezone: configuredTimezone }, error: null }); },
  };
  assert.ok(Object.hasOwn(rows, table), `Unexpected table: ${table}`);
  let selected = rows[table];
  let statusMode = false;
  return {
    select(columns, options) { statusMode = columns === "status"; if(statusMode) assert.deepEqual(options,{ count:"exact" }); else { assert.equal(columns, "id"); assert.deepEqual(options, { count:"exact", head:true }); } return this; },
    eq(column, value) { assert.equal(column, "estate_id"); assert.equal(value, "e1"); selected = selected.filter(row => row[column] === value); return this; },
    gte(column, value) { assert.equal(column, table === "maintenance_requests" ? "created_at" : "opened_at"); selected = selected.filter(row => row[column] >= value); return this; },
    lt(column, value) { selected = selected.filter(row => row[column] < value); return statusMode ? this : Promise.resolve(table === fail ? { count:null, error:new Error("outage") } : { count:selected.length, error:null }); },
    range(from,to) {assert.equal(from,0);assert.equal(to,999);return Promise.resolve(table===fail?{error:new Error("outage"),count:null,data:null}:{error:null,count:truncateStatus?1001:selected.length,data:selected.map(row=>({status:row.status}))});},
  };
};
const message = "Show a read-only summary of maintenance, security, and utilities for this estate this week.";
function args(message, surface = "facility", estate_id = "e1") {
  return {
    actor, oisContext: { actor_id: actor.id, role: actor.role, surface, estate_id:"e1",home_id:null },
    input: { message,surface,estate_id,home_id:null }, resolvedTurn: { semantic_frame:parseSemanticFrame(message,surface) },
  };
}
const context = args(message);
const selection = capabilityService.resolve(context);
assert.equal(selection.authority?.allowed, true);
assert.equal(selection.capability?.key, "facility.reports.operational.read");
const capability = selection.capability;
const response = () => loadFacilityOperationalReport(context, now).then(facts => capability.buildReadResponse(context, facts.map(evidenceFromFact)));
const report = await response();
assert.equal(report.status, "answered");
assert.equal(report.blocks[0].type,"table");
assert.equal(report.blocks[0].rows[0].count,1);
assert.match(report.answer, /this week:.*Africa\/Lagos/);
assert.match(report.answer, /Maintenance requests created: 1\. Security incidents opened: 1\. Utility activity is not included/);
assert.deepEqual(report.presentation_policy.allowed_action_types, []);
fail = "facility_incidents";
const partial = await response();
assert.equal(partial.status, "unavailable");
assert.match(partial.answer, /Maintenance requests created: 1\. Security incidents opened: source unavailable\./);
assert.doesNotMatch(partial.answer, /Security incidents opened: 0/);
configuredTimezone = "Bogus/Zone";
assert.match((await response()).answer, /default timezone; no verified estate timezone available/);
const readCount = reads.length;
assert.ok((await loadFacilityOperationalReport(args(message, "facility", "e2"), now)).every(x => x.truth_state === "unavailable"));
assert.equal(reads.length, readCount);
fail = "";
configuredTimezone = "Africa/Lagos";
for (const [prompt, expectedDomain] of [
  ["Show an operational report for this week for this facility.", "operations"],
  ["Show a read-only summary of maintenance, security, and utilities for this week.", "operations"],
  ["Show a weekly maintenance report for this facility.", "maintenance"],
  ["Show a maintenance report for this facility for this week.", "maintenance"],
]) {
  const trial = args(prompt);
  assert.equal(capabilityService.resolve(trial).capability?.key, capability.key, prompt);
  const before = reads.length;
  const facts = await loadFacilityOperationalReport(trial, now);
  const result = await capability.buildReadResponse(trial, facts.map(evidenceFromFact));
  assert.equal(result.status, "answered", prompt);
  assert.match(result.answer, /this week:.*Maintenance requests created: 1\./);
  if (expectedDomain === "maintenance") {
    assert.deepEqual(reads.slice(before), ["estates", "maintenance_requests"]);
    assert.doesNotMatch(result.answer, /Security incidents|Utility activity/);
  } else {
    assert.match(result.answer, /Security incidents opened: 1/);
  }
}
const statusTrial=args("Show a maintenance report for this facility this week, with the status of the requests.");
assert.equal(capabilityService.resolve(statusTrial).capability?.key,capability.key);
const statusResult=await capability.buildReadResponse(statusTrial,(await loadFacilityOperationalReport(statusTrial,now)).map(evidenceFromFact));
assert.equal(statusResult.status,"answered");assert.match(statusResult.answer,/accepted: 1/);assert.deepEqual(statusResult.blocks[1].rows,[{status:"accepted",count:1}]);assert.doesNotMatch(statusResult.answer,/Security incidents/);
truncateStatus=true;const incomplete=await capability.buildReadResponse(statusTrial,(await loadFacilityOperationalReport(statusTrial,now)).map(evidenceFromFact));assert.equal(incomplete.status,"unavailable");assert.match(incomplete.answer,/status breakdown is unavailable/);assert.equal(incomplete.blocks.length,1);truncateStatus=false;
const maintenanceDenied = args("Show a weekly maintenance report for this facility.");
maintenanceDenied.actor = { ...actor, permissions: [], household_denied_permissions: ["support.read", "maintenance.read"] };
const beforeDenied = reads.length;
assert.ok((await loadFacilityOperationalReport(maintenanceDenied, now)).every(fact => fact.truth_state === "unavailable"));
assert.equal(reads.length, beforeDenied, "A maintenance report without maintenance.read must not query any source");
const denied = args(message);
denied.actor = null;
assert.equal(capabilityService.resolve(denied).authority?.allowed, false);
for (const prompt of [
  message.replace("this week", "last year"),
  message.replace("maintenance, security, and utilities", "maintenance, security and finance"),
  "Show an operational report for North Estate today",
  "Show an operational report today and send it to the manager",
  "Export this week's operational report",
  "Show an operational report for this week for North Estate.",
  "Show a weekly maintenance report for this facility and email it.",
]) assert.notEqual(capabilityService.resolve(args(prompt)).capability?.key, capability.key, prompt);
assert.notEqual(capabilityService.resolve(args(message, "consumer")).capability?.key, capability.key);
console.log("Facility operational report: exact scopes and date boundaries, no unsupported data, writes or exports, honest partials.");
