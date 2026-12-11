/** Pure expression helpers. No authorization, state changes or evidence inference. */
export function deviceApprovalExpression(target: string, requested: unknown, channel?: string | null): string {
  const label = target.trim() || "the selected device";
  const subject = channel?.trim() ? `${channel.trim()} on ${label}` : label;
  if (requested === true || requested === false) return `Shall I turn ${requested ? "on" : "off"} ${subject}?`;
  return `Please specify what you want me to do with ${subject}. No command has been sent.`;
}

export function deviceOutcomeExpression(target: string, status: string, safeError?: unknown, acceptanceConfirmed = false): string {
  const label = target.trim() || "the selected device";
  switch (status) {
    case "confirmed": return `The requested device state for ${label} was confirmed.`;
    case "unobservable": return acceptanceConfirmed ? `The command for ${label} was accepted, but I couldn't verify its final physical effect.` : `I couldn't verify the outcome for ${label}. Check its state before retrying.`;
    case "provider_accepted": return `The provider accepted the command for ${label}. Its resulting state is not yet confirmed.`;
    case "timed_out": return `Verification timed out for ${label}. Check its state before retrying.`;
    case "failed":
    case "provider_rejected": return `I couldn't complete the command for ${label}.${typeof safeError === "string" && safeError.trim() ? " " + safeError.trim() : ""}`;
    default: return `I haven't confirmed the outcome for ${label}.`;
  }
}

/** Governing capability selects the domain; canonical action status selects the outcome.
 * Confirmation means the domain record was verified, not downstream real-world fulfilment.
 */
export type GovernedExpressionDomain = "community" | "visitor" | "scene" | "automation" | "maintenance" | "message" | "notification";

export function governedOutcomeExpression(domain: GovernedExpressionDomain, operation: string, target: string, status: string, safeError?: unknown): string {
  const label = target.trim() || "the selected record";
  const error = typeof safeError === "string" && safeError.trim() ? " " + safeError.trim() : "";
  if (status === "confirmed") {
    switch (domain) {
      case "visitor": if(operation==="visitor.extend")return `Visitor pass validity extended and verified for ${label}. The access status remains unchanged.`; if(operation==="visitor.deny"||operation==="visitor.revoke")return `Visitor access ${operation==="visitor.revoke"?"revoked":"denied"} and verified for ${label}. No physical entry or exit has been recorded by this action.`; if(operation==="visitor.approve")return `Visitor access approved and verified for ${label}. No gate opening or physical entry has been verified.`; return `Visitor pass created and verified for ${label}. Open Visitors to view or share the access credential. No physical entry or invitation delivery has been verified.`;
      case "scene": {
        const outcomes: Record<string,string> = {"scene.create": `${label} was created. No device command was sent.`, "scene.edit": `${label} was renamed.`, "scene.delete": `${label} was deleted.`, "scene.run": `All recorded device actions for ${label} completed. Physical appliance effects were not independently verified.`};
        return outcomes[operation] || `I confirmed the saved scene change for ${label}.`;
      }
      case "automation": {
        const outcomes: Record<string, string> = {
          "automation.create": `${label} is created and active. Its future scheduled runs have not happened yet.`,
          "automation.edit": `${label} has been updated.`,
          "automation.pause": `${label} is paused.`,
          "automation.resume": `${label} is active again.`,
          "automation.delete": `${label} has been deleted.`,
        };
        return outcomes[operation] || `I confirmed the saved automation change for ${label}.`;
      }
      case "community": if(operation==="community.comment.create")return `Your reply to ${label} was posted and verified.`; if(operation==="community.reaction.like")return `Your like on ${label} was saved and verified.`; return `Your post was published to your estate community and verified. Open Community to view it.`;
      case "message": return `Your message to ${label} was saved to the conversation. Delivery and reading are not yet verified.`;
      case "notification": return `${label} was marked as read.`;
      case "maintenance": {
        const outcomes: Record<string, string> = {
          "maintenance.request.create": `Maintenance request submitted: ${label}.`,
          "maintenance.review.verify": `Resolution confirmed for ${label}.`,
          "maintenance.review.reopen": `Maintenance request reopened: ${label}.`,
          "maintenance.appointment.confirm": `Appointment confirmed for ${label}.`,
          "maintenance.appointment.reschedule": `Rescheduling requested for ${label}.`,
        };
        return outcomes[operation] || `I confirmed the saved maintenance change for ${label}.`;
      }
    }
  }
  const location = { community: "Community", visitor: "Visitors", scene: "Scenes", automation: "Automation", maintenance: "Maintenance", message: "Messages", notification: "Notifications" }[domain];
  if (status === "unobservable" || status === "timed_out") {
    return `I couldn't verify the outcome for ${label}. Check ${location} before retrying.`;
  }
  if (status === "partial") return `Only part of the action for ${label} completed. Review ${location} for details.`;
  if (status === "cancelled" || status === "superseded") return `The pending action for ${label} is closed.`;
  if (status === "failed" || status === "provider_rejected" || status === "state_mismatch") return `I couldn't complete the action for ${label}.${error}`;
  return `I haven't confirmed the outcome for ${label}.`;
}

export type ReviewExpressionDomain = "service" | "visitor" | "security" | "community" | "scene" | "automation" | "maintenance";

/** The caller supplies the already-authorized proposal summary. This function
 * only composes the question, never approves or executes the proposal. */
export function reviewExpression(domain: ReviewExpressionDomain, target: string, summary: string): string {
  const label = target.trim() || "the selected record";
  const questions: Record<ReviewExpressionDomain, string> = {
    service: "Should I continue with this service request?",
    visitor: "Should I apply that access change?",
    security: "Should I continue with this security action?",
    community: "Should I continue with this message draft?",
    scene: "Should I continue to the scene review?",
    automation: "Should I continue to the automation review?",
    maintenance: "Should I update this request?",
  };
  const fallback: Record<ReviewExpressionDomain, string> = {
    service: `This changes service handling for ${label}.`,
    visitor: `This changes access for ${label}.`,
    security: `This changes security handling for ${label}.`,
    community: `This prepares a communication for ${label}.`,
    scene: `This may run device actions for ${label}.`,
    automation: `This changes automation behavior for ${label}.`,
    maintenance: `This will update ${label}.`,
  };
  const detail = summary.trim() || fallback[domain];
  return `${detail}${/[.!?]$/.test(detail) ? "" : "."} ${questions[domain]}`;
}
