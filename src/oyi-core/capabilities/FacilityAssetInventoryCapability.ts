import { canFacilityViewDevice, deviceOwnershipClass, isFacilityActor } from "../../services/deviceProjectionService";
import { supabaseAdmin } from "../../supabase/supabaseClient";
import type { CapabilityContext } from "../contracts/capability";
import { estateScope, evidenceFromFact, factsFromEvidence, readModule, readRequirement, resultPresentation } from "./ReadCapabilityModules";

const permissions = ["devices.read"] as const;

async function collect(context: CapabilityContext) {
  const actor = context.actor;
  const scope = context.oisContext;
  const estateId = scope?.estate_id;
  if (!actor?.id || scope?.actor_id !== actor.id || !estateId || scope.home_id ||
      context.resolvedTurn.scope.estate_id !== estateId || context.resolvedTurn.scope.home_id ||
      !isFacilityActor(actor)) return [];
  const scopedActor = { ...actor, estate_id: estateId };
  let inventory: { count: number; names: string[] } | null = null;
  try {
    // Match the Assets registry source and visibility policy, not the Consumer
    // device loader. No live state, home names, identifiers or credentials are
    // exposed. Policy-only fields are never included in conversation evidence.
    const result = await supabaseAdmin.from("devices")
      .select("estate_id,name,home_id,ownership_class,owner_user_id,provider_connection_id,visibility_policy,technical_visibility:metadata->oyi->>technical_visibility")
      .eq("estate_id", estateId).order("updated_at", { ascending: false }).limit(1000);
    if (!result.error && result.data && result.data.length < 1000) {
      const visible = result.data.map(row => ({
        ...row,
        metadata: { oyi: { technical_visibility: row.technical_visibility } },
      })).filter(row => {
        if (!canFacilityViewDevice(row, scopedActor)) return false;
        if (row.owner_user_id || row.provider_connection_id && row.home_id) return false;
        return ["building_managed", "facility_private"].includes(deviceOwnershipClass(row));
      });
      inventory = { count: visible.length, names: visible.slice(0, 8).map(row => String(row.name || "Unnamed asset").replace(/[\r\n\t]/g," ").slice(0,100)) };
    }
  } catch { /* A failed or incomplete read is not an empty registry. */ }
  return [evidenceFromFact({
    fact_id: "facility-assets:" + context.resolvedTurn.request_id,
    domain: "devices", fact_type: "facility_asset_inventory",
    scope: { estate_id: estateId, home_id: null, room_id: null },
    object: null,
    statement: inventory ? "Verified facility-managed assets in the selected estate: " + inventory.count + "." : "A complete registered Facility asset inventory could not be verified.",
    value: inventory, previous_value: null, occurred_at: null, observed_at: new Date().toISOString(),
    source_type: "database", source_id: null,
    truth_state: inventory ? "confirmed" : "unavailable", confidence: inventory ? 1 : 0, freshness: inventory ? "fresh" : "unavailable",
    permissions: [...permissions], privacy_class: "resident_private", evidence: [],
  })];
}

export function buildFacilityAssetInventoryCapability() {
  return readModule({
    key: "devices.facility_assets.read", domain: "devices", operations: ["facility.assets.inventory"],
    supportedSurfaces: ["facility"], permissions: [...permissions], scopeRequirements: estateScope,
    evidenceRequirements: [readRequirement("devices", "facility_asset_inventory")],
    supports: frame => frame.domain === "devices" && frame.operation === "facility.assets.inventory" && !frame.mutationIntent,
    collect,
    answer: (_context, evidence) => {
      const fact = factsFromEvidence(evidence)[0];
      const inventory = fact?.truth_state === "confirmed" ? fact.value as {count:number; names:string[]} : null;
      return {
        status: inventory ? "answered" : fact ? "unavailable" : "permission_restricted",
        answer: !inventory
          ? fact ? "I couldn’t verify the full Facility asset inventory. Check the Assets registry." : "Select an authorized facility to check its asset inventory."
          : inventory.count === 0 ? "No facility-managed assets are registered in this estate. Resident devices and unregistered discoveries are not included."
          : [`${inventory.count} registered facility-managed asset${inventory.count === 1 ? "" : "s"} in this estate.`,
            ...(inventory.count > inventory.names.length ? ["Showing the first " + inventory.names.length + "; open Assets for the full list."] : []),
            ...inventory.names.map(name => "• " + name),
            "Resident devices and unregistered discoveries are not included. This is a registry list, not a live device status check."].join("\n"),
        presentation_policy: resultPresentation("text"),
      };
    },
  });
}
