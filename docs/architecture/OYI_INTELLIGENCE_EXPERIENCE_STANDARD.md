# Oyi Intelligence Experience Programme — Phase 1
## Canonical expression standard v1
Status: initial implementation baseline, not production acceptance.
Scope: Consumer, Facility, Office, Twin, voice and Watch. Existing UI/UX, styling, navigation, authority, workflows and execution contracts are locked.

### Expression rules
Lead with the answer or outcome; name the authorized target; include only decision-relevant evidence, uncertainty and next steps. Use natural first-person language for Oyi's own actions, never for outcomes it cannot observe. Do not expose internal status keys, ledger terminology or implementation details in ordinary answers. Preserve user-provided names and do not invent identities. Never silently rewrite user-generated messages or quoted records.

### Truth boundaries
Approval is not dispatch. Dispatch is not provider acceptance. Acceptance is not state verification. Verified device state is not necessarily verified physical appliance effect. Saved automation is not a completed future run. Saved message is not delivery or reading. Payment confirmation is not utility fulfilment. Appointment confirmation is not attendance. Partial outcomes must remain partial. Unknown and unavailable evidence are not negative evidence. Do not infer successful execution from the domain, request or generic completion wording.

### Runtime expression
Only actual authoritative stages may be surfaced; no simulated progress or timers. Preserve turn correlation, scope, expiry and terminal action protection. Existing shared interaction primitives remain visually unchanged. Diagnostic information belongs in existing diagnostic channels.

### Existing authorities (reuse, do not duplicate)
- src/oyi-core/contracts/canonicalConversation.ts: truth, resolved turn, presentation policy.
- src/oyi-core/presentation/lifecycleStage.ts: normalized reporting vocabulary.
- src/oyi-core/presentation/actionWorkflowView.ts: cross-source action reporting.
- src/oyi-core/orchestration/ConversationOrchestrator.ts: durable governed continuation.
- src/oyi-core/presentation/conversationAnswerPresentation.ts: evidence-based answers.
- oyi-interaction/src/core/actionTruth.ts and interactionState.ts: client projection, not execution authority.
- Consumer OyiTaskExpression: current task expression; actual streamed stages remain future work.

### Acceptance matrix
Device: distinguish accepted, state verified, physical effect unobservable, failed.
Maintenance: distinguish submitted, proposed appointment, confirmed appointment, attendance and resolution.
Automation: distinguish saved/active, scheduled, running, partial, failed and verified run.
Wallet/utilities: distinguish payment initiation, settlement and fulfilment.
Security/visitors: distinguish permission, access grant and observed access.
Messages/community/Office: distinguish draft, saved, sent, delivered, read and published.
Twin/Edge: distinguish live evidence, inferred, stale, simulated and unavailable.

### Delivery
Phase 1 establishes vocabulary and baseline device expression helpers with isolated tests. Phase 2 migrates domain writers incrementally, then shared client outcome copy and genuine stage transport. Each slice requires contract and replay regressions, existing visual baseline preservation, and authenticated acceptance before production. This document does not certify complete cross-surface coverage.
