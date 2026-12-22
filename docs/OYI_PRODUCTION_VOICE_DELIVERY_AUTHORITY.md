# Production native delivery foundation (default OFF)

This is a dormant delivery adapter, not an incoming-call release. No runtime
or UI calls the adapter, no production APNs credential is read/provisioned, no
database migration is applied and no native handoff or call sender is enabled.
The existing sandbox/private pilot is unchanged.

## Gates and exact recipient

Requires all existing login/install/enrollment/App Attest gates, single-instance
standard voice activation, exact temporary device canary and the separately
default-off `OYI_PRODUCTION_VOICE_NATIVE_DELIVERY_ENABLED`. The production
adapter refuses to run while the sandbox native-VoIP switch is on. The existing
canary must contain the exact actor/peer/thread/estate/home and ring deadline.
Do not enable the new flag as part of deployment.

A trusted call-owning runtime must supply the authenticated caller scope,
server call UUID/deadline, expected maintenance request+accepted assignment (if
applicable), existing ring-seat proof and bound handoff verification. Ordinary
direct thread and maintenance assignment authority are independently rechecked,
including both active accounts. No client-nominated recipient, scope, or
assignment can authorize a wake. This adapter cannot create/start a call.

The service-role-only SQL lookup returns only current exact recipient
installation/session/estate/home/surface, current authority epoch, membership,
attested key, receipt and encrypted token. There is no endpoint that enumerates
device tokens. If there is more than one eligible installation, native
preference fails closed unless the call-owning runtime supplies an independently
selected exact preferred installation. Preference contains only identifiers
and digests, not token ciphertext or plaintext, and is not a UI capability.
No generic foreground fallback is triggered by this slice.

## Delivery and revocation

The trusted sender decrypts AES-256-GCM only with the dedicated matching key
ID, exact scope+purpose AAD and plaintext digest. Before and after async
provider signing, it verifies the runtime ring/ticket, exact call/assignment
authority and current recipient token generation. SQL permits one durable
send attempt for the server call UUID and checks its exact thread, seats,
deadline, maintenance binding where applicable, and recipient token; no
retry/fanout. Cancellation during provider-signing wait does not send.

Production APNs uses only api.push.apple.com; VoIP topic is derived from the
trusted configured recipient app ID, priority 10 and zero expiration.
Transport accepts only the canonical opaque call UUID, expiry and handoff
payload with empty aps; no household/private contact data or other notification
fanout. An injected provider signer can use the dedicated production-only
P-256 key helper; it has no built-in key reader or environment fallback.
No production credential has been provisioned or used. APNs 200 means accepted,
not a ring, delivery or answer. A 410 invalidates only the matching current
installation/session/key/token digest, so a rotated token is not revoked.
Logout deletes the encrypted token, and account/membership/security epoch
loss excludes the old generation. Decrypted token buffers are cleared; no
token or provider authorization logged. Network completion can race with
revocation; future native ticket redemption must independently recheck all
authority and bind only the live pending ring seat.

## Verification

`npm run build`; `node scripts/maintenance-thread-voice-authority-smoke.mjs`;
`PGLITE_MODULE=<local PGlite module> node scripts/apple-app-attest-verifier-smoke.mjs`;
`node scripts/thread-voice-device-canary-smoke.mjs`;
`node scripts/maintenance-communication-actions-smoke.mjs`.

The disposable Postgres + HTTP enrollment/Apple cryptography fixture uses an
injected APNs stub (never a network call) and synthetic provider signing key.
It exercises exact recipient lookup/decryption, wrong scope and ambiguity,
native preference without call readiness, one-call claim/replay, opaque
production host/topic/payload, cancellation during signing, maintenance closure,
exact 410 invalidation, and logout exclusion.

## Remaining production release blockers

- Reviewed native permit/sign-in bridge between WebView and native enclave
  without sharing interactive bearer or voice credential with JavaScript.
  Actual signed iPhone App Attest enrollment and production APNs capability,
  operator-provisioned dedicated crypto keys, secure rotation/retention.
- Existing runtime owner must implement durable production handoff/ticket
  issuance and redemption, authenticated native session/wake transport,
  CallKit and media seat reauthorization, integrated terminal history writer
  using exact assignment authority. Do not call preference a live feature.
- Current registration/delivery scope is exact one home/estate per install.
  Estate-wide Facility operators need reviewed multi-home routing grants,
  durable preferred-device policy and safe revocation; do not simply fan out
  to every token. Horizontal scaling needs durable call-seat coordination,
  replay/claim retention, recovery and cancellation propagation.
- Physical two-way audio, foreground/background/locked iPhone and native
  Recents/missed-call/callback tests, and independent authorization for
  production canary expansion or removal.
