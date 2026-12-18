import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { requireStandardVoiceRelay } = require("../dist/services/internalCalls/standardVoiceRelay.js");
const sharedDefault = {
  iceTransportPolicy: "all",
  iceServers: [
    { urls: "stun:stun.example.test" },
    { urls: ["stun:relay.example.test", "turn:relay.example.test:3478", "turns:relay.example.test:443?transport=tcp"], username: "temporary", credential: "fixture" },
    { urls: "turn:unauthenticated.example.test", username: "temporary" },
  ],
};
assert.deepEqual(requireStandardVoiceRelay(sharedDefault), {
  iceTransportPolicy: "relay",
  iceServers: [{ urls: ["turn:relay.example.test:3478", "turns:relay.example.test:443?transport=tcp"], username: "temporary", credential: "fixture" }],
});
assert.equal(sharedDefault.iceTransportPolicy, "all");
assert.equal(sharedDefault.iceServers.length, 3);
assert.throws(() => requireStandardVoiceRelay({iceServers: [sharedDefault.iceServers[0], sharedDefault.iceServers[2]]}), /standard_voice_relay_unavailable/);
assert.throws(() => requireStandardVoiceRelay({iceServers: []}), /standard_voice_relay_unavailable/);
console.log("PASS: standard native relay contract; STUN-only and unauthenticated TURN fail closed; shared defaults unchanged.");
