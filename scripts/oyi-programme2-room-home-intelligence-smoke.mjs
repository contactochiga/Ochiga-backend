import assert from "node:assert/strict";
import path from "node:path";

const root = process.cwd();
process.env.SUPABASE_URL ||= "http://localhost:54321";
process.env.SUPABASE_SERVICE_ROLE_KEY ||= "programme2-smoke-service-role-key";

const supabaseModule = await import(path.join(root, "dist/supabase/supabaseClient.js"));

const now = new Date();
const daysAgo = (n) => new Date(now.getTime() - n * 24 * 60 * 60 * 1000).toISOString();
const hoursAgo = (n) => new Date(now.getTime() - n * 60 * 60 * 1000).toISOString();

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function createFakeSupabase(overrides = {}) {
  const db = {
    home_memberships: [{ id: "membership-1", home_id: "home-1", user_id: "resident-1", status: "active" }],
    rooms: [
      { id: "room-living", estate_id: "estate-1", home_id: "home-1", name: "Living Room", type: "living_room", floor: 1, ai_profile: {}, created_at: daysAgo(400) },
      { id: "room-kitchen", estate_id: "estate-1", home_id: "home-1", name: "Kitchen", type: "kitchen", floor: 1, ai_profile: {}, created_at: daysAgo(400) },
    ],
    devices: [
      { id: "dev-1", name: "Living Room Switch", estate_id: "estate-1", home_id: "home-1", room_id: "room-living", parent_device_id: null, is_virtual: false, category: "switch", type: "switch", online: true, status: {}, capabilities: [], metadata: {}, last_seen_at: hoursAgo(0.1), updated_at: hoursAgo(0.1) },
      { id: "dev-2", name: "Living Room Lamp", estate_id: "estate-1", home_id: "home-1", room_id: "room-living", parent_device_id: null, is_virtual: false, category: "switch", type: "switch", online: false, status: {}, capabilities: [], metadata: {}, last_seen_at: hoursAgo(10), updated_at: hoursAgo(10) },
      { id: "dev-3", name: "Kitchen Socket", estate_id: "estate-1", home_id: "home-1", room_id: "room-kitchen", parent_device_id: null, is_virtual: false, category: "switch", type: "switch", online: true, status: {}, capabilities: [], metadata: {}, last_seen_at: hoursAgo(0.1), updated_at: hoursAgo(0.1) },
    ],
    device_states: [
      { device_id: "dev-1", status: { online: true }, last_seen: hoursAgo(0.1), updated_at: hoursAgo(0.1) },
      { device_id: "dev-2", status: { online: false }, last_seen: hoursAgo(10), updated_at: hoursAgo(10) },
      { device_id: "dev-3", status: { online: true }, last_seen: hoursAgo(0.1), updated_at: hoursAgo(0.1) },
    ],
    maintenance_requests: [
      { id: "mr-1", estate_id: "estate-1", home_id: "home-1", room_id: "room-living", resident_id: "resident-1", title: "AC not cooling", description: null, category: "hvac", priority: "high", status: "open", assigned_to: null, created_at: daysAgo(6), updated_at: daysAgo(6) },
    ],
    visitor_access: [
      { id: "va-1", estate_id: "estate-1", home_id: "home-1", visitor_name: "Amara Bello", purpose: "Guest", access_code: "4471", status: "expected", expires_at: daysAgo(-1), created_at: hoursAgo(2), updated_at: hoursAgo(2) },
    ],
    facility_incidents: [],
    home_service_assignments: [
      { home_id: "home-1", service_key: "utility_token", enabled: true, scope: "home", updated_at: daysAgo(2) },
    ],
    home_service_accounts: [
      { id: "hsa-1", home_id: "home-1", service_key: "utility_token", provider: "PowerCo", status: "active", linked: true, due_date: null, expires_at: null, updated_at: daysAgo(2) },
    ],
    wallets: [{ id: "wallet-1", home_id: "home-1", user_id: "resident-1", balance: 15000, currency: "NGN", is_frozen: false, updated_at: daysAgo(0) }],
    wallet_transactions: [],
    community_posts: [],
    users: [],
    consumer_scenes: [{ id: "sc-1", estate_id: "estate-1", home_id: "home-1", name: "Evening lights", actions: [], enabled: true, updated_at: daysAgo(3) }],
    consumer_automations: [{ id: "au-1", estate_id: "estate-1", home_id: "home-1", name: "Low battery alert", trigger: { type: "battery_low" }, actions: [], enabled: true, next_run_at: null, last_run_at: hoursAgo(9), last_run_status: "failed", updated_at: hoursAgo(9) }],
    consumer_automation_runs: [
      { id: "run-1", automation_id: "au-1", estate_id: "estate-1", home_id: "home-1", trigger_type: "battery_low", source: "system", status: "failed", started_at: hoursAgo(9), completed_at: hoursAgo(9), error_code: "SENSOR_TIMEOUT", error_message: "Sensor did not respond in time", created_at: hoursAgo(9) },
    ],
    oyi_conversation_threads: [],
    oyi_conversation_messages: [],
    ...overrides,
  };

  class Query {
    constructor(table) {
      this.table = table;
      this.filters = [];
      this.inFilters = [];
      this.orFilter = "";
      this.limitCount = null;
      this.updatePatch = null;
      this.countMode = false;
    }
    select(_columns, options = {}) {
      this.countMode = Boolean(options.count && options.head);
      return this;
    }
    eq(column, value) {
      this.filters.push({ column, value });
      return this;
    }
    neq(column, value) {
      this.filters.push({ column, op: "neq", value });
      return this;
    }
    gte(column, value) {
      this.filters.push({ column, op: "gte", value });
      return this;
    }
    lte(column, value) {
      this.filters.push({ column, op: "lte", value });
      return this;
    }
    in(column, values) {
      this.inFilters.push({ column, values: values.map(String) });
      return this;
    }
    or(value) {
      this.orFilter = String(value || "");
      return this;
    }
    order(column) {
      this.orderColumn = column;
      return this;
    }
    limit(value) {
      this.limitCount = Number(value || 0) || null;
      return this;
    }
    maybeSingle() {
      return this.then((result) => ({ data: Array.isArray(result.data) ? result.data[0] || null : result.data || null, error: result.error || null }));
    }
    single() {
      return this.maybeSingle();
    }
    insert(rows) {
      const inserted = (Array.isArray(rows) ? rows : [rows]).map((row) => ({ ...row }));
      if (!db[this.table]) db[this.table] = [];
      db[this.table].push(...inserted);
      return {
        select: () => ({ maybeSingle: async () => ({ data: inserted[0] || null, error: null }), single: async () => ({ data: inserted[0] || null, error: null }) }),
        then: (resolve) => Promise.resolve({ data: inserted, error: null }).then(resolve),
      };
    }
    upsert(row) {
      if (!db[this.table]) db[this.table] = [];
      const table = db[this.table];
      const idx = table.findIndex((item) => String(item.id) === String(row.id));
      if (idx >= 0) table[idx] = { ...table[idx], ...row };
      else table.push({ ...row });
      return Promise.resolve({ data: row, error: null });
    }
    update(patch) {
      this.updatePatch = patch;
      return this;
    }
    execute() {
      if (this.table === "__throw__") return { data: null, error: { message: "simulated failure" } };
      let rows = clone(db[this.table] || []);
      for (const filter of this.filters) {
        if (filter.op === "gte") rows = rows.filter((row) => String(row[filter.column] || "") >= String(filter.value));
        else if (filter.op === "lte") rows = rows.filter((row) => String(row[filter.column] || "") <= String(filter.value));
        else if (filter.op === "neq") rows = rows.filter((row) => String(row[filter.column] || "") !== String(filter.value));
        else rows = rows.filter((row) => String(row[filter.column] || "") === String(filter.value));
      }
      for (const filter of this.inFilters) rows = rows.filter((row) => filter.values.includes(String(row[filter.column])));
      if (this.orFilter && this.table === "wallet_transactions") {
        const home = this.orFilter.match(/home_id\.eq\.([^,]+)/)?.[1] || "";
        const walletIds = this.orFilter.match(/wallet_id\.in\.\(([^)]+)\)/)?.[1]?.split(",").map((item) => item.trim()) || [];
        rows = clone(db.wallet_transactions).filter((row) => String(row.home_id || "") === home || walletIds.includes(String(row.wallet_id || "")));
      }
      if (this.orderColumn) rows.sort((a, b) => String(b[this.orderColumn] || "").localeCompare(String(a[this.orderColumn] || "")));
      if (this.limitCount) rows = rows.slice(0, this.limitCount);
      if (this.countMode) return { data: null, count: rows.length, error: null };
      if (this.updatePatch) {
        const table = db[this.table];
        const ids = new Set(rows.map((row) => String(row.id)));
        for (let i = 0; i < table.length; i += 1) if (ids.has(String(table[i].id))) table[i] = { ...table[i], ...this.updatePatch };
        return { data: rows.map((row) => ({ ...row, ...this.updatePatch })), error: null };
      }
      if (this.table === "security_incidents_should_fail") return { data: null, error: { message: "simulated security failure" } };
      return { data: rows, error: null };
    }
    then(resolve, reject) {
      return Promise.resolve(this.execute()).then(resolve, reject);
    }
  }

  return {
    db,
    from(table) {
      if (!db[table]) db[table] = [];
      return new Query(table);
    },
  };
}

let fakeSupabase = createFakeSupabase();
supabaseModule.supabaseAdmin.from = (table) => fakeSupabase.from(table);

const registryModule = await import(path.join(root, "dist/oyi-core/capabilities/CapabilityRegistry.js"));
const readModules = await import(path.join(root, "dist/oyi-core/capabilities/ReadCapabilityModules.js"));
const orchestratorModule = await import(path.join(root, "dist/oyi-core/orchestration/ConversationOrchestrator.js"));
const aggregateContractModule = await import(path.join(root, "dist/oyi-core/domains/roomHome/aggregateContract.js"));
const roomTargetModule = await import(path.join(root, "dist/oyi-core/domains/roomHome/roomTargetResolution.js"));

for (const capability of readModules.buildPhaseBReadCapabilities()) registryModule.capabilityRegistry.register(capability);

const resident = { id: "resident-1", role: "resident", estate_id: "estate-1", home_id: "home-1", permissions: ["devices.read", "maintenance.read", "visitors.read", "security.read", "utilities.read", "wallet.read", "services.read", "community.read", "automations.read", "scenes.read", "homes.read"] };
const context = { actor_id: "resident-1", surface: "consumer", role: "resident", permissions: resident.permissions, estate_id: "estate-1", home_id: "home-1", module: "home", resolved_at: now.toISOString() };

async function run(prompt, threadId = null, page = null) {
  return orchestratorModule.conversationOrchestrator.run({
    actor: resident,
    oisContext: context,
    input: { message: prompt, surface: "consumer", estate_id: "estate-1", home_id: "home-1", thread_id: threadId || undefined, context: page ? {...context,...page} : context },
  });
}

async function check(name, fn) {
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    console.error(`FAIL ${name}`);
    throw error;
  }
}

// ---------- unit-level: aggregate contract ----------

check("overallStateFor: a real finding wins over a coverage gap", () => {
  const critical = aggregateContractModule.overallStateFor("critical", { requested: 3, answered: 2, empty: 0, degraded: 0, unavailable: 1 });
  assert.equal(critical, "critical");
  const partial = aggregateContractModule.overallStateFor("none", { requested: 3, answered: 2, empty: 0, degraded: 0, unavailable: 1 });
  assert.equal(partial, "partial");
  const stable = aggregateContractModule.overallStateFor("none", { requested: 3, answered: 3, empty: 0, degraded: 0, unavailable: 0 });
  assert.equal(stable, "stable");
});

check("dedupeAttentionItems collapses the same object, keeps distinct ones, keeps highest severity", () => {
  const items = [
    { domain: "devices", severity: "attention", summary: "a", object_ref: { object_type: "device", canonical_id: "dev-2", label: "Lamp", domain: "devices" }, dedup_key: "device:dev-2" },
    { domain: "security", severity: "critical", summary: "b", object_ref: { object_type: "device", canonical_id: "dev-2", label: "Lamp", domain: "security" }, dedup_key: "device:dev-2" },
    { domain: "maintenance", severity: "warning", summary: "c", object_ref: { object_type: "maintenance_request", canonical_id: "mr-1", label: "AC", domain: "maintenance" }, dedup_key: "maintenance_request:mr-1" },
  ];
  const deduped = aggregateContractModule.dedupeAttentionItems(items);
  assert.equal(deduped.length, 2, "same object_type:canonical_id must collapse to one");
  assert.equal(deduped[0].severity, "critical", "highest severity for the collapsed object must win, and sort first");
});

check("roomPhraseForIntelligence extracts room nouns from broad 'how is' questions the stricter device-command extractor misses", () => {
  assert.equal(roomTargetModule.roomPhraseForIntelligence("How is the living room?"), "living room");
  assert.equal(roomTargetModule.roomPhraseForIntelligence("Anything wrong in the kitchen?"), "kitchen");
  assert.equal(roomTargetModule.roomPhraseForIntelligence("How is my home?"), "", "must not misfire on a home-level question");
});

// ---------- end-to-end: Home Intelligence ----------

await check("home summary: attention item surfaced, not a device inventory dump, no wallet balance stated", async () => {
  const response = await run("How is my home?");
  assert.equal(response.execution.orchestrator_v2.capability_key, "home.summary.read");
  assert.doesNotMatch(response.answer, /\d+ devices? connected|\d+ devices? on record/i, "must not degrade into a device list — §17 regression guard");
  assert.match(response.answer, /AC not cooling|maintenance/i, "the open high-priority maintenance request must be the headline finding");
  assert.doesNotMatch(response.answer, /15,000|NGN 15/i, "must not state the wallet balance unnecessarily in a broad Home summary — §45");
  assert.equal(response.persistence_saved, true);
});

await check("plain-language home and Devices status use different read-only answers", async () => {
  for (const [prompt, page] of [
    ["What's happening here?", { route: "/ai", module: "ai" }],
    ["What’s happening in my home?", { route: "/devices", module: "ai" }],
  ]) {
    const reply = await run(prompt, null, page);
    assert.equal(reply.execution.orchestrator_v2.capability_key, "home.summary.read");
    assert.match(reply.answer, /AC not cooling|maintenance/i);
    assert.equal(reply.requiresConfirmation, false);
  }
  for (const prompt of ["What's happening here?", "Which devices are active?", "What devices are active"]) {
    const reply = await run(prompt, null, { route: "/devices", module: "ai" });
    assert.equal(reply.execution.orchestrator_v2.capability_key, "devices.availability.read");
    assert.match(reply.answer, /Switched on \(/);
    assert.match(reply.answer, /Online \(/);
    assert.doesNotMatch(reply.answer, /no enabled|confirmed offline from fresh evidence/i);
    assert.equal(reply.requiresConfirmation, false);
  }
});

await check("DT3 audit questions use grounded Home, maintenance and electricity reads", async () => {
  const { db } = fakeSupabase;
  const requests = db.maintenance_requests;
  const runs = db.consumer_automation_runs;
  try {
    db.maintenance_requests = [
      {...requests[0], title:"Electrical issues", category:"electricity", created_at:daysAgo(13), updated_at:daysAgo(13)},
      {...requests[0], id:"mr-closed", title:"Closed fixture", status:"closed"},
    ];
    db.consumer_automation_runs = [{...runs[0], started_at:daysAgo(2), completed_at:daysAgo(2), created_at:daysAgo(2)}];
    const page = {route:"/ai",module:"ai"};
    const checks = [
      ["What's happening here?", "home.summary.read", /Electrical issues/i],
      ["Which maintenance request is still open in this home?", "maintenance.requests.read", /Electrical issues \(open\)/i],
      ["What is the status of the electrical issue?", "maintenance.requests.read", /Electrical issues: open/i],
      ["Show me the electricity account status for this home", "utilities.active.read", /electricity account is active and linked/i],
      ["Show my electricity bills and dues.", "utilities.active.read", /can’t verify a current electricity bill or amount due/i],
    ];
    let lastThread = null;
    for (const [prompt,capability,expected] of checks) {
      const reply = await run(prompt, lastThread, page);
      lastThread = reply.thread_id;
      assert.equal(reply.execution.orchestrator_v2.capability_key, capability, prompt);
      assert.match(reply.answer, expected, prompt);
      assert.doesNotMatch(reply.answer, /Closed fixture|confirmed offline from fresh evidence/i, prompt);
      assert.equal(reply.requiresConfirmation, false);
      if (capability === "home.summary.read") {
        assert.match(reply.answer, /older records and may have changed/i);
        assert.doesNotMatch(reply.answer, /could not confirm current [^.]*\b(?:maintenance|automation)\b/i);
      }
    }
  } finally {
    db.maintenance_requests = requests;
    db.consumer_automation_runs = runs;
  }
});

await check("active devices distinguish fresh switch readings and connectivity, not stale or physical state", async () => {
  const { buildDeviceAvailabilityInventoryAnswer, tableBlockForContract } = await import("../dist/oyi-core/presentation/conversationAnswerPresentation.js");
  const { applyConsumerStatusQuestion } = await import("../dist/oyi-core/interpretation/consumerStatusQuestions.js");
  const { parseSemanticFrame } = await import("../dist/oyi-core/interpretation/SemanticFrameParser.js");
  const prompt = "Which devices are active?";
  const testFact = (label, truth_state, availability, operating_state) => ({fact_type:"device_availability", object:{label}, truth_state, value:{availability,operating_state}});
  const facts = [testFact("Desk lamp","confirmed","online",true),testFact("Hall outlet","confirmed","online",false),testFact("Stale pump","observed","online",true),testFact("Unknown AC","unavailable","unknown",null)];
  const contract = {surface:"consumer",intent:"device_availability_inventory",scope_mode:"home_scope",temporal_scope:{},target:{},evidence_requirements:{}};
  const answer = buildDeviceAvailabilityInventoryAnswer(facts, contract, prompt);
  assert.match(answer, /Switched on \(1\): Desk lamp/);
  assert.match(answer, /Online \(2\): Desk lamp, Hall outlet/);
  assert.match(answer, /can’t confirm connectivity for 2 devices/);
  assert.doesNotMatch(answer, /Stale pump|Unknown AC/);
  assert.match(answer, /doesn’t confirm that the appliance itself is running/);
  assert.equal(tableBlockForContract(contract, facts, {}, prompt), null);
  assert.match(buildDeviceAvailabilityInventoryAnswer([{fact_type:"device_inventory_unavailable"}],contract,prompt),/could not retrieve/i);
  const contextual = "What’s happening here?";
  assert.equal(applyConsumerStatusQuestion({message:contextual,surface:"consumer",context:{route:"/devices",device_id:"selected"}},parseSemanticFrame(contextual)).operation,parseSemanticFrame(contextual).operation);
  assert.equal(applyConsumerStatusQuestion({message:contextual,surface:"facility",context:{route:"/devices"}},parseSemanticFrame(contextual)).operation,parseSemanticFrame(contextual).operation);
  const compound = "Which devices are active, then turn the fan off";
  assert.equal(applyConsumerStatusQuestion({message:compound,surface:"consumer",context:{route:"/devices"}},parseSemanticFrame(compound)).mutationIntent,true);
});

await check("legacy maintenance assignee labels do not poison verified names or reveal stored text", async () => {
  const { loadMaintenanceRequestFacts } = await import("../dist/oyi-core/domains/maintenance/maintenanceEvidence.js");
  const { buildMaintenanceDetailAnswer } = await import("../dist/oyi-core/presentation/conversationAnswerPresentation.js");
  const operatorId = "3e473a9f-f13d-4ebe-b99f-9b070b1c6713";
  const db = fakeSupabase.db;
  const originalRequests = db.maintenance_requests, originalUsers = db.users, originalMembers = db.estate_memberships;
  try {
    db.maintenance_requests = [
      {...originalRequests[0], id: "legacy-assignee", title: "Legacy fan repair", assigned_to: "Unverified text label"},
      {...originalRequests[0], id: "verified-assignee", title: "Verified fan repair", assigned_to: operatorId},
    ];
    db.estate_memberships = [{estate_id:"estate-1",user_id:operatorId,status:"active",role:"maintenance_operator"}];
    db.users = [{id:operatorId,full_name:"Fixture Technician",account_status:"active"}];
    const contract={conversation_request_id:"legacy-assignee-test",temporal_scope:{mode:"current"},target:{}};
    const facts=await loadMaintenanceRequestFacts({surface:"consumer",message:"Maintenance status"}, context, contract);
    const legacy=facts.find(f=>f.object.canonical_id==="legacy-assignee");
    const verified=facts.find(f=>f.object.canonical_id==="verified-assignee");
    assert.equal(legacy.value.assigned_to,true);
    assert.equal(legacy.value.assigned_professional,null);
    assert.equal(legacy.value.assigned_professional_evidence_unavailable,true);
    assert.equal(verified.value.assigned_professional.display_name,"Fixture Technician");
    assert.doesNotMatch(JSON.stringify(facts),/Unverified text label/);
    assert.match(buildMaintenanceDetailAnswer([legacy],"Who is assigned?", "legacy-assignee"),/identity could not be verified/);
    assert.match(buildMaintenanceDetailAnswer([verified],"Who is assigned?", "verified-assignee"),/Fixture Technician/);
  } finally {
    db.maintenance_requests=originalRequests;db.users=originalUsers;db.estate_memberships=originalMembers;
  }
});

await check("home attention: explicit attention-only phrasing routes to home.attention.read", async () => {
  const response = await run("What needs my attention?");
  assert.equal(response.execution.orchestrator_v2.capability_key, "home.attention.read");
  assert.match(response.answer, /AC not cooling|maintenance/i);
});

await check("home partial coverage: a contributor exception is isolated, not a total failure", async () => {
  const originalFrom = fakeSupabase.from.bind(fakeSupabase);
  fakeSupabase.from = (table) => {
    if (table === "facility_incidents") throw new Error("simulated security contributor crash");
    return originalFrom(table);
  };
  try {
    const response = await run("How is my home?");
    assert.notEqual(response.answer, undefined);
    assert.doesNotMatch(response.answer, /couldn't reach Oyi|could not reach Oyi/i, "one contributor failing must not collapse to a generic failure");
    const gap = response.answer.match(/I could not confirm current ([^.]+) data\./i);
    assert.ok(gap, "the coverage gap must be stated honestly, not silently dropped");
    assert.ok(gap[1].split(",").map(domain=>domain.trim().toLowerCase()).includes("security"), "security must remain explicitly named even when other domains are stale");
  } finally {
    fakeSupabase.from = originalFrom;
  }
});

// ---------- end-to-end: Room Intelligence ----------

await check("room status: living room surfaces its own maintenance issue and offline device, not home-wide data", async () => {
  const response = await run("How is the living room?");
  assert.equal(response.execution.orchestrator_v2.capability_key, "room.status.read");
  assert.match(response.answer, /AC not cooling|maintenance/i);
  assert.doesNotMatch(response.answer, /Kitchen Socket/i, "kitchen's device must not appear in the living room's answer");
});

await check("room not found: a truthful failure, not a silent fallback to home-wide data", async () => {
  const response = await run("How is the garage?");
  assert.match(response.answer, /could not find a room called "garage"/i);
});

await check("room with no relevant maintenance: kitchen is calm, no fabricated issues", async () => {
  const response = await run("Anything wrong in the kitchen?");
  assert.equal(response.execution.orchestrator_v2.capability_key, "room.attention.read");
  assert.doesNotMatch(response.answer, /AC not cooling/i, "the living room's maintenance issue must not leak into the kitchen's answer");
});

// ---------- cross-domain follow-up / drill-down (reuses Programme 1) ----------

await check("cross-domain drill-down: home summary -> automation detail -> why -> maintenance detail, all via Programme 1 follow-up", async () => {
  const homeResponse = await run("How is my home?");
  const threadId = homeResponse.thread_id;
  assert.ok(threadId);

  const threadRow = fakeSupabase.db.oyi_conversation_threads.find((row) => row.id === threadId);
  assert.ok(threadRow.metadata.result_sets.maintenance, "maintenance must have its own per-domain result set from the multi-domain home turn");
  assert.ok(threadRow.metadata.result_sets.automations, "automations must have its own per-domain result set from the same turn");

  const automationResponse = await run("Tell me about the automation.", threadId);
  assert.equal(automationResponse.execution.orchestrator_v2.followup.reference_type, "pronoun");
  assert.equal(automationResponse.execution.orchestrator_v2.followup.source_domain, "automations");

  const whyResponse = await run("Why did it fail?", threadId);
  assert.match(whyResponse.answer, /SENSOR_TIMEOUT|Sensor did not respond/i);

  const maintenanceResponse = await run("What about the maintenance issue?", threadId);
  assert.equal(maintenanceResponse.execution.orchestrator_v2.followup.source_domain, "maintenance");
  assert.match(maintenanceResponse.answer, /open/i);
});

// ---------- Home <-> Room continuity ----------

await check("home -> room -> home: each answer is scoped correctly and both stay in one thread", async () => {
  const homeResponse = await run("How is my home?");
  const threadId = homeResponse.thread_id;

  const roomResponse = await run("How is the living room?", threadId);
  assert.equal(roomResponse.execution.orchestrator_v2.capability_key, "room.status.read");

  const backToHome = await run("What needs my attention?", threadId);
  assert.equal(backToHome.execution.orchestrator_v2.capability_key, "home.attention.read");
  assert.equal(backToHome.thread_id, threadId, "must stay in the same canonical thread throughout");
});

// ---------- reload continuity ----------

await check("reload continuity: the maintenance result set from a home summary survives and resolves after a simulated reload", async () => {
  const homeResponse = await run("How is my home?");
  const threadId = homeResponse.thread_id;
  // Simulate a Consumer reload: nothing is held in memory, the next turn
  // only carries the thread_id, exactly like run() already does — the
  // assertion is that persisted metadata (not frontend state) drives this.
  const maintenanceResponse = await run("What about the maintenance issue?", threadId);
  assert.equal(maintenanceResponse.execution.orchestrator_v2.followup.source_domain, "maintenance");
  assert.match(maintenanceResponse.answer, /open/i);
});


await check("maintenance named subject switches across records with fresh scoped evidence", async () => {
  const base={...fakeSupabase.db.maintenance_requests[0],room_id:null,category:"electrical",priority:"medium"};
  fakeSupabase.db.maintenance_requests.push({...base,id:"mr-light",title:"a faulty bathroom light",status:"assigned"},{...base,id:"mr-fan",title:"The bathroom extractor fan has stopped working",status:"open"},{...base,id:"mr-other",home_id:"other-home",title:"garage roof leak",status:"open"});
  try{
    const first=await run("What is the current status of my faulty bathroom light maintenance request?");
    assert.match(first.answer,/faulty bathroom light: assigned/i);
    const thread=first.thread_id;
    const next=await run("What about the bathroom extractor fan?",thread);
    assert.match(next.answer,/bathroom extractor fan has stopped working: open/i);
    assert.doesNotMatch(next.answer,/faulty bathroom light/i);
    const row=fakeSupabase.db.oyi_conversation_threads.find(r=>r.id===thread);
    assert.equal(row.metadata.result_sets.maintenance.selected_object_ref.canonical_id,"mr-fan");
    const follow=await run("When is the technician coming?",thread);
    assert.match(follow.answer,/bathroom extractor fan/i);
    assert.match(follow.answer,/No verified visit window/i);
    const back=await run("What about my bathroom light again?",thread);
    assert.match(back.answer,/faulty bathroom light: assigned/i);
    assert.doesNotMatch(back.answer,/extractor fan/i);
    assert.equal(fakeSupabase.db.oyi_conversation_threads.find(r=>r.id===thread).metadata.result_sets.maintenance.selected_object_ref.canonical_id,"mr-light");
    const backFollow=await run("When is the technician coming?",thread);
    assert.match(backFollow.answer,/bathroom light/i);
    assert.match(backFollow.answer,/No verified visit window/i);
    const explicitDevice=await run("Is my bathroom light on?",thread);
    assert.notEqual(explicitDevice.capability_key,"maintenance.requests.read");
    assert.doesNotMatch(explicitDevice.answer,/faulty bathroom light: assigned/i);
    const unknown=await run("What about the garage roof leak?",thread);
    assert.doesNotMatch(unknown.answer,/garage roof leak: open/i);
    const home=await run("How is the living room?",thread);
    assert.equal(home.execution.orchestrator_v2.capability_key,"room.status.read");
  }finally{fakeSupabase.db.maintenance_requests=fakeSupabase.db.maintenance_requests.filter(r=>!["mr-light","mr-fan","mr-other"].includes(r.id));}
});
await check("Home timed power request cannot return an immediate approval or save a rule", async () => {
  const before = JSON.stringify(fakeSupabase.db.consumer_automations);
  const baseline = await run("How is my home?");
  for (const prompt of [
    "Create a daily automation to turn off the Room 2 Ac switch at 6:30 a.m. Africa/Lagos time. Schedule it only; do not turn it off now.",
    "Turn on the Room 2 Ac switch every day at 10 p.m. Africa/Lagos",
  ]) {
    const reply = await run(prompt, baseline.thread_id);
    assert.match(reply.answer, /Nothing was saved or switched|not authori[sz]ed|permission could not be verified/i);
    assert.doesNotMatch(reply.answer, /Shall I turn|Confirm action/);
    assert.equal(reply.execution?.status, "read_only");
    assert.equal(JSON.stringify(fakeSupabase.db.consumer_automations), before);
  }
});
console.log("oyi-programme2-room-home-intelligence-smoke passed");

// Current-state coverage cannot silently treat stale evidence as verified.
{
 const {coverageFromContributors,overallStateFor,coverageGapClause}=await import("./../dist/oyi-core/domains/roomHome/aggregateContract.js");
 const {buildAggregateSummary}=await import("./../dist/oyi-core/domains/roomHome/roomHomeAnswers.js");
 const stale={domain:"devices",status:"stale",attention_items:[]};
 const unavailable={domain:"security",status:"unavailable",attention_items:[]};
 const coverage=coverageFromContributors([stale,unavailable]);
 assert.equal(coverage.answered,0);
 assert.equal(coverage.degraded,1);
 assert.equal(overallStateFor("none",coverage),"partial");
 assert.match(coverageGapClause([stale]),/device/);
 const result={scope_type:"home",scope_ref:{label:"home"},status:"unavailable",overall_state:"partial",attention_items:[],contributors:[stale,unavailable]};
 assert.match(buildAggregateSummary(result),/cannot establish the current condition/);
 assert.doesNotMatch(buildAggregateSummary(result),/stable|normal|no issues/i);
 assert.equal(overallStateFor("critical",coverage),"critical");
 console.log("PASS stale and unavailable cross-module coverage truth");
}

process.exit(0);
