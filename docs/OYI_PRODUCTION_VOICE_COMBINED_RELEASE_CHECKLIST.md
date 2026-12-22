# Combined incoming native voice candidate – dormant, not released

Base exact live main: 54fd4fcce381cbd4bb0d3683ba32ec090a82da3f (PR263 private native-first and named preview). Subsequent local chain:
5a965ba3 assignment authority; 990db9bf install sessions; ff8edfc8 login; 16936fec App Attest; 2c8d1e92 Apple trust/receipt; 95e48def enrollment HTTP; ac7a4030 delivery; e1d4c5c3 permit; 5ad30ea6 late binding; 144fbd7b lease; bbdf6f9c runtime/handoff. This document and regression commit follow. No pushes, migrations applied, flags changed, real user data or live credentials read.

## Reconciled private baseline
Preserved PR263 native-first when idle foreground peer is present, displaced exact web seat restoration, verified pre-answer display, private vouchers, timeout/ambiguous send behavior and exact pilot gates. Production branch has its own native-first composition; no browser fallback while its exact gate is active. No call history for failure before submit; a provider timeout after submission is ambiguous and preserves single pending ring rather than duplicate browser dial. Ordinary foreground flow and maintenance text are untouched. No public call-ready indicator added. Exact Facility-only incoming readiness now projects only when the production composition is mounted with validated provider configuration, current two-sided exact authority, a uniquely leased/decryptable recipient and verified SPKI. This works for accepted job assignment without private request lease; it returns canStart true/canReceive false, no call or media grant. Consumer receives null; its exact foreground start is denied while the production incoming canary is active. Facility client must honor canStart independently. All flags remain off.

## Ordered migrations (isolated tested, never apply from this checklist)
1. 20261222130000_production_voice_install_authority.sql (service-only sessions, account/permission epoch, challenge, exact install)
2. 20261222132000_production_voice_app_attest_keys.sql (public key/receipt digest, monotonic Apple assertion counter)
3. 20261222133000_production_voice_encrypted_install_material.sql (encrypted receipt/APNs token, exact revoke deletion)
4. 20261222134000_production_voice_delivery_authority.sql (exact recipient and delivery claim)
5. 20261222135000_production_voice_native_permit.sql (one-use native bridge and nonce)
6. 20261222140000_production_voice_interactive_generation.sql (normal sign-in, selected context, logout)
7. 20261222141000_production_voice_delivery_lease.sql (lease/receipt and leased-only delivery)
8. 20261222142000_production_voice_handoff_seat.sql (exact service-only proof lookup)

All flags default OFF because code requires exact string true; no flag configuration defaults changed. Do not enable ad hoc. Review all RLS/grants/triggers and migration compatibility in a disposable full schema; existing isolated fixtures model required production table contracts but are not production schema evidence. Backup/recovery and database migration authorization are separate user gates.

## New flags to keep OFF on first dormant code deploy
- OYI_PRODUCTION_VOICE_INSTALL_AUTHORITY_ENABLED
- OYI_PRODUCTION_VOICE_LOGIN_AUTHORITY_ENABLED
- OYI_PRODUCTION_VOICE_APP_ATTEST_VERIFIER_ENABLED
- OYI_PRODUCTION_VOICE_ENROLLMENT_HTTP_ENABLED
- OYI_PRODUCTION_VOICE_NATIVE_PERMIT_ENABLED
- OYI_PRODUCTION_VOICE_LATE_BIND_ENABLED
- OYI_PRODUCTION_VOICE_DELIVERY_LEASE_ENABLED
- OYI_PRODUCTION_VOICE_NATIVE_DELIVERY_ENABLED
- OYI_PRODUCTION_VOICE_RUNTIME_HANDOFF_ENABLED
- OYI_MAINTENANCE_PRODUCTION_VOICE_AUTHORITY_ENABLED (only for exact maintenance canary; also OYI_MAINTENANCE_VOICE_ENABLED)

Current standard exact OYI_VERIFIED_THREAD_VOICE_ENABLED and OYI_VERIFIED_THREAD_VOICE_TOPOLOGY=single-instance plus a separately approved OYI_VERIFIED_THREAD_VOICE_DEVICE_CANARY (thread,estate,home,facility actor,resident actor,absolute expiry) remain mandatory. Existing limits on scope/time/one physical socket remain. For production native canary, both legacy OYI_INTERNAL_CALL_PILOT_ENABLED and OYI_NATIVE_VOIP_SANDBOX_ENABLED must be OFF, after separately ending/confirming old pilot disabled; no production and sandbox overlap. No permanent global flag or lease.

## Separate approved configuration (no values in repository)
- Dedicated encryption key OYI_PRODUCTION_VOICE_MATERIAL_KEY_ID and OYI_PRODUCTION_VOICE_MATERIAL_KEY_BASE64URL, canonical 32-byte base64url, protected server secret store. Key must not be the application JWT, Apple private key, sandbox assertion or other existing material. Key backup/recovery, rotation and envelope migration need separate operational plan.
- Explicit OYI_PRODUCTION_VOICE_OPENSSL_PATH allowlisted executable; production Apple pinned roots receipt verifier, OYI_PRODUCTION_VOICE_CONSUMER_APP_ID exact production team/bundle and independently approved OYI_PRODUCTION_VOICE_CONSUMER_BUNDLE_VERSIONS / OYI_PRODUCTION_VOICE_CONSUMER_VALIDATION_CATEGORIES. Do not auto-accept arbitrary app versions or categories. Actual Apple App Attest production validity on signed device mandatory before call rollout. Facility App-ID equivalents exist for enrollment foundation but Facility native runtime is NOT implemented.
- **Dedicated production APNs** key at exact /etc/secrets/oyi_voip_production_apns.p8, OYI_PRODUCTION_VOICE_APNS_KEY_FILE equal path, OYI_PRODUCTION_VOICE_APNS_KEY_SHA256 normalized approved file fingerprint, OYI_PRODUCTION_VOICE_APNS_KEY_ID/TEAM_ID; actual production topic exact consumer bundle.voip. Never reuse old sandbox file or ordinary notifications key. Secure secret provisioning requires separately reviewed action; no reading values from production in this work.
- Signed Consumer app must implement exact native install permit, production App Attest, leased registration, renewal, logout receipt queue, PushKit environment matching production and CallKit preview/bind. No JS app JWT crosses bridge. Test physical signing/provisioning with Apple production entitlement and server trust before approval.

## Rollout & recovery gates (NO-GO until each verified)
A. Independent review of migrations, key/receipt storage, launch permissions, route and callback security, full-schema replay and backup. Only then explicitly authorize migrations (order above) separately from code and flags. Verify exact DB role grants, no anonymous access, no public token/receipt data. Do not accept status alone as migration proof.
B. Deploy exact combined code with all new flags OFF and verify existing text, maintenance, private foreground/CallKit and backend runtime health without entering any new native path. Compare exact release and migration evidence; no production application audience expansion.
C. Separately approved dedicated production configuration. Exact private canary only, approved test account and signed device. Incrementally verify normal sign-in -> current selected home -> one-use permit -> Apple real App Attest -> encrypted token and lease -> online logout, offline local cleanup/receipt replay, epoch denial. No call send yet; keep runtime native delivery and handoff OFF. Ensure denied wrong tenant, wrong install, wrong audience, duplicate login and replays; production APNs acceptance is not successful ring/answer.
D. Only after C and signed client evidence, enable exact delivery/handoff for one approved interval and run controlled Facility web→Consumer native test: foreground, locked/background, verified pre-answer caller, named Phone Recents, audio two-way, speaker/earpiece/mute/end, missed/cancel/no double ring, stale lease/permission denial, terminal exact thread and history. No unrelated account or broad flag. Native outgoing and Facility native are separate workstreams; do not claim both-direction native Recents acceptance yet.
E. Stop on any scope issue, missing PII control, duplicate call, lease/revocation mismatch or failed history. Disable runtime and new native delivery gates first; revoke exact approved generation/lease, invalidate local PushKit and verify no old token/ringing, then disable other new gates. Receipt revocation remains valid after flags off. Retain audit history; don't drop tables, rotate global keys or revert production schema blindly. Restore explicitly approved private pilot only through separate authorization if needed. Offline native delivery expires at most 24 hours after last renewal (earlier canary expiry wins); iOS background refresh not guaranteed; this is private acceptance limit, not global UX.

Never treat this checklist as approval to deploy or enable. Public release remains blocked by actual native end-to-end, production outgoing/Facility app, general durable ownership/topology and multiple devices/homes, missed-call production notification and recovery, native offline UX, and app-store review.
