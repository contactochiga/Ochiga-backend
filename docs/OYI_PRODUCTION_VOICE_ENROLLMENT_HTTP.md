# Production voice enrollment HTTP foundation (default OFF)

This slice wires a native-only proof route to the existing durable interactive
login generation, Apple App Attest verifier and encrypted storage. It does not
activate push delivery, call signaling, thread authority, or a call-ready UI.
No database migration is applied by merging the code.

## Native contract

After a successful ordinary password/OTP login with an optional verified
installation hint, the server issues a signed `oyiVoiceSession` claim and a
`proof_required` response. Native URLSession calls:

- POST `/auth/voice/production/installations/:installationId/challenge`, JSON
  empty object. Returns `challengeId`, `challenge`, `expiresAt`.
- POST `/auth/voice/production/installations/:installationId/register`, exact
  body `challengeId`, `challenge`, `publicKeySpki`, `signature`, `token`,
  `attestation` (kind attestation/assertion, standard base64 keyId, base64url
  object). The P-256 device-key proof signs the documented exact transcript;
  Apple challenge hash binds that transcript and device public key. On success
  the response is only `{registered:true,installationId}`, not voice readiness.
- POST `/auth/voice/production/installations/:installationId/revoke`, JSON
  empty object. Exact signed generation is revoked even if rollout is off.

All routes require the verified interactive login bearer and exact URL
installation ID, no nominated actor/session/home/estate/query overrides or
browser Origin. Optional estate/home headers must match the signed scope.
Revocation and permission loss fence every subsequent registration operation.
The new mount precedes generic request-body logging, has a separate 200KB JSON
cap, emits generic errors and marks responses no-store. Do not log enrollment
body, token, credential, receipt, or encryption material.

## Configuration

The route is dormant unless the existing login, install and App Attest gates,
standard voice single-instance/exact device canary, and the new
`OYI_PRODUCTION_VOICE_ENROLLMENT_HTTP_ENABLED` are all enabled. Do not set
these flags as part of a merge. The existing private sandbox is unaffected.

The production dependency factory requires an approved executable
`OYI_PRODUCTION_VOICE_OPENSSL_PATH` and explicit per-surface app policy:
`OYI_PRODUCTION_VOICE_CONSUMER_APP_ID` /
`OYI_PRODUCTION_VOICE_FACILITY_APP_ID`, matching
`*_BUNDLE_VERSIONS` and `*_VALIDATION_CATEGORIES` (TestFlight=2/App Store=4).
Apple public trust roots are pinned separately for App Attestation and receipt
CMS. Exact target bundle ID/build/environment and App Attest support must be
validated on an actual device. No downgrade to signature-only verification.

The operator must provision a dedicated random 32-byte base64url
`OYI_PRODUCTION_VOICE_MATERIAL_KEY_BASE64URL` and nonsecret
`OYI_PRODUCTION_VOICE_MATERIAL_KEY_ID`, independently of all auth, sandbox,
APNs signing and other keys. Missing/invalid configuration fails closed;
never reuse or disclose the key. No key is provisioned by this change.

## Storage and security

The independently verified Apple receipt is retained in AES-256-GCM
ciphertext before its attested device key can be stored. Encryption uses a
random 96-bit nonce and authenticated purpose/actor/session/estate/home/
installation/surface/plaintext-digest AAD. The initial receipt stays bound to
that exact installation and key, not the subsequent user login generation.
A new App Attest assertion after re-login can re-use that durable key/counter
without manual pairing. SQL rejects a different actor/device key.

HTTP registration finalizes the current binding and encrypted APNs token
atomically; the digest-only prototype finalizer is not used on this route.
The new tables grant no direct access to anonymous, authenticated or service
roles; only exact scoped security-definer RPCs are used. Explicit generation
revocation removes the encrypted delivery token but retains the protected
receipt. Permission/credential epochs also invalidate any stale registration.
There is intentionally no token retrieval/decryption HTTP route or production
push sender; future trusted delivery must re-check current exact assignment and
installation authority before decryption. A reviewed encrypted-material key
rotation and stale-epoch retention/deletion policy remain required.

## Tests

`npm run build`
`PGLITE_MODULE=<local PGlite module> node scripts/apple-app-attest-verifier-smoke.mjs`
`PGLITE_MODULE=<local PGlite module> node scripts/production-voice-install-authority-smoke.mjs`
`node scripts/maintenance-communication-actions-smoke.mjs`

The HTTP smoke uses disposable Postgres, real signed fixture X.509 leaf/chain
and ECDSA device proof, synthetic Apple receipt (the separate verifier smoke
also verifies Apple's historical public receipt/chain fixture offline).
It covers disabled gates, signed exact scope, rejection of old bearers,
mismatched installation/home, browser Origin and body overrides, absent
encryption key, atomic receipt/token ciphertext persistence, concurrent
challenge replay, wrong AAD/purpose rejection, direct privilege denial,
revocation, and re-login with existing attested key/assertion rather than
another attestation. No actual iPhone production enrollment, APNs send,
CallKit background ring or two-way audio is proved by these synthetic tests.

Release blockers include approved secure key provisioning/rotation, actual
iOS build/app ID/Apple App Attest acceptance, exact native login and enrollment
client integration, offline logout handling, trusted decrypt/send authority,
multi-home Facility routing and production runtime topology/call-history
integration. Existing exact device canary is preserved; removing it requires
separate production review and multi-seat physical acceptance.
