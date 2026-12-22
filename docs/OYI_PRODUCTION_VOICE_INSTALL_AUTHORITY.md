# Dormant production voice installation authority

No route, logout hook, production APNs path or call-ready capability is mounted.
No production data is created by merging this migration. The new
`OYI_PRODUCTION_VOICE_INSTALL_AUTHORITY_ENABLED` flag defaults off. Even with
it set, proof is confined to existing standard voice single-instance activation
and exact production device canary estate, home and actor seats.

## Contract

- A trusted, current login adapter (not an ordinary bearer or wire JSON) calls
  `startAfterTrustedLogin` with actor, estate, home, installation, surface and
  authenticated expiry. The backend generates a distinct durable session ID;
  every subsequent trusted call carries this exact scoped generation.
- `issue` returns random challenge ID, nonce and short expiry. The database
  stores the hash, not the nonce, and locks the session for rate limiting and
  single-use claim. Earlier in-flight/unused challenges are invalidated.
- `register` atomically consumes the challenge before verifying canonical
  P-256 SPKI/DER signature, bound to the following UTF-8 transcript (newline
  separated, no trailing newline): domain `oyi-production-voice-install-v1`,
  challenge ID, base64url challenge, installation ID, actor ID, session ID,
  estate ID, home ID, surface, SHA-256 hex of lower-case APNs token.
- A trusted App Attest adapter must also validate the Apple chain, app identity,
  correct app environment, challenge/transcript and P-256 key binding, and
  assertion counter. It must return the exact transcript digest, public key
  digest, installation ID and stable attested-key digest. This implementation
  has **no** permissive verifier/default and **does not implement Apple's
  verification service**. The test adapter is synthetic only.
- Finalization verifies the live account and memberships under database locks,
  exact scope/expiry and unrevoked session against the consumed challenge.
  It stores only digests (public-key, token, attested-key); no token or private
  key is stored. Rotation preserves attested installation key and actor
  identity. Multiple installations are independently scoped and token digest
  collision between active installs is rejected.
- `verifyRegistration` rechecks session and registration plus current account
  and role/memberships. `revoke` is idempotent, checks exact actor/device/scope,
  fences pending challenges and registrations even with feature disabled or
  account/membership inactive. Only trusted server auth code may call it.

## What still needs production work

1. Existing app login issues 30-day bearer JWTs, with no durable generation or
   logout revocation. Integrate trusted session minting, restoration, expiry,
   logout/password/account revocation with this registry. No old bearer can
   simply self-elect a voice generation. Replacement of an active generation
   is deliberately rejected until trusted revocation; lost-device recovery
   and secure rebind must be reviewed, not silently allowed.
2. Implement and review real Apple App Attest attestation/assertion validation,
   durable counter/device-key recovery and production environment policy.
   Signature alone or client-declared attestation must never grant access.
3. Design encrypted APNs token registration/storage and exact recipient lookup,
   token rotation/invalidation and bounded delivery. This authority only stores
   digests and cannot send APNs. Production APNs remains off.
4. Current registration is one active scoped session per physical installation.
   Cross-home/estate switch or account change needs explicit revoke/re-enroll
   with trusted login; account change must rotate the installation identity.
   Before estate-wide Facility calls, design one installation identity with
   multiple independently authorized home-routing grants without duplicating
   a token or letting one home grant bleed into another. This canary foundation
   does not authorize that broader routing.
5. Apply the SQL only after migration/security review, then wire native
   transport, background wake, current call authority and terminal history.
   Keep sandbox independently gated until actual device verification, and
   keep ordinary call-capability disabled until the full release is reviewed.

## Isolated verification

`npm run build`; `PGLITE_MODULE=<local PGlite module> node scripts/production-voice-install-authority-smoke.mjs`.
The smoke uses disposable Postgres only, synthetic P-256 keys, a mocked trusted
auth adapter and synthetic attestation adapter. It exercises two installations,
scope/expiry mismatches, direct table privilege denial, SQL atomic replay denial,
signature/token mismatch, missing attestation, active token collision, revoke
during enrollment, key-preserving generation rotation and account/membership
checks. It is not a physical Apple device, APNs, or login integration test.

## Gated interactive login integration

The next slice introduces an optional `voiceInstallation` object containing
only `installationId`, `estateId`, `homeId` and `surface` on the existing
password/OTP login. `OYI_PRODUCTION_VOICE_LOGIN_AUTHORITY_ENABLED` and the
previous install/canary gates are all required. A successful eligible login
mints the server-owned generation; the JWT carries its signed
`oyiVoiceSession` claim and the response includes `voiceRegistration.state =
"proof_required"`. Ordinary login remains unchanged on a rejected hint or
disabled voice gate. This is explicitly not a call-ready response.

`POST /auth/logout` accepts the verified interactive login JWT alone (never
a nominated session/body actor), revokes the exact voice session and returns
`voiceRevoked`. It does not revoke legacy application bearer JWTs or replace
ordinary client logout. Client adoption and durable offline logout retry still
need integration. Database actor security epochs invalidate all prior voice
generations after changes to account status, password, role, permission scopes
or estate/home membership authority; restoring the permission cannot revive
an old generation. This deliberately conservatively invalidates all voice
installs of the affected actor. The epoch triggers write only voice-authority
records and do not change membership or ordinary text access.
