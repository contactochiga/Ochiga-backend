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
