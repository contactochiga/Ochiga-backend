// Keep signaling diagnostics distinct from call history. No actor, home, call,
// or socket IDs, no SDP/ICE, and no provider errors enter operational logs.
const reasons = new Set([
  "not_available", "test_session_already_enabled", "not_registered",
  "call_in_progress", "retry_later", "resident_not_ready", "call_unavailable",
  "rtc_unavailable", "temporarily_unavailable", "unanswered", "declined",
  "cancelled", "hangup", "disconnected", "no_longer_authorized",
  "pilot_timeout", "pilot_expired",
]);
const commands = new Set(["register", "start", "accept", "decline", "hangup"]);
type LogField = { stage: string; surface?: "facility" | "consumer"; result: string; reason?: string };
const allowedReason = (value: unknown) => typeof value === "string" && reasons.has(value) ? value : "other";

export function pilotCommandLog(event: string, surface: "facility" | "consumer", result: { ok: boolean; error?: string }): LogField | null {
  if (!commands.has(event)) return null;
  return result.ok ? { stage: event, surface, result: "ok" } : { stage: event, surface, result: "unavailable", reason: allowedReason(result.error) };
}

export function pilotStateLog(event: string, value: Record<string, unknown>): LogField | null {
  // Each accepted or ended event is published to both participants. Log it
  // separately at bounded pilot volume rather than tracking participant IDs.
  if (event === "internal-call:incoming") return { stage: "incoming", result: "offered" };
  if (event !== "internal-call:state") return null;
  if (value.state === "accepted") return { stage: "accepted", result: "signaling_allowed" };
  if (value.state === "ended") return { stage: "ended", result: "closed", reason: allowedReason(value.reason) };
  return null;
}
