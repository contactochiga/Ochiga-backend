import { supabaseAdmin } from "../../../supabase/supabaseClient";
import { actorHasFacilityReadScope } from "../../../intelligence-core/permissionEngine";
import type { CapabilityContext } from "../../contracts/capability";
import type { IntelligenceFact } from "../../contracts/canonicalConversation";

export async function loadFacilityAutomationApprovals(context: CapabilityContext, now = new Date()): Promise<IntelligenceFact> {
  const { actor, input, oisContext } = context;
  const estate = oisContext?.estate_id;
  let count: number | null = null;
  if (estate && actor && actor.id === oisContext?.actor_id && actor.estate_id === estate &&
      input.surface === "facility" && oisContext?.surface === "facility" &&
      actorHasFacilityReadScope(actor.role) && actorHasFacilityReadScope(oisContext.role) &&
      !actor.home_id && !oisContext.home_id && !input.home_id &&
      (!input.estate_id || input.estate_id === estate)) {
    try {
      // Unlike the workspace GET handler, this neither scans visitors nor expires records.
      const result = await supabaseAdmin.from("automation_approvals").select("id", { head: true, count: "exact" })
        .eq("estate_id", estate).eq("status", "pending_approval").gte("expires_at", now.toISOString());
      if (!result.error && typeof result.count === "number" && Number.isSafeInteger(result.count) && result.count >= 0) count = result.count;
    } catch { /* unavailable, never zero */ }
  }
  return {
    fact_id: "facility-pending-automation-approval-count", domain: "automations", fact_type: "facility_pending_automation_approvals",
    scope: { estate_id: estate ?? null, home_id: null, room_id: null }, object: null,
    statement: count === null ? "The pending Facility automation approval count is unavailable." :
      `${count} pending automation approval${count === 1 ? "" : "s"} in this estate's existing queue.`,
    value: { count }, previous_value: null, occurred_at: null, observed_at: now.toISOString(), source_type: "database",
    source_id: null, truth_state: count === null ? "unavailable" : "confirmed", confidence: count === null ? 0 : 0.95,
    freshness: now.toISOString(), privacy_class: "building_operational", permissions: [],
    evidence: [{ type: "automation_approvals" }],
  };
}
