/** Public progress vocabulary. No trace metadata, identifiers or outcome claims. */
export const CONVERSATION_PROGRESS_STAGES = [
  "understanding_request", "request_understood", "checking_context", "target_resolved",
  "authority_checked", "checking_evidence", "evidence_loaded", "executing_action",
  "verification_completed", "response_prepared",
] as const;
export type ConversationProgressStage = typeof CONVERSATION_PROGRESS_STAGES[number];
export type ConversationProgressEvent = { stage: ConversationProgressStage; sequence: number };
const mapping: Record<string, ConversationProgressStage> = {
  request_received: "understanding_request",
  turn_normalized: "request_understood",
  workflow_restored: "checking_context",
  turn_resolved: "target_resolved",
  authority_decided: "authority_checked",
  evidence_planned: "checking_evidence",
  evidence_loaded: "evidence_loaded",
  execution_started: "executing_action",
  verification_completed: "verification_completed",
  response_composed: "response_prepared",
};
/** One request owns one observer. Observer errors cannot change execution. */
export function createConversationProgressPublisher(observer?: (event: ConversationProgressEvent) => void) {
  let sequence = 0;
  let previous: ConversationProgressStage | undefined;
  return (traceStage: string) => {
    const stage = Object.prototype.hasOwnProperty.call(mapping, traceStage) ? mapping[traceStage] : undefined;
    if (!observer || !stage || stage === previous || sequence >= 64) return;
    previous = stage;
    try { observer({ stage, sequence: ++sequence }); } catch { /* observational only */ }
  };
}
