import test from "node:test";
import assert from "node:assert/strict";
import { InternalCallPilot, getPilotPair, getPilotDeadline } from "../dist/services/internalCalls/internalCallPilot.js";

const id = n => `d56bc86d-8a19-401f-a5a1-${String(n).padStart(12, "0")}`;
const pair = { estateId: id(1), homeId: id(2), facilityActorId: id(3), residentActorId: id(4) };
const req = { homeId: pair.homeId, residentId: pair.residentActorId };
const ice = { iceServers: [{ urls: "stun:example.invalid" }], iceTransportPolicy: "all" };
const offer = { type: "offer", sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n" };
const answer = { ...offer, type: "answer" };
function fixture(overrides = {}) {
  const events = [];
  let allowed = true;
  const service = new InternalCallPilot({
    pair, eligible: async () => allowed, iceConfig: async () => ice,
    publish: (socket, event, body) => events.push({ socket, event, body }),
    retryMs: 0, ...overrides,
  });
  const send = (actor, socket, event, body = {}, connected) => service.dispatch(actor, socket, event, body, connected);
  const desk = (event, body) => send(pair.facilityActorId, "desk", event, body);
  const phone = (event, body) => send(pair.residentActorId, "phone", event, body);
  async function ready() {
    assert.deepEqual(await desk("register", { surface: "facility" }), { ok: true });
    assert.deepEqual(await phone("register", { surface: "consumer", homeId: pair.homeId }), { ok: true });
  }
  return { service, events, desk, phone, send, ready, revoke: () => { allowed = false; } };
}
test("off by default; requires one complete, distinct pair", () => {
  assert.equal(getPilotPair({}), null);
  assert.equal(getPilotPair({ OYI_INTERNAL_CALL_PILOT_ENABLED: "true", OYI_INTERNAL_CALL_PILOT_PAIR: "bad" }), null);
  const enabled = data => ({ OYI_INTERNAL_CALL_PILOT_ENABLED: "true", OYI_INTERNAL_CALL_PILOT_PAIR: JSON.stringify(data) });
  assert.equal(getPilotPair(enabled({ ...pair, residentActorId: pair.facilityActorId })), null);
  assert.deepEqual(getPilotPair(enabled(pair)), pair);
});
test("only the configured operator and active home resident can arm one socket each", async () => {
  const f = fixture();
  assert.equal((await f.send(id(7), "stranger", "register", { surface: "facility" })).error, "not_available");
  assert.equal((await f.phone("register", { surface: "consumer", homeId: id(8) })).error, "not_available");
  assert.equal((await f.phone("register", { surface: "facility" })).error, "not_available");
  await f.ready();
  assert.equal((await f.send(pair.residentActorId, "tablet", "register", { surface: "consumer", homeId: pair.homeId })).error, "test_session_already_enabled");
});
test("no ring if phone unarmed, wrong home/recipient, or reverse initiation", async () => {
  const f = fixture();
  await f.desk("register", { surface: "facility" });
  assert.equal((await f.desk("start", req)).error, "resident_not_ready");
  await f.phone("register", { surface: "consumer", homeId: pair.homeId });
  assert.equal((await f.desk("start", { ...req, residentId: id(9) })).error, "not_available");
  assert.equal((await f.desk("start", { ...req, homeId: id(9) })).error, "not_available");
  assert.equal((await f.phone("start", req)).error, "thread_not_available");
  assert.deepEqual(f.events, []);
});
test("ring only to armed phone; only that phone accepts; audio negotiation is private and ordered", async () => {
  const f = fixture();
  await f.ready();
  const { callId } = await f.desk("start", req);
  assert.ok(callId);
  assert.deepEqual(f.events.map(row => [row.socket, row.event]), [["phone", "internal-call:incoming"]]);
  assert.equal((await f.desk("signal", { callId, kind: "offer", data: offer })).error, "call_not_accepted");
  assert.equal((await f.desk("accept", { callId })).error, "call_unavailable");
  assert.equal((await f.send(pair.residentActorId, "tablet", "accept", { callId })).error, "not_registered");
  assert.equal((await f.phone("accept", { callId })).ok, true);
  assert.equal(f.events[1].body.state, "accepted");
  assert.deepEqual(f.events[1].body.ice, ice);
  assert.equal((await f.phone("signal", { callId, kind: "answer", data: answer })).error, "invalid_signal_order");
  assert.equal((await f.desk("signal", { callId, kind: "offer", data: { ...offer, sdp: offer.sdp + "m=video 9 UDP 97\r\n" } })).error, "invalid_signal");
  assert.equal((await f.desk("signal", { callId, kind: "offer", data: { ...offer, peer: "unrelated" } })).ok, true);
  assert.deepEqual(f.events.at(-1), { socket: "phone", event: "internal-call:signal", body: { callId, kind: "offer", data: offer } });
  assert.equal((await f.phone("signal", { callId, kind: "answer", data: answer })).ok, true);
  assert.equal(f.events.at(-1).socket, "desk");
  const candidate = { candidate: "candidate:1 1 udp 2122260223 192.0.2.5 33333 typ host", sdpMid: "0", sdpMLineIndex: 0 };
  assert.equal((await f.phone("signal", { callId, kind: "ice", data: candidate })).ok, true);
  assert.equal((await f.phone("signal", { callId, kind: "ice", data: { ...candidate, sdpMLineIndex: 1 } })).error, "invalid_signal");
  assert.equal((await f.desk("hangup", { callId })).ok, true);
  assert.equal(f.events.at(-1).body.reason, "hangup");
  assert.equal((await f.phone("accept", { callId })).error, "call_unavailable");
});
test("revocation during ring blocks acceptance and never gives out ICE", async () => {
  const f = fixture();
  await f.ready();
  const { callId } = await f.desk("start", req);
  f.revoke();
  assert.equal((await f.phone("accept", { callId })).error, "not_available");
  assert.equal(f.events.at(-1).body.reason, "no_longer_authorized");
  assert.ok(f.events.every(row => !row.body.ice));
});
test("disconnect ends both sides and permits only a fresh opt-in", async () => {
  const f = fixture();
  await f.ready();
  await f.desk("start", req);
  f.service.disconnect("phone");
  assert.deepEqual(f.events.filter(row => row.body.reason === "disconnected").map(row => row.socket), ["desk", "phone"]);
  assert.equal((await f.desk("start", req)).error, "resident_not_ready");
});
test("only one simultaneous ring and nobody can enter after expiration", async () => {
  const f = fixture({ ringMs: 12 });
  await f.ready();
  const results = await Promise.all([f.desk("start", req), f.desk("start", req)]);
  assert.equal(results.filter(x => x.ok).length, 1);
  const { callId } = results.find(x => x.ok);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(f.events.at(-1).body.reason, "unanswered");
  assert.equal((await f.phone("accept", { callId })).error, "call_unavailable");
});
test("socket that disconnects while checking membership cannot reserve a role", async () => {
  const f = fixture();
  let connected = true;
  const closing = f.send(pair.residentActorId, "closing", "register", { surface:"consumer", homeId:pair.homeId }, () => connected);
  connected = false;
  assert.equal((await closing).error, "not_available");
  await f.ready();
});

test("consumer can disarm while authorization is still pending", async () => {
  const f = fixture();
  const pending = f.phone("register", { surface:"consumer", homeId:pair.homeId });
  assert.equal((await f.phone("unregister")).ok, true);
  assert.equal((await pending).error, "not_available");
  await f.desk("register", { surface:"facility" });
  assert.equal((await f.desk("start", req)).error, "resident_not_ready");
  await f.ready();
});

test("live pilot requires a UTC end time within four hours and will not arm after it", async () => {
  const now = Date.parse("2026-12-18T14:30:00Z");
  assert.equal(getPilotDeadline({}, now), null);
  assert.equal(getPilotDeadline({ OYI_INTERNAL_CALL_PILOT_EXPIRES_AT:"2026-12-18T14:30:00Z" }, now), null);
  assert.equal(getPilotDeadline({ OYI_INTERNAL_CALL_PILOT_EXPIRES_AT:"2026-12-18T18:31:00Z" }, now), null);
  assert.equal(getPilotDeadline({ OYI_INTERNAL_CALL_PILOT_EXPIRES_AT:"2026-12-18T16:30:00.000Z" }, now), now + 7200000);
  const expired = fixture({ deadline: Date.now() - 1 });
  assert.equal((await expired.desk("register",{surface:"facility"})).error,"not_available");
});

test("shared direct-thread matching rejects archive, global and cross-home or estate scope", async () => {
  const { matchingPilotThread, matchingPilotThreadMembers, pilotThreadId } = await import("../dist/services/internalCalls/internalCallThreadScope.js");
  const row = { id: id(10), estate_id: pair.estateId, home_id: pair.homeId, user_a_id: pair.residentActorId, user_b_id: pair.facilityActorId, kind: "direct", is_archived: false };
  assert.equal(matchingPilotThread(row, pair), true);
  for (const invalid of [
    { home_id: null }, { home_id: id(11) }, { estate_id: id(12) }, { user_a_id: id(13) }, { user_b_id: pair.residentActorId },
    { kind: "group" }, { is_archived: true }, { is_archived: null }, { id: "not-a-uuid" },
  ]) assert.equal(matchingPilotThread({ ...row, ...invalid }, pair), false);
  const members = [pair.residentActorId, pair.facilityActorId].map(user_id => ({ user_id }));
  assert.equal(matchingPilotThreadMembers(members, pair), true);
  assert.equal(matchingPilotThreadMembers(members.slice(0, 1), pair), false);
  assert.equal(matchingPilotThreadMembers([...members, { user_id: id(14) }], pair), false);
  assert.equal(matchingPilotThreadMembers([{ user_id: pair.residentActorId }, { user_id: pair.residentActorId }], pair), false);
  assert.equal(pilotThreadId(id(10).toUpperCase()), id(10));
});

test("an explicit call thread fails closed and its verified id is shared only with the two pilot sockets", async () => {
  const threadId = id(20);
  const checked = [];
  const f = fixture({ verifyThread: async (verifiedPair, thread) => {
    assert.deepEqual(verifiedPair, pair);
    checked.push(thread);
    return thread === threadId;
  } });
  await f.ready();
  assert.equal((await f.desk("start", { ...req, threadId: id(21) })).error, "thread_not_available");
  assert.equal((await f.desk("start", { ...req, threadId: null })).error, "thread_not_available");
  assert.equal((await f.desk("start", { ...req, threadId: "wrong" })).error, "thread_not_available");
  assert.deepEqual(f.events, []);
  const started = await f.desk("start", { ...req, threadId: threadId.toUpperCase() });
  assert.equal(started.threadId, threadId);
  assert.deepEqual(f.events.map(({socket, event, body}) => [socket,event,body.threadId]), [
    ["phone", "internal-call:incoming", threadId],
  ]);
  assert.equal((await f.phone("accept", { callId: started.callId })).ok, true);
  assert.deepEqual(checked, [id(21), threadId, threadId, threadId]);
  assert.ok(f.events.every(({socket,body}) => ["phone","desk"].includes(socket) && body.threadId === threadId));
  await f.desk("signal", { callId: started.callId, kind: "offer", data: offer });
  assert.deepEqual(f.events.at(-1), { socket: "phone", event: "internal-call:signal", body: { callId: started.callId, threadId, kind: "offer", data: offer } });
  await f.desk("hangup", { callId: started.callId });
  assert.ok(f.events.slice(-2).every(({body}) => body.threadId === threadId && body.state === "ended"));
});

test("Facility Buildings origin without a thread stays unbound; no guessed or unsolicited history association", async () => {
  const f = fixture({ verifyThread: () => { throw new Error("must not guess a thread"); } });
  await f.ready();
  const started = await f.desk("start", req);
  assert.ok(started.callId);
  assert.equal("threadId" in started, false);
  assert.equal("threadId" in f.events[0].body, false);
  await f.desk("hangup", { callId: started.callId });
  assert.ok(f.events.every(({body}) => !("threadId" in body)));
});

test("a thread revoked while ringing or while ICE is fetched cannot be accepted", async () => {
  for (const revokeDuringIce of [false,true]) {
    let valid = true;
    let iceCalls = 0;
    const f = fixture({
      verifyThread: async () => valid,
      iceConfig: async () => { iceCalls += 1; if (revokeDuringIce) valid = false; return ice; },
    });
    await f.ready();
    const started = await f.desk("start", { ...req, threadId: id(30) });
    if (!revokeDuringIce) valid = false;
    assert.equal((await f.phone("accept", { callId: started.callId })).error, "thread_not_available");
    assert.equal(iceCalls, revokeDuringIce ? 1 : 0);
    assert.ok(!f.events.some(({body}) => body.state === "accepted" || "ice" in body));
    assert.ok(f.events.slice(-2).every(({body}) => body.state === "ended" && body.reason === "thread_not_available"));
  }
});

test("missed history from a uniquely resolved shortcut; terminal writes are exact and one-shot", async () => {
  const records = [];
  const f = fixture({
    ringMs: 16,
    resolveThread: async () => id(50),
    persistHistory: async (scope, row) => { records.push({ scope, row }); return true; },
  });
  await f.ready();
  const started = await f.desk("start", req);
  assert.equal(started.threadId, id(50));
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(records.length, 1);
  assert.deepEqual(records[0].scope, pair);
  assert.deepEqual(records[0].row, { callId: started.callId, threadId: id(50), callerId: pair.facilityActorId, outcome: "missed", endedAt: records[0].row.endedAt });
  assert.ok(Number.isFinite(Date.parse(records[0].row.endedAt)));
  assert.deepEqual(f.events.filter(x => x.event === "internal-call:history").map(x => x.socket).sort(), ["desk", "phone"]);
  assert.equal((await f.desk("hangup", { callId: started.callId })).ok, false);
  assert.equal(records.length, 1);
});

test("cancelled, declined, accepted and interrupted are distinct; a rejected history write is not broadcast", async () => {
  for (const [outcome, finish] of [
    ["cancelled", (f, callId) => f.desk("hangup", { callId })],
    ["declined", (f, callId) => f.phone("decline", { callId })],
    ["accepted", async (f, callId) => { await f.phone("accept", { callId }); await f.desk("hangup", { callId }); }],
    ["interrupted", f => f.service.disconnect("phone")],
  ]) {
    const rows = [];
    const f = fixture({ verifyThread: async () => true, persistHistory: async (_, row) => {
      rows.push(row);
      if (outcome === "interrupted") throw new Error("offline store");
      return false;
    } });
    await f.ready();
    const { callId } = await f.desk("start", { ...req, threadId: id(50) });
    await finish(f, callId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].outcome, outcome);
    assert.equal(f.events.filter(x => x.event === "internal-call:history").length, 0);
  }
});

test("no missed history without an armed resident, and no guessed history without canonical thread", async () => {
  const f = fixture({ resolveThread: async () => null, persistHistory: async () => { assert.fail("no canonical history"); } });
  await f.desk("register", { surface: "facility" });
  assert.equal((await f.desk("start", req)).error, "resident_not_ready");
  await f.phone("register", { surface: "consumer", homeId: pair.homeId });
  const result = await f.desk("start", req);
  assert.equal(result.threadId, undefined);
  assert.equal((await f.desk("hangup", { callId: result.callId })).ok, true);
});

test("resident can only ring the Facility socket armed in the same exact thread; reverse SDP is role-ordered", async () => {
  const threadId = id(50), history = [];
  const f = fixture({ verifyThread: async (_, id) => id === threadId, persistHistory: async (_, row) => { history.push(row); return true; } });
  await f.ready();
  assert.equal((await f.phone("start", {...req, threadId: id(90)})).error, "thread_not_available");
  assert.equal((await f.phone("start", {...req, threadId})).error, "facility_not_ready");
  assert.equal((await f.desk("register", {surface:"facility", homeId:id(90), threadId})).error, "thread_not_available");
  assert.equal((await f.desk("register", {surface:"facility", homeId:pair.homeId, threadId})).ok, true);
  const {callId} = await f.phone("start", {...req, threadId});
  assert.deepEqual(f.events.map(x=>[x.socket,x.event,x.body.callerId]), [["desk","internal-call:incoming",pair.residentActorId]]);
  assert.equal((await f.phone("accept", {callId})).error, "call_unavailable");
  assert.equal((await f.desk("start", {...req, threadId})).error, "call_in_progress");
  assert.equal((await f.desk("accept", {callId})).ok, true);
  assert.equal((await f.desk("signal", {callId,kind:"offer",data:offer})).error, "invalid_signal_order");
  assert.equal((await f.phone("signal", {callId,kind:"offer",data:offer})).ok, true);
  assert.equal((await f.phone("signal", {callId,kind:"answer",data:answer})).error, "invalid_signal_order");
  assert.equal((await f.desk("signal", {callId,kind:"answer",data:answer})).ok, true);
  assert.equal((await f.desk("hangup", {callId})).ok, true);
  assert.equal(history.length,1);
  assert.deepEqual([history[0].callerId,history[0].threadId,history[0].outcome], [pair.residentActorId,threadId,"accepted"]);
});

test("reverse ring timeout and cancel preserve actual caller and do not broaden recipients", async () => {
  const threadId = id(50), history = [];
  const f = fixture({ringMs:16, verifyThread: async (_, id) => id === threadId, persistHistory: async (_, row) => { history.push(row); return true; }});
  await f.desk("register", {surface:"facility",homeId:pair.homeId,threadId});
  await f.phone("register", {surface:"consumer",homeId:pair.homeId});
  await f.phone("start", {...req,threadId});
  await new Promise(resolve=>setTimeout(resolve,75));
  const {callId} = await f.phone("start", {...req,threadId});
  await f.phone("hangup", {callId});
  assert.deepEqual(history.map(row=>[row.callerId,row.outcome]), [[pair.residentActorId,"missed"],[pair.residentActorId,"cancelled"]]);
  assert.ok(f.events.every(x=>["desk","phone"].includes(x.socket)));
});
