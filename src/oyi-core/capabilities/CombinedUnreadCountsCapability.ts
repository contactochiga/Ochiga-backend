import { communicationEvidence, estateScope, factsFromEvidence, homeScope, readModule, readRequirement, resultPresentation } from "./ReadCapabilityModules";

const operation = "communications.unread_counts";

export function buildCombinedUnreadCountsCapability() {
  return readModule({
    key: "communications.unread_counts.read",
    domain: "notifications",
    operations: [operation],
    supportedSurfaces: ["consumer"],
    permissions: ["messages.read", "notifications.read"],
    scopeRequirements: [...homeScope, ...estateScope],
    evidenceRequirements: [
      readRequirement("messages", "relationship_context"),
      readRequirement("notifications", "notification_inbox"),
    ],
    supports: frame => frame.domain === "notifications" && frame.operation === operation && !frame.mutationIntent,
    // Both existing readers reverify the active home and use count-only
    // projections. No notification titles or message bodies are collected.
    collect: async context => (await Promise.all([
      communicationEvidence(context, "messages", true),
      communicationEvidence(context, "notifications", true),
    ])).flat(),
    answer: (_context, evidence) => {
      const facts = factsFromEvidence(evidence);
      const count = (domain: "messages" | "notifications") => {
        const fact = facts.find(item => item.domain === domain && item.truth_state === "confirmed");
        const unread = (fact?.value as { unread?: unknown } | null | undefined)?.unread;
        return typeof unread === "number" && Number.isSafeInteger(unread) && unread >= 0 ? unread : null;
      };
      const messages = count("messages");
      const notices = count("notifications");
      if (!facts.length) return {
        status: "permission_restricted",
        answer: "Select an authorized home to check messages and notifications.",
        presentation_policy: resultPresentation("text"),
      };
      const messageSummary = messages === null
        ? "I couldn’t verify your unread message count."
        : `You have ${messages} unread message${messages === 1 ? "" : "s"} for this home.`;
      const noticeSummary = notices === null
        ? "I couldn’t verify your unread notification count."
        : `From up to 100 recent notifications for this home, ${notices} ${notices === 1 ? "is" : "are"} unread.`;
      return {
        status: messages === null || notices === null ? "unavailable" : "answered",
        answer: `${messageSummary} ${noticeSummary} Nothing was marked as read.`,
        presentation_policy: resultPresentation("text"),
      };
    },
  });
}
