import { supabaseAdmin } from "../../supabase/supabaseClient";
import type { CapabilityContext } from "../contracts/capability";
import type { SemanticFrame } from "../contracts/semanticFrame";
import { estateScope, evidenceFromFact, factsFromEvidence, readModule, readRequirement, resultPresentation } from "./ReadCapabilityModules";

export function isFacilityUnreadNotificationRead(frame: SemanticFrame): boolean {
  return frame.domain === "notifications" && frame.operation === "list" && !frame.mutationIntent &&
    /^(?:(?:oyi[,:]?|please) +)*(?:how many|show(?: me)?|list|check|what are|do i have any|any) +(?:my +)?(?:recent +)?unread +notifications?(?: +do i have| +are there| +(?:in|for) (?:this|the active|my) (?:estate|facility))?[?.!]?$/i
      .test(frame.rawText.trim().replace(/\s+/g, " "));
}

async function collectUnreadNotificationCount(context: CapabilityContext) {
  const scope = context.oisContext;
  const actor = context.actor;
  const estateId = scope?.estate_id;
  if (!actor?.id || scope?.actor_id !== actor.id || !estateId || scope.home_id ||
      context.resolvedTurn.scope.estate_id !== estateId || context.resolvedTurn.scope.home_id) return [];

  let count: number | null = null;
  try {
    // Same visibility/status semantics as Facility's /notifications?unread=true.
    // HEAD asks for counts only, with no item content or database writes.
    const result = await supabaseAdmin.from("notifications").select("id", { head: true, count: "exact" })
      .eq("user_id", actor.id)
      .or(`estate_id.is.null,estate_id.eq.${estateId}`)
      .is("home_id", null)
      .or("status.is.null,status.neq.read");
    if (!result.error && typeof result.count === "number" && Number.isSafeInteger(result.count) && result.count >= 0) count = result.count;
  } catch { /* Treat failures as unknown, not zero. */ }

  return [evidenceFromFact({
    fact_id: "facility-unread-notifications:" + context.resolvedTurn.request_id,
    domain: "notifications",
    fact_type: "notification_inbox",
    scope: { estate_id: estateId, home_id: null, room_id: null },
    object: null,
    statement: count === null ? "Facility unread notification count is unavailable." : "Unread notifications in your Facility inbox: " + count + ".",
    value: count,
    previous_value: null,
    occurred_at: null,
    observed_at: new Date().toISOString(),
    source_type: "database",
    source_id: null,
    truth_state: count === null ? "unavailable" : "confirmed",
    confidence: count === null ? 0 : 1,
    freshness: count === null ? "unavailable" : "fresh",
    permissions: ["notifications.read"],
    privacy_class: "resident_private",
    evidence: [],
  })];
}

export function buildFacilityUnreadNotificationsCapability() {
  return readModule({
    key: "notifications.facility_unread.read",
    domain: "notifications",
    operations: ["list"],
    supportedSurfaces: ["facility"],
    permissions: ["notifications.read"],
    scopeRequirements: estateScope,
    evidenceRequirements: [readRequirement("notifications", "notification_inbox")],
    supports: isFacilityUnreadNotificationRead,
    collect: collectUnreadNotificationCount,
    answer: (_context, evidence) => {
      const fact = factsFromEvidence(evidence)[0];
      const count = fact?.truth_state === "confirmed" && typeof fact.value === "number" ? fact.value : null;
      return {
        status: count !== null ? "answered" : fact ? "unavailable" : "permission_restricted",
        answer: count !== null
          ? `You have ${count} unread notification${count === 1 ? "" : "s"} in your Facility inbox. Nothing was marked as read. Open Notifications for individual items.`
          : fact ? "I couldn’t verify your unread Facility notifications. Nothing was marked as read."
          : "Select an authorized facility to check your unread notifications.",
        presentation_policy: resultPresentation("text"),
      };
    },
  });
}
