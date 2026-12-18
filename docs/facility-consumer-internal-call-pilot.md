# Facility → Consumer foreground audio pilot

This is not the telephony dial-out, Office voice, AI assistant, community broadcast, or notification runtime. It does not create a DM, phone the resident's number, record audio, spend on a phone call, or notify other residents. The public UI stays disabled. Both test users explicitly arm one device/socket and the resident must accept before SDP/ICE signaling.

## Staging setup

- Run one backend process using a test estate. No Redis room or DB migration required for this deliberately transient pilot. A restart/disconnect ends the call. Session state is discarded; no SDP/ICE/call history is persisted or logged.
- Set `OYI_INTERNAL_CALL_PILOT_ENABLED=true` and set `OYI_INTERNAL_CALL_PILOT_PAIR` to a JSON object with UUID strings `estateId`, `homeId`, `facilityActorId`, `residentActorId`. Set `OYI_INTERNAL_CALL_PILOT_EXPIRES_AT` to a UTC ISO timestamp ending in Z, within the next four hours; an expired or missing value leaves the pilot off. Do not use the same account twice. The operator must be an active estate admin/facility manager in that estate and not an active member of the target home. The resident must be an active member of the same estate and target home. The exact pair is rechecked at arm, ring, accept and offer/answer.
- Deploy both pilot client builds against the same staging backend with `NEXT_PUBLIC_OYI_INTERNAL_CALL_PILOT=true` on each frontend. For the physical iPhone, install a Capacitor build with the new UI; the previous installed bundle cannot receive these events. Both clients must deliberately register while open. Keep the phone foreground/unlocked for the first test. Secure HTTPS/WSS and microphone permission are required.
- For separate networks, verify the configured ICE relay and use short-lived TURN credentials where possible. The current ICE helper may fall back to STUN only; a call that connects on the same Wi-Fi does not validate background, lock-screen, or mobile-network delivery. App-to-app lock-screen ringing requires a separate native PushKit/CallKit pass and appropriate APNs entitlements.

## Contract (ack callback required)

- `internal-call:register` { surface: "facility" } or { surface: "consumer", homeId }
- `internal-call:unregister` {}
- Facility `internal-call:start` { homeId, residentId } → { ok, callId, expiresAt }; target phone receives `internal-call:incoming` { callId, homeId, expiresAt }
- Consumer `internal-call:accept` / `internal-call:decline` { callId }; either `internal-call:hangup` { callId }
- Both receive `internal-call:state` { callId, homeId, state: "accepted" | "ended", reason?, ice?, expiresAt? }. Acceptance is not proof of a media connection; clients show Connected only after WebRTC connects.
- Relay `internal-call:signal` { callId, kind: "offer" | "answer" | "ice", data }. Caller offers, callee answers. Buffer local candidates until the corresponding local description has been acknowledged. Only audio SDP, bounded candidates, exact participant sockets and a live accepted call. 30 seconds to answer; five-minute limit.
- Failure shape: { ok: false, error }. Do not start media on an error; only the target socket receives an incoming invite. Do not send pilot traffic to generic user or estate rooms.

## Acceptance

First validate with fixed fixtures: `npm run build && node --test scripts/internal-call-pilot-smoke.mjs`. In staging with both agreed test identities, press Call once; verify a ring on the foreground iPhone, Accept, confirm two-way audio, then hang up and ensure microphone indicators stop on both. Repeat for decline and missed ring. Never infer success from an ack or ring alone. Check a different account/estate cannot arm or join. Do not enable wider rollout or test against non-test residents.

## Native calling and the Messages timeline

- Keep the first acceptance test foreground-only. Verify actual voice in both directions, end the call from each side, and retest after the receiver changes apps and comes back. The status-only pilot diagnostics record known transition/error codes, not names, addresses, identifiers, SDP, ICE or media. Do not infer connected audio from invitation acceptance.
- Native iPhone ringing is a separate release: register per-device PushKit tokens with authenticated, revocable sessions; deliver short-lived APNs VoIP pushes to the verified recipient only; report the call through CallKit. Deduplicate invite UUIDs and resolve accept/decline through the existing server actor and call. CallKit manages the system answer/decline screen, while the in-app controls reflect the actual WebRTC connection. Wire speaker routing through AVAudioSession and show route state only after iOS confirms it. Never imitate a working speaker button or claim lock-screen test coverage from a foreground call.
- Add call actions to the canonical authorized home DM: bind to the thread's own home, estate, and active two-member pair, not a participant's legacy default home. Leave calls without verified thread scope out of the timeline. For durable cross-device history, prefer a separate server-authored call event projection keyed by call/thread/estate/home. One idempotent terminal event, reauthorize reading on every API access, no public client writer or general operational broadcast. Mark a call as declined, unanswered, cancelled, failed, or ended; only display media-connected duration after both clients have confirmed their transport was connected. Do not store phone numbers, call audio, transcripts, SDP, ICE, provider credentials or chat contents. Recordings and video remain out of scope for the audio pilot.
- Official iOS integration reference: https://developer.apple.com/documentation/callkit/making-and-receiving-voip-calls
