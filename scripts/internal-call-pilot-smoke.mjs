import test from "node:test";
import { pilotCommandLog, pilotStateLog } from "../dist/services/internalCalls/internalCallTelemetry.js";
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
  assert.equal((await f.phone("start", req)).error, "not_available");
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

test("operational diagnostics report only allowlisted stage and reason", () => {
  assert.deepEqual(pilotCommandLog("start","facility",{ok:false,error:"resident_not_ready"}), {stage:"start", surface:"facility",result:"unavailable",reason:"resident_not_ready"});
  assert.equal(pilotCommandLog("signal","consumer",{ok:true}),null);
  assert.deepEqual(pilotStateLog("internal-call:state",{state:"ended",reason:"disconnected",callId:"not logged",homeId:"not logged",ice:{}}),{stage:"ended",result:"closed",reason:"disconnected"});
  assert.equal(pilotStateLog("internal-call:signal",{sdp:"not logged"}),null);
  assert.equal(pilotStateLog("internal-call:state",{state:"ended",reason:"arbitrary contact data"})?.reason,"other");
});
