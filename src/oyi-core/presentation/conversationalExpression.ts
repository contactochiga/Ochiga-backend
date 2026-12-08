/** Pure expression helpers. No authorization, state changes or evidence inference. */
export function deviceApprovalExpression(target: string, requested: boolean | null | undefined, channel?: string | null): string {
  const label = target.trim() || "the selected device";
  const subject = channel?.trim() ? `${channel.trim()} on ${label}` : label;
  if (requested === true || requested === false) return `Shall I turn ${requested ? "on" : "off"} ${subject}?`;
  return `Please specify what you want me to do with ${subject}. No command has been sent.`;
}

export function deviceOutcomeExpression(target: string, status: string, safeError?: string | null): string {
  const label = target.trim() || "the selected device";
  switch (status) {
    case "confirmed": return `The requested device state for ${label} was confirmed.`;
    case "unobservable": return `The command for ${label} was accepted, but I couldn't verify its final physical effect.`;
    case "provider_accepted": return `The provider accepted the command for ${label}. Its resulting state is not yet confirmed.`;
    case "failed":
    case "provider_rejected":
    case "timed_out": return `I couldn't complete the command for ${label}.${safeError ? " " + safeError.trim() : ""}`;
    default: return `I haven't confirmed the outcome for ${label}.`;
  }
}
