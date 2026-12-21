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

### Pinned single-installation proof (sandbox admission only)

This narrowly scoped alternative is **not App Attest**. The operator pins a
public key generated for the test iPhone and its installation UUID, confirmed
out of band. The private key stays on that installation. The server requires
`OYI_VOIP_SANDBOX_INSTALLATION_ID` and
`OYI_VOIP_SANDBOX_INSTALLATION_SPKI_SHA256` respectively (canonical lowercase
UUID and hex SHA-256 of DER SubjectPublicKeyInfo), in addition to the existing
sandbox and exact call gates. Do not release this as general enrollment.

Future authenticated Consumer bridge (routes intentionally unmounted):
- `POST /voice/native/challenge`: `{installationId}` returns
  `{challengeId,challenge,expiresAt}`. One outstanding 60-second nonce per
  process, bounded by session and canary deadlines. Actor and revocable native
  session generation come exclusively from a verified server session context.
- `POST /voice/native/register`: `{installationId,challengeId,publicKeySpki,signature,token}`
  returns `{ok:true,expiresAt}` on success. Use canonical unpadded base64url SPKI
  DER and signature DER, P-256/SHA-256 ECDSA. Sign UTF-8, without a trailing
  newline, of these lines: `oyi-native-voip-register-v1`, challenge ID,
  challenge nonce, installation ID, normalized lowercase PushKit hex token.
  A matching session challenge is consumed even when its signature is wrong.
- This unit accepts a trusted adapter that freshly verifies the **revocable**
  generation and must be invoked on logout/revocation. The generic sign-in JWT
  currently lacks an enforceable generation lifecycle, so mounting these
  handlers on `requireAuth` alone is not safe. No authentication fallback to a
  JWT's default estate/home, body session ID, or token-only removal.
- Use `verifyRegistered` on the exact native rendezvous, both before any send
  and on answer. Invoke `revoke` from trusted live auth revocation; merely
  holding the successful HTTP response cannot authorize sending or answering.

**Seat integration remains a separate requirement.** Reserve a native pending
callee seat under the same process-local busy lease and canonical live call
UUID, with the same authorized Facility caller and bounded deadline; refuse
duplicates and prefer a ready foreground socket. Couple cancellation and
auth invalidation to the exact pending seat. Redeem only after CallKit
answer and fresh install/session plus call-scope proof; perform the final
seat matching, bound socket transfer and one-time consume before opening
ordinary accept/SDP, not through a second call-creation API. If the seat
ends while reacquiring context, fail closed and end CallKit. No answer route
or actual background ringing is wired by this admission-only draft.

### Independent private pilot generation (unmounted)

The operator control path may mint one approved short-lived bootstrap voucher
for the exact canary and pinned installation. It is delivered privately and
exchanged once under the exact authenticated resident identity. The returned
opaque native secret and server-minted generation UUID are **not** app JWT
claims and cannot be refreshed with that JWT. Maximum ten minutes from mint,
shortened to the current canary expiry. Only hashes are retained. No endpoints
or bootstrap delivery are wired; real operator approval plus active-scope
validation must be injected, and backend must connect session revocation to
enrollment/rendezvous/seat teardown. Wrong install/actor, expiry, replay and
membership revocation all fail closed.

`redeemAndAttach` does not return the canonical claim unless the existing
runtime's synchronous compare-and-bind callback accepts it. Callback must
check live call ID, caller and callee, exact canonical thread, expiry and
binding generation against the process-local ringing seat, then bind the
native socket without replacing a ready foreground binding, emitting a new
call or opening SDP before native accept. The callback must atomically make
the checked state transition in the owning runtime; its implementation is
not supplied by this draft. A failure consumes the one-use handoff (never
replay). The deterministic fixture denies a foreground collision, cancelled
call, wrong install and expired claim. Real runtime/native identity equality
and a private device call still need validation before exposing any route.

### Existing runtime lease and call-engine integration (dormant)

The standard runtime now exposes internal-only reserve, verify, cancel and
bind methods. Reserve uses the **same** two-actor busy lease, rate limit and
existing call engine as foreground calls. It accepts only a current Facility
socket under the exact gate; it refuses if the resident is already registered.
It stages one pending native callee without publishing to a user room. The
rendezvous synchronous callback transfers that same UUID and lease into the
exact newly authenticated consumer socket; no ready foreground socket is
displaced. An unconfirmed native wake is not persisted as a missed call.

After binding, call-control semantics remain existing `accept`, `signal`
(offer/answer/ICE), `media`, and `hangup` with the original UUID, authorized
thread and mandatory relay policy. No native credential, generation, install
proof or bearer may substitute for the authenticated exact recipient/seat.
The future ingress adapter must authenticate the native generation and proof,
securely associate the Socket.IO handshake with the pending answer, connect
disconnect/expiry/cancellation to both the runtime and CallKit, and inject the
reviewed sandbox APNs signer. No public route, APNs orchestration or native
handshake is registered here; do not ping Apple or interpret fixture call
signaling as background ringing.

### Cold socket handshake contract (fixture, not mounted)

Proposed private WSS `/voice/native/socket` upgrade receives the dedicated short
native actor assertion (see below), `X-Oyi-Native-Pilot` opaque generation secret and
`X-Oyi-Native-Installation` pinned UUID via headers (never query params).
No session via Origin, body IDs, or ordinary bearer alone. The adapter treats
the authenticated actor and the state of the already verified connection as
trusted upgrade inputs; **no route is installed**.

Server sends `{v:1,t:"challenge",challenge,expiresAt}` once, 10-second max.
Device sends `{v:1,t:"bind",requestId,callId,handoff,signature}`; signature
is DER P-256/SHA-256 unpadded base64url over `oyi-native-voip-bind-v1`, server
nonce, call UUID, one-use handoff and pinned install UUID joined with newlines
(no trailing newline). Both live identities are rechecked before the same
existing seat transfers. Reply `{v:1,t:"bound",requestId,callId,threadId,homeId,expiresAt}`
means seat ownership only, original expiry is the **ring-accept** deadline.
No media is enabled until native CallKit Answer actually sends ordinary
accept. Scope is never in APNs payload.

Frames after bind: command `{v:1,t:"command",requestId,name,body}` with exact
thread/call IDs in body and ordinary `accept|signal|media|hangup` semantics.
Server replies `{v:1,t:"ack",requestId,ok,error?}` or pushes
`{v:1,t:"event",name,body}` using existing `state|signal|history` payloads.
Accepted state includes credentialed relay ICE and may extend past the ring
deadline, but expires no later than the native generation. Multiple TURN
entries and URL lists are possible. A media ack means local report accepted
only; bilateral connection is necessary for saved duration. Ended is
authoritative and may arrive before terminal acknowledgement. Ordered bounded
queue, request idempotency/replay rejection and no reconnect/reissue after
disconnect. Close on stale auth/installation, timeout, invalid proof, terminal
state or rate/size bounds; clean up using the owning runtime. Wire adapter,
transient secret provision, APNs orchestration, provider key injection,
real app-lock/hardware acceptance and cross-device audio remain gated work.

### Optional Node HTTP/WSS adapter (loopback proven; not mounted by Oyi)

`createStandardVoiceNativeHttpTransport` encapsulates the agreed
`/voice/native/{exchange,challenge,register,socket}` routes and returns no
adapter if the sandbox feature, exact canary or pinned key configuration is
absent. Its strict Bearer port authenticates the Consumer **actor only**; the
single-use bootstrap, separate revocable generation, server-pinned key and
fresh bound signature continue to authorize each stage. Reject malformed,
oversize or duplicate credential headers, mismatched installation,
cross-actor and replay; no cookies, Origin trust or query credentials.
`Cache-Control: no-store` on sensitive responses and parser failures return
a generic status. Test runs only on an actual HTTP/WebSocket loopback
listener with fixture actor verification, keys and relay settings.

Do not install app/server bindings until a reviewed Consumer verifier port
proves the correct issuer/audience/token type and current account, connection
teardown, no header/body logging in ingress/APM, explicit HTTPS upgrade and
namespace coexistence with Engine.IO/Socket.IO (`destroyUpgrade` behavior
matters). The actor verifier does not renew native generations. Wire the
single runtime publisher only to exact native IDs and ordinary Facility
sockets, with cleanup of confirmed revocations, network loss and deployment
restart. APNs transport and provider signer remain separate, explicit wiring;
no automatic production enablement or Apple traffic comes from this adapter.

### Short cold-process actor assertion (not a stored Oyi login)

Foreground `POST /voice/native/exchange` is the only path taking a validated
ordinary Consumer bearer. After exact approved bootstrap exchange it returns
`{nativeToken,nativeActorAssertion,expiresAt}`. The assertion is a separately
signed, tightly typed sandbox token (`iss=oyi-native-voice-sandbox`,
`aud=oyi-sandbox-voice-only`, fixed algorithm/type/current key ID), capped to
the same native test generation and installation. It is **never** accepted
by regular API auth. Native stores only these short values under its device
bound protected storage; do not persist, copy or rehydrate the regular app
JWT for VoIP. No background exchange/refresh.

Use `Authorization: Bearer <nativeActorAssertion>` for challenge/register
and the cold WebSocket upgrade together with `X-Oyi-Native-Pilot` and
`X-Oyi-Native-Installation`. These routes reject ordinary Consumer bearer,
including when paired with a valid generation secret. Issuer, audience,
signature, key ID, exact installation, actor, generation ID, expiry, and
current scope/revocation all apply. Signing key is a dedicated sandbox
process injection (at least 32 random bytes; no existing app/APNs key reuse).
Rotate by replacing the single active key and re-enrolling; old key IDs and
old signatures are rejected. The P-256 one-time socket nonce proof and exact
one-call seat transfer remain independent checks.

Deployment gates: a trustworthy current Consumer actor verifier exclusively
for foreground exchange; operator authorization and secure local bootstrap
delivery; secret-manager injected dedicated signer and separate APNs provider
signer; validated app pin/provisioning; redacted HTTP/WSS ingress and bounded
transport teardown; one shared authorized process; exact pilot disabled by
default; live device test only after security review and explicit activation.
The main server still does not mount any native routes or sender.

### Private sandbox deployment candidate (composition stack)
The ordinary server mounts the native adapter only when the existing verified
single-instance thread runtime, one expiring exact canary, the sandbox enable
flag, installation ID/SPKI/hash and both dedicated key slots are valid. A ready
foreground Consumer peer wins; the optional native wake only takes the same
existing Facility thread seat when the exact counterpart is absent. Provider
HTTP 200 means acceptance, never proof of ringing or answer. No retries.

- Require the additive `standard_native_voice_sandbox_vouchers` migration
  and a newly reviewed operator row for one exact thread, estate, home, actor
  pair and installation. Use only a hash of the one-time 32-byte base64url
  voucher on the DB side, entered separately on the phone. Max row TTL 10
  minutes; failed authorization cannot consume it, exact valid redemption is
  atomic across processes. No API can mint rows and no public or authenticated
  role can read them. Delete/revoke unused approval via the trusted DB
  operations path if the pilot is canceled. The short generation is independent,
  in-memory, and revoked on restart or successful native revoke.
- Environment: `OYI_NATIVE_VOIP_SANDBOX_ENABLED`, existing verified voice
  flags/canary, `OYI_VOIP_SANDBOX_INSTALLATION_ID`,
  `OYI_VOIP_SANDBOX_INSTALLATION_SPKI_BASE64URL`,
  `OYI_VOIP_SANDBOX_INSTALLATION_SPKI_SHA256`,
  `OYI_VOIP_SANDBOX_ASSERTION_KEY_ID`,
  `OYI_VOIP_SANDBOX_ASSERTION_SECRET_FILE=/etc/secrets/oyi_voip_assertion`
  (file holds canonical 32-byte unpadded base64url secret),
  `OYI_VOIP_APNS_SANDBOX_KEY_ID`, `OYI_VOIP_APNS_SANDBOX_TEAM_ID`,
  and `OYI_VOIP_APNS_SANDBOX_PRIVATE_KEY_FILE=/etc/secrets/oyi_voip_apns.p8`.
  Both files are dedicated regular service secret files, not writable by
  group/other, no symlink or generic Push credential fallback. Confirm trusted
  service ingress TLS, no bodies/credentials in proxy logging, APNs sandbox
  entitlement, key/topic match and a single running process before activation.
- Foreground web app alone requests `POST /voice/native/permit` with a
  successful recent (within five minutes) typed interactive login bearer and
  `X-Oyi-Native-Installation`. Body `{installationId}`; success
  `{permit,expiresAt}`, max 60 seconds. Only opaque permit goes to native.
  Existing app bearer must never be passed through the bridge or persisted
  on the native side. WebView must never see the voucher, native capability,
  PushKit token, or private key.
- Native `POST /voice/native/exchange` omits Authorization, includes
  `X-Oyi-Native-Installation`, sends `{installationId,bootstrap,permit,signature}`.
  P-256 SHA-256 DER signature encoded as unpadded base64url over LF-joined
  UTF-8 `oyi-native-voip-exchange-v1`, permit, install UUID, bootstrap (no
  trailing LF). Server checks exact pinned key, one-use permit, current
  memberships and durable one-use voucher. Success
  `{nativeToken,nativeActorAssertion,expiresAt}`; challenge/register/socket
  continue to use the dedicated native auth headers, never ordinary bearer.
- Native `POST /voice/native/revoke` body `{installationId}` uses same
  dedicated assertion, pilot token and installation headers. Success
  `{ok:true}`; local credentials must be removed immediately on logout even
  when offline. The server rejects expired/previous generations.

Deployment and code are distinct: even if all fixtures are green, prove true
sandbox ringing on one signed handset and two-way audible media using the exact
scope; process health or a timer advancing is not proof of audible media.

### Ordinary missed-call alert is a separate delivery
A missed-call row is already durable, recipient-specific and deduplicated, but
remains in-app. The dormant sandbox alert contract is not mounted and does not
create database rights, a token endpoint, a sender, or a CallKit entry.

Before a private Consumer push can run, verify a distinct ordinary APNs alert
token (not PushKit) on the exact enrolled signed installation, honor the
recipient's existing Messages push policy, and bind an atomic server-only
outbox claim to the canonical missed receipt and permission. The outbox worker
must recheck device generation, current proof and policy at send time; exact
unique claim and ambiguous provider outcomes must never fan out or auto-replay.
The lock-screen alert has generic copy and an opaque call reference. On tap,
resolve the thread from a server-authenticated recipient-owned receipt; never
navigate to a thread from an untrusted payload. No names, estate labels,
phone numbers or scope IDs may appear on the lock screen. Reverse calls to a
Facility operator are excluded until the equivalent Facility native install,
topic, permission and exact route are independently validated.

Phone Recents is the system's own record of a genuine CallKit call. The alert
path does not use CallKit, synthesize a new incoming call, or backfill Recents.

The draft ordinary alert enrollment reuses the existing short dedicated native
generation and already verified exact sandbox installation, not the generic
push registration API. Its independent challenge uses a P-256 DER signature
over UTF-8 LF-joined fields: `oyi-native-apns-alert-register-v1`, challenge
ID, challenge nonce, install UUID, `com.ochiga.oyios`, `sandbox`, lowercase
ordinary APNs hex token (no trailing LF). It rejects the already enrolled
PushKit token; different bytes alone are not proof of Apple token type.
Trusted iOS must source the token only from the ordinary notification
registration callback with the current signed sandbox build. No route mounts
this contract yet. It returns only status/binding metadata, not the token.
Changing native generation, disabling the private switches, token rotation
and server restart must not resurrect an earlier alert registration.
