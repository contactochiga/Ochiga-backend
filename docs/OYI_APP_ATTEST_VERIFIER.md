# Production App Attest verifier candidate (default OFF)

Primary specifications:
- https://developer.apple.com/documentation/devicecheck/validating-apps-that-connect-to-your-server
- https://developer.apple.com/documentation/devicecheck/attestation-object-validation-guide
- https://developer.apple.com/documentation/devicecheck/assessing-fraud-risk
- https://www.apple.com/certificateauthority/private/
- https://support.apple.com/en-gb/103252

The candidate verifies the Apple attestation object and later assertions,
including exact registered App ID, production AAGUID, credential ID,
uncompressed key hash and COSE key, signed nonce extension, validation category
and bundle version, cryptographic assertion signature and increasing counter.
Registration App Attest clientDataHash is SHA256 of UTF-8
`oyi-app-attest-install-v1\n<transcriptDigestHex>\n<publicKeyDigestHex>`.
The underlying P-256 transcript includes the exact one-use challenge,
installation, actor, session, estate, home, surface and token digest. A
different key or challenge changes the App Attest hash.

The concrete trust policy pins the published Apple App Attestation Root CA for
the attestation certificate path and Apple's distinct G3 public root for receipt
CMS verification. The OpenSSL verifier uses an explicitly supplied trusted
absolute executable, fixed arguments and no network/shell. Apple's published
attestation leaf lacks AKI; OpenSSL's optional x509_strict mode rejects it,
whereas normal anchored path verification works. CMS receipt verification
uses strict PKIX and additionally requires the dedicated receipt signer marker
(identified in the actual Apple-published sample), exact signed app, public
key, challenge, production environment, receipt type, current creation and
expiry. Receipt retention remains a mandatory independently provided secure
persistence port; no production receipt or push credentials are available here.

The selected strict App Attest policy is production environment, signed
validation category 2/4 (TestFlight/App Store), and configured bundle version.
It rejects missing signed category/version (including older client formats) and
unapproved distribution category. Actual target iOS compatibility must be
verified; do not add automatic fallback. Apple's example uses LE four-byte
validation category and extensions appended despite the 0x40 flags bit; this
format is covered. The example also uses a literal 24-byte challenge; production
registration continues to require its own 32-byte clientDataHash.

The dormant SQL registry stores public attested key, receipt digest and
monotonically increasing assertion counter, scoped to one installation and
actor. One attested key cannot bind another installation. Counter CAS persists
across logout/login; session/membership revocation denies read or write. Its
migration creates no key records. The verifier adapter is gated by
`OYI_PRODUCTION_VOICE_APP_ATTEST_VERIFIER_ENABLED`, the existing install
authority switch and exact device canary. No route, native transport or call
capability is mounted by this slice.

## Verification

`npm run build`; `PGLITE_MODULE=<local PGlite module> node scripts/apple-app-attest-verifier-smoke.mjs`

The smoke uses generated synthetic X.509 chain/attestation and real P-256
signatures plus disposable Postgres, tests nonce/RP/app/environment/key
binding, invalid signatures/counters, signed category/version, mandatory
receipt/path decisions, cross-install key rejection and concurrent counter
replay. Optional local files from Apple's public validation guide permit
historical testing via `APPLE_PUBLIC_SAMPLE_RECEIPT_PATH`,
`APPLE_PUBLIC_SAMPLE_LEAF_PATH`, and `APPLE_PUBLIC_SAMPLE_INTERMEDIATE_PATH`.
The actual public sample's certificate chain and G3 CMS receipt verified
offline at historical sample time, wrong challenge/app/stale receipt rejected.
Those public sample binaries are not included in this repository. No current
Apple handset attestation or real production login/call was performed.

Release blockers: secure durable receipt retention, verified target bundle/team
IDs and supported app build/environment, native proof/attestation transport
integration, encrypted APNs token persistence, durable multi-home Facility
routing, physical device foreground/background CallKit and two-way audio
acceptance, and separate reviewed deployment approval.
