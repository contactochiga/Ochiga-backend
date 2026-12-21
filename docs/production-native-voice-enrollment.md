# Production native voice enrollment foundation

This draft does not mount a route, persist a device, or send anything. The
private pinned development voucher runtime must not be repurposed for release.

Use [Apple App Attest validation](https://developer.apple.com/documentation/devicecheck/validating-apps-that-connect-to-your-server)
to verify attestation certificates, App ID hash, nonce, key and production
AAGUID. Store the Apple-verified public key, actor/install assignment and
counter. A dedicated short authenticated actor session must prove a fresh
assertion covering a one-use server nonce and fixed app/environment/push-token
transcript. Atomically consume nonce, increase counter, recheck active actor,
lease and key generation, and rotate the one install's push registration.
Never implicitly transfer an installation. On sign-out, changed account,
invalidated token or revoked membership, retire the generation before sending.
Use a distinct verified token for ordinary alert push.

Unresolved gates: real Apple verifier/key-credential and physical production
signed fixtures, authenticated foreground provision and revocation, service-only
transactional registry, durable cross-process call seat, exact sender and
same-call native bind; then foreground, background, locked-device, missed-alert,
CallKit Recents and two-way audio acceptance. No code here fulfills those gates.
Caller identity is optional only after authenticated exact call binding. The
store must resolve recipient-permitted profile and active precise estate role;
never put identity in APNs or infer role from display text.

The draft registry now persists a bounded challenge and exact attested
actor/session/install/key identity via service-only RPC. The same database
transaction locks the installation, validates and consumes the nonce,
advances the counter and rotates the generation. The digest is not a
deliverable device token. A future credential store must hold encrypted
per-generation delivery material and check current owner, sender eligibility
and revocation before every use. Revoked/expired rows are not automatically
reclaimed; that requires a new exact authenticated lifecycle, including a
fresh proof and explicit ownership policy.

For a verifier candidate, review and pin the maintained
[node-app-attest implementation](https://github.com/uebelack/node-app-attest)
and compare its production AAGUID, app identity binding, counter and nonce
checks against Apple. Run genuine production attestation and sandbox-reject
vectors with authorized fixtures; never ship mocked verification. A mounted
bridge must bind the signed bytes exactly to app ID, production environment,
nonce, current actor/install, and the PushKit token registration request.
Physical rollout also needs real device rotation/sign-out and APNs acceptance.

The unmounted Apple composition supports the verifier's implementation-neutral
attestation and assertion interfaces. For assertion registration the exact UTF-8
LF-joined transcript (no trailing LF) is: `oyi-production-voip-register-v1`,
bundle ID, `production`, challenge UUID, nonce, authenticated actor UUID,
authenticated session UUID, install UUID, Apple key ID, lowercase PushKit
token. iOS signs the SHA-256 of those bytes with App Attest. An original
attestation requires a separate durable one-use pre-install lease; do not
accept a challenge read from an app request or substitute the post-install
assertion challenge. Neither Apple API is mounted here.

The pre-install draft now supplies the initial one-use transaction: a trusted
current native session requests a random, DB-capped challenge; completion fetches
it by exact session/actor/install, verifies Apple, rechecks session and uses a
single SQL transaction to consume the nonce and create the verified install.
The migration removes direct seeding privileges from the service role. This
still requires a real authoritative session resolver; the test resolver and
fixture verifier are not deployable auth.
