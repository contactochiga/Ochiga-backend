# Verified direct-thread voice, v1 draft
Default-off integration draft. Do not enable `OYI_VERIFIED_THREAD_VOICE_ENABLED` in production, merge this as a rollout, alter the expired Flat 120 pilot, or claim background calling or device verification. The existing pilot namespace and pairing are unchanged.

## Authority
Only a canonical, unarchived, home-scoped direct message thread with exactly the two active thread members is eligible. Both actors have active estate memberships in the exact estate. The operator must have an authoritative manager/admin role and messaging access **in this estate**; a default JWT role, a previous estate, and an account display name confer nothing. The resident's exact household participation and permission restrictions must allow messaging. Cross-estate, cross-home, group, non-member, ambiguous dual household/operator, uninvited and suspended identities fail closed. Validate counterpart from the thread, not client claims. The registrar derives actor from authenticated socket state, the surface from an exact allowed app origin, and context from explicit home/estate request validated against fresh memberships (or an already confirmed active socket context). No endpoint is reachable with the default gates. This first cohort is Facility ↔ resident, not arbitrary consumer-to-consumer or global calling.

## Wire (draft contract)
Inbox capability: `call_capability:{version:1,mode:"standard",threadId,estateId,homeId,actorId,peerId,canStart:true,canReceive:true,expiresAt}` (30-second server projection, ISO UTC). Missing, stale, invalid, revoked, wrong-home or wrong-actor capability hides the action. Registration and actions verify again; the projection isn't a credential. When explicitly enabled, a scoped `GET /messages/inbox?voice_thread_id=<open canonical DM UUID>` may project exactly one capability, after ordinary inbox and active home/estate authorization and fresh voice checks. Normal inbox load does not query voice membership for each peer.

Namespace `thread-voice:v1:register` has `{threadId,estateId,homeId,peerId}`, binds the authenticated active actor and exact socket. `unregister` and deliberate user `start` use `{threadId}`. `accept|decline|hangup` send `{threadId,callId}`; `signal` adds `kind:'offer'|'answer'|'ice',data`. All have a bounded acknowledgement: `{ok:true}` or `{ok:false,error}`; start success adds `{threadId,callId,expiresAt}`. Contract requires client event ACK timeout and explicit retry, not auto-redial. Exact same-thread sockets receive incoming `{threadId,homeId,callId,callerId,expiresAt}`, state `{threadId,homeId,callId,state:'accepted'|'ended',reason?,ice?,expiresAt?}` and signal `{threadId,homeId,callId,kind,data}`. Socket send adapter attaches canonical identifiers. History invalidation follows successful safe terminal storage only. No user-/home-/estate-room message broadcasts.

## Runtime limits and required gates
The prototype uses existing tested caller/callee WebRTC negotiation, bounded authorization lookup/ICE fanout, foreground one-socket-per-actor, actor-global lock within a process, short start cooldown, concurrent-safe preflight, timeout/disconnect cleanup, and active authorization rechecks. A preflight failure neither rings a device nor creates call history or a missed notification. Accepted is consent, not audio connected. No server-recorded duration: clients may label Ongoing only from actual peer connection.
- A real Socket.IO registrar and inbox projection are wired behind both `OYI_VERIFIED_THREAD_VOICE_ENABLED=true` and `OYI_VERIFIED_THREAD_VOICE_TOPOLOGY=single-instance`. Standard also stays off while the legacy pilot flag is enabled to prevent overlapping lanes consuming separate busy leases. No flag change or schema apply is part of this draft. No sender/receiver browser UI is installed. Auth expiry, verified scope replacement and disconnection tear down registered voice.
- The additive standard-only writer has fixture proof against audited schema; it takes transaction locks and freshly verifies membership, explicit denials, exact homes/estate, actual direction and idempotent server call ID. It does not use the old pilot RPC or notifications.entity_id. Verify grants/schema in migration review, then prove real recipient-only delivery without relying on browser mocks. No push, media or fabricated duration.
- Prove one-process routing or introduce shared socket routing, atomic locks, failover/restart and revocation guarantees; a local lock is not a distributed guarantee.
- Validate distinct operator/resident pairs in at least two homes, parallel independent calls, cross-home rejection, same-actor contention, revocation before and during call, and actual two-way foreground audio. Test real iPhone and web in both directions; background, PushKit/CallKit and push alert delivery are separate projects.

### First physical acceptance (production-origin device canary)

A production build fails closed without an unexpired, exact device-canary tuple. The test throttle is independent of the permanent per-thread membership rules; it is not intended as a product limit. No actors are in source and nothing enables the flag by deployment alone. The server's usual freshly verified membership model continues to authorize both directions. The tuple arguments are the exact thread, estate, home, authentic Facility actor, authentic resident, and UTC expiry, with a maximum 90 minutes remaining at load. The same predicate bounds completion writes. Do not enable if the legacy pilot flag is still on, any origin is untrusted, the production relay is unverified, or the test users aren't ready. Broad rollout is a separate reviewed release, including topology/failover and native foreground/background behavior.

### Connected duration

After the exact bound socket's peer connection becomes connected or starts
reconnecting, it may acknowledge `thread-voice:v1:media` with
`{threadId,callId,state:"connected"|"reconnecting"}`. The server uses monotonic
receipt time and accrues only while **both** participants report connected.
Ringing, answer negotiation and reconnecting gaps are excluded. The optional
integer `metadata.call.durationSeconds` (0–300) is coarse connection duration,
not proof that speech was audible. Calls with no mutual connected report,
including older clients, keep the existing history without duration. The v2
writer must be migrated before enabling duration-reporting clients; no change
to the pilot or release guard.

### Private answer diagnostics
For a controlled acceptance run only, set
`OYI_VERIFIED_THREAD_VOICE_PRIVATE_DIAGNOSTICS=true` with the already-approved
exact live device canary. Default off; a mismatched or stale scope never emits.
At most 64 aggregate events per process: accept result (fixed enum), or
terminal reason (fixed enum), accepted and both-media-observed booleans.
No identifiers, duration, socket headers, SDP/ICE, tokens or provider
credentials. Both-media-observed means the two verified clients reported
connected, not that audio was audible. Turn the option off after testing.
