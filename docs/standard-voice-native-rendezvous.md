# iPhone native incoming voice: sandbox foundation

The existing `/push/register` and `PushNotificationService` are ordinary
notification surfaces. They store generic device tokens and send APNs `alert`
traffic for a bundle, not a `.voip` topic. Do not repurpose those tokens,
user-wide fanout, token-only removal, or token-prefix diagnostic logs for voice.

## Narrow contract (no route or sender registered)

- Disabled unless standard voice is already enabled with its single-instance
  guard, a live exact two-account canary, and a separate
  `OYI_NATIVE_VOIP_SANDBOX_ENABLED=true` opt-in. Available to one verified
  native test installation only. Do not set these flags for this draft.
- Production ingress must derive actor, session generation, installation and
  sandbox proof from a signed device-bound Consumer session. They are not
  trustworthy request-body fields. Existing application JWT/native-origin
  checks alone do not prove installation. Use an issuer-bound installation
  key/challenge; attest where supported; fail closed for missing proof and
  verify current authorization on every operation. Logout, revoked sessions,
  credentials/push-token rotation and APNs invalidation invalidate the exact
  binding. Do not implement token-only registration/removal or echo/log tokens.
- Facility caller already authorized in exact scope must reserve a live,
  dedicated background ringing seat; do not emit a ghost iPhone offer, add a
  public route, or change the foreground rule before that seat machinery exists.
  If a verified foreground recipient is active, retain current Socket.IO lane
  and do not additionally send a push. This foundation intentionally cannot
  create the seat or claim a native answer in the current runtime.
- Internal sandbox sender (not implemented) should allow only the approved
  `api.sandbox.push.apple.com` target, use APNs priority 10, `apns-push-type:
  voip`, `apns-topic: com.ochiga.oyios.voip`, `apns-expiration: 0`, and only
  `{v:1,callId,expiresAt,handoff}` with a generic CallKit identity. Neither IDs
  for homes, estates, users or threads nor any durable credentials belong in
  the notification payload. Existing topic/environment must never be inferred
  from arbitrary client input. Map provider failure to a clean end state; no
  automatic multi-target retry or downgrade to normal notifications.
- After iOS displays the operating-system call UI, answering redeems the
  opaque handoff once on the same authenticated installation and session.
  The server tracks a SHA-256 digest; the secret is short-lived and meaningless
  without separate proof. Re-decode handoff only if authenticated and
  explicitly answering; never ingest it as a query string or persist it on
  device. Re-check exact ringing seat, permissions, expiry and source socket
  while atomically binding the same call UUID to the waking transport. Then
  enter ordinary scoped media acceptance with no duplicated signaling/history.
  Successful redemption by itself is not a ring, answer or media connection.
- Cancel/end races must invalidate redemption immediately. The native client
  ends stale UI and acknowledges CallKit completion without auto-answering.
  No revocation-based second VoIP push used as a substitute for call signaling.

Current in-memory foundation is for the existing pinned single process only.
A restart loses registrations/tickets rather than granting a fallback. Before
even a private end-to-end pilot: review native session identity; wire an
atomic reservation and handoff with existing runtime; add audited secret-safe
APNs sandbox sender; verify signing and approved VoIP topic; add safe budgets,
timeouts, revoke/invalidate handling; test expired/cancelled calls and real
lock-screen/foreground device behavior. No implementation in this branch
enables production routing, provider sends, credentials or schema changes.

Apple: [Responding to VoIP Notifications from PushKit](https://developer.apple.com/documentation/pushkit/responding-to-voip-notifications-from-pushkit).

### Sandbox request adapter (separate draft)

`sendSandboxVoip` takes the newly issued scoped delivery and explicit signer
and transport ports. It builds Apple’s HTTP/2 request with the fixed sandbox
origin and VoIP topic, zero provider retention, a short deadline, and only the
approved wake envelope plus an empty `aps` object. It makes no retries and
returns coarse provider status without error bodies, payloads or secrets.
`sandboxVoipHttp2` is an opt-in Node transport; no caller or key lookup is
registered. Fixture tests inject a fake signer and transport exclusively,
including timeout. HTTP 200 means Apple accepted the request, not the phone
received or rang. Delivery budget and invalidation belong to the authorized
call seat/installation integration, still pending.
