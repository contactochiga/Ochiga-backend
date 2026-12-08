// Presentation-only projection of the canonical device-command lifecycle.
// Never infer acceptance from dispatch or verification from generic execution.
export type CommandOutcomeTruth = "failed" | "cancelled" | "timed_out" | "contradicted" | "state_confirmed" | "accepted" | "dispatching" | "recorded";
const normalize = (value: unknown) => String(value ?? "").trim().toLowerCase();
export function commandOutcomeTruth(command: Record<string, unknown>): CommandOutcomeTruth {
  const statuses = [command.final_status, command.status, command.execution_status, command.confirmation_status, command.provider_status].map(normalize);
  const has = (...values: string[]) => values.some(value => statuses.includes(value));
  if (has("state_mismatch") || normalize(command.physical_effect_status) === "contradicted") return "contradicted";
  if (has("provider_rejected", "rejected")) return "failed";
  if (has("cancelled", "canceled")) return "cancelled";
  if (has("confirmation_timed_out", "timed_out", "timeout")) return "timed_out";
  if (has("failed", "error")) return "failed";
  if (has("state_confirmed") || command.verified === true) return "state_confirmed";
  if (has("provider_accepted", "provider_ack_only", "awaiting_state_confirmation") || normalize(command.provider_status) === "accepted") return "accepted";
  if (has("dispatching", "sent", "queued", "accepted_for_processing")) return "dispatching";
  return "recorded";
}
export function commandOutcomeLabel(command: Record<string, unknown>): string {
  switch (commandOutcomeTruth(command)) {
    case "failed": return "Failed";
    case "cancelled": return "Cancelled";
    case "timed_out": return "Verification timed out";
    case "contradicted": return "State mismatch";
    case "state_confirmed": return "Device state confirmed";
    case "accepted": return "Accepted; device state not verified";
    case "dispatching": return "Processing; acceptance not confirmed";
    default: return "Recorded; outcome not confirmed";
  }
}
