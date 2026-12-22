# Maintenance production voice authority foundation

This is **not a production voice rollout**. The new read-only proof path
`authorizeProductionMaintenanceVoiceEvidenceFromStore` is deliberately not
called by socket signaling, native HTTP transport, inbox capability, work
order cards, terminal call history or APNs. No configuration or migration
is required to merge this dormant foundation. Do not set its flag in service
configuration before reviewed runtime rollout.

## Exact proof contract

Server authenticated `ThreadVoiceScope` supplies actor, peer, estate, home,
thread and surface. The database supplies request/assignment IDs and the
accepted binding. The caller cannot supply an assignment ID to self-authorize.
The verifier requires:

- Both explicit voice switches (`OYI_MAINTENANCE_VOICE_ENABLED` and the new
  `OYI_MAINTENANCE_PRODUCTION_VOICE_AUTHORITY_ENABLED`). Text flags do not qualify.
- Existing standard voice activation and single-instance topology, absence of
  the incompatible internal-call pilot, and the exact expiring production
  device canary. Nothing broadens that canary.
- Current unrevoked accepted/opened assignment, matching active job, same
  resident and technician, exact distinct thread, estate and home.
- Exactly two active accounts and exact thread participants, active estate and
  resident-home memberships, permitted roles and no explicit permission deny.
- Rechecks binding/job, participants, roles, memberships and accounts after
  discovery; failed evidence produces null. This is a fresh read, not an
  atomic lease that guarantees authorization through a future call transition.

The private per-request `OYI_MAINTENANCE_VOICE_PILOT` lease continues to gate
the currently integrated runtime and UI exactly as before.

## Outstanding deployment gates

1. Integrate the proof into existing runtime reauthorization at setup,
   ring/answer, reconnect and terminal transition; preserve exact assignment
   generation fencing and canary. A grant read alone is not a call.
2. Generalize the existing lease-only maintenance terminal history writer to
   consume exact verified server grant, keep the row-locked SQL guard and
   idempotent history/notification behavior, and test reassignment around
   termination. No such write path is enabled here.
3. Native production installation registration, account-bound credentials and
   revocation, background PushKit/CallKit/APNs and native rendezvous generation
   are still private canary mechanisms, not open registration. Prove automatic
   authenticated installation lifecycle, multi-install handling, incoming/outgoing
   identity, background wake and revocation before exposing call capability.
4. Existing process-local single-instance runtime is not certified for
   horizontally scaled deployment. Review durable coordination/routing and
   recovery before a separate decision to relax the temporary device canary.
5. Canary physical acceptance: Facility and Consumer in both directions,
   foreground/background/locked, audio and route changes, missed callbacks and
   native Recents, exact call log and notification delivery, rejected
   cross-home/tenant actors, and reassign/close/revoke during a call. Do not claim
   general voice readiness from an authority unit/synthetic test.

Run `npm run build`, `node scripts/maintenance-thread-voice-authority-smoke.mjs`,
`node scripts/thread-voice-device-canary-smoke.mjs`,
`node scripts/thread-voice-authority-smoke.mjs`, and
`node scripts/maintenance-communication-actions-smoke.mjs`.
