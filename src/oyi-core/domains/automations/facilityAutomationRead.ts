import { supabaseAdmin } from "../../../supabase/supabaseClient";
import { hasPermission } from "../../../core/foundation/permissions";
import { actorHasFacilityReadScope } from "../../../intelligence-core/permissionEngine";
import { facilityAutomationInventoryIntent, type InventoryFilter } from "../../interpretation/facilityAutomationInventoryIntent";
import type { CapabilityContext } from "../../contracts/capability";
import type { IntelligenceFact } from "../../contracts/canonicalConversation";

const LIMIT = 50;
type RuleKind = "scheduled" | "event-triggered";

function checkedEstate({ actor, oisContext, input }: CapabilityContext) {
  if (!actor || input.surface !== "facility" || oisContext?.surface !== "facility" ||
      oisContext.actor_id !== actor.id || !oisContext.estate_id || oisContext.estate_id !== actor.estate_id ||
      (input.estate_id && input.estate_id !== oisContext.estate_id) ||
      actor.home_id || oisContext.home_id || input.home_id ||
      !actorHasFacilityReadScope(oisContext.role) || !actorHasFacilityReadScope(actor.role) ||
      !hasPermission(actor, "devices.read")) return null;
  return oisContext.estate_id;
}

function fact(estateId: string | null, kind: RuleKind, state: "confirmed" | "unavailable", row?: Record<string, unknown>): IntelligenceFact {
  const id = String(row?.id || kind);
  const label = typeof row?.name === "string" ? row.name.replace(/\s+/g, " ").trim().slice(0, 120) : "";
  const enabled = typeof row?.enabled === "boolean" ? row.enabled : null;
  const source = kind === "scheduled" ? "consumer_automations" : "facility_automation_event_rules";
  return {
    fact_id: `facility-rule:${kind}:${id}`, domain: "automations", fact_type: "facility_automation_rule",
    scope: { estate_id: estateId, home_id: null, room_id: null },
    object: { object_type: "automation", canonical_id: id, label: label || "Automation rule" },
    statement: state === "unavailable" ? `${kind} rule records are unavailable.` : `${label || "Automation rule"}: ${enabled === null ? "state unavailable" : enabled ? "enabled" : "paused"}.`,
    value: { kind, label, enabled },
    previous_value: null, occurred_at: null, observed_at: new Date().toISOString(),
    source_type: "database", source_id: row ? id : null, truth_state: state, confidence: state === "confirmed" ? 0.95 : 0,
    freshness: typeof row?.updated_at === "string" ? row.updated_at : "unknown",
    privacy_class: "building_operational", permissions: ["devices.read"], evidence: [{ type: source, id: row ? id : undefined }],
  };
}

// Read the same canonical tables as Facility Automation, but never request
// stored actions, trigger payloads, approvals or contact details in chat.
export async function loadFacilityAutomationInventory(context: CapabilityContext): Promise<IntelligenceFact[]> {
  const estateId = checkedEstate(context);
  const filter = facilityAutomationInventoryIntent(context.resolvedTurn.semantic_frame.normalizedText);
  const sources = [{ kind: "scheduled", table: "consumer_automations" }, { kind: "event-triggered", table: "facility_automation_event_rules" }] as const;
  const facts = await Promise.all(sources.map(async ({ kind, table }) => {
    if (!estateId || !filter) return [fact(estateId, kind, "unavailable")];
    try {
      let query = supabaseAdmin.from(table)
        .select(kind === "scheduled" ? "id,estate_id,surface,name,enabled,updated_at" : "id,estate_id,name,enabled,updated_at")
        .eq("estate_id", estateId);
      if (kind === "scheduled") query = query.eq("surface", "facility");
      if (filter !== "all") query = query.eq("enabled", filter === "enabled");
      const { data, error } = await query.order("created_at", { ascending: false }).limit(LIMIT);
      if (error || !Array.isArray(data) || data.some(row => {
        const candidate = row as unknown as Record<string, unknown>;
        return !candidate.id || candidate.estate_id !== estateId || typeof candidate.enabled !== "boolean" ||
          (kind === "scheduled" && candidate.surface !== "facility");
      })) return [fact(estateId, kind, "unavailable")];
      return data.map(row => fact(estateId, kind, "confirmed", row as unknown as Record<string, unknown>));
    } catch {
      return [fact(estateId, kind, "unavailable")];
    }
  }));
  return facts.flat();
}

export function buildFacilityAutomationInventoryAnswer(facts: IntelligenceFact[], filter: InventoryFilter) {
  let found = 0;
  let incomplete = false;
  const entries: string[] = [];
  const wording = filter === "all" ? "" : ` ${filter}`;
  for (const kind of ["scheduled", "event-triggered"] as const) {
    const rows = facts.filter(fact => (fact.value as Record<string, unknown>).kind === kind);
    if (rows.some(row => row.truth_state === "unavailable")) {
      incomplete = true;
      entries.push(`${kind === "scheduled" ? "Scheduled" : "Event-triggered"} rule records are unavailable.`);
      continue;
    }
    found += rows.length;
    const labels = rows.slice(0, 3).map(row => row.statement).join(" ");
    entries.push(`${rows.length >= LIMIT ? "At least " : ""}${rows.length}${wording} ${kind} rule${rows.length === 1 ? "" : "s"} in Facility.${labels ? ` ${labels}` : ""}`);
  }
  return {
    status: incomplete ? "unavailable" as const : found ? "answered" as const : "empty" as const,
    answer: "This report covers custom Facility rules only. It does not include the built-in rules labeled System-managed in the Automation workspace. " +
      entries.join(" ") + " Enabled means configured to run, not that it has run successfully.",
  };
}
