import { supabaseAdmin } from "../../supabase/supabaseClient";
import { actorHasFacilityReadScope } from "../../intelligence-core/permissionEngine";
import type { CapabilityContext } from "../contracts/capability";
import { facilityOccupancyIntent } from "../interpretation/facilityOccupancyIntent";
import { estateScope, evidenceFromFact, factsFromEvidence, readModule, readRequirement, resultPresentation } from "./ReadCapabilityModules";

const limit = 200;
const membershipLimit = 1000;
type Summary = { homes: number; occupied: number; pending: number; vacant: number };
function summary(homeIds: string[], rows: { home_id: string; status: string }[], invitations: {home_id:string; status:string; expires_at:string}[]): Summary {
  const active = new Set(rows.filter(r => r.status?.toLowerCase() === "active").map(r => r.home_id));
  const invited = new Set(invitations.filter(r=>r.status==="pending" && new Date(r.expires_at).getTime()>Date.now()).map(r=>r.home_id));
  const occupied = homeIds.filter(id => active.has(id)).length;
  const pending = homeIds.filter(id => !active.has(id) && invited.has(id)).length;
  return { homes: homeIds.length, occupied, pending, vacant: homeIds.length - occupied - pending };
}

async function collect(context: CapabilityContext) {
  const { actor, oisContext: scope, resolvedTurn, input } = context;
  const estate = scope?.estate_id;
  if (!actor?.id || input.surface !== "facility" || scope?.surface !== "facility" ||
      scope.actor_id !== actor.id || !estate || actor.estate_id !== estate ||
      scope.home_id || resolvedTurn.scope.home_id || resolvedTurn.scope.estate_id !== estate ||
      !actorHasFacilityReadScope(actor.role) || !actorHasFacilityReadScope(scope.role)) return [];
  let occupancy: Summary | null = null;
  try {
    const membership = await supabaseAdmin.from("estate_memberships").select("status")
      .eq("estate_id", estate).eq("user_id", actor.id).maybeSingle();
    if (membership.error) throw membership.error;
    if (membership.data?.status !== "active") return [];
    const homes = await supabaseAdmin.from("homes").select("id,estate_id").eq("estate_id", estate).limit(limit + 1);
    if (homes.error || !Array.isArray(homes.data) || homes.data.length > limit ||
      homes.data.some(row => !row.id || row.estate_id !== estate)) throw new Error("Occupancy inventory unavailable");
    const ids = homes.data.map(row => row.id);
    if (!ids.length) occupancy = summary([], [], []);
    else {
      // Canonical membership plus unexpired invitation status only; no identity or codes.
      const members = await supabaseAdmin.from("home_memberships").select("home_id,status")
        .in("home_id", ids).limit(membershipLimit);
      if (members.error || !Array.isArray(members.data) || members.data.length >= membershipLimit ||
          members.data.some(row => !ids.includes(row.home_id))) throw new Error("Occupancy membership evidence unavailable");
      const invites = await supabaseAdmin.from("invites").select("home_id,status,expires_at")
        .eq("estate_id",estate).in("home_id",ids).eq("status","pending").limit(membershipLimit);
      if (invites.error || !Array.isArray(invites.data) || invites.data.length >= membershipLimit ||
          invites.data.some(row=>!ids.includes(row.home_id))) throw new Error("Occupancy invitation evidence unavailable");
      occupancy = summary(ids, members.data, invites.data);
    }
  } catch { /* Preserve unknown rather than composing a spurious vacancy count. */ }

  return [evidenceFromFact({
    fact_id: `facility-occupancy:${resolvedTurn.request_id}`, domain: "global", fact_type: "facility_occupancy",
    scope: { estate_id: estate, home_id: null, room_id: null }, object: null,
    statement: occupancy ? "Verified Buildings registry totals." : "Complete Buildings occupancy totals could not be verified.",
    value: occupancy, previous_value: null, occurred_at: null, observed_at: new Date().toISOString(),
    source_type: "database", source_id: null, truth_state: occupancy ? "confirmed" : "unavailable",
    confidence: occupancy ? 1 : 0, freshness: occupancy ? "fresh" : "unavailable",
    privacy_class: "building_operational", permissions: ["homes.read"], evidence: [],
  })];
}

export function buildFacilityOccupancyCapability() {
  return readModule({
    key: "facility.occupancy.read", domain: "global", operations: ["facility.occupancy"], supportedSurfaces: ["facility"],
    permissions: ["homes.read"], scopeRequirements: estateScope,
    evidenceRequirements: [readRequirement("global", "facility_occupancy")],
    supports: frame => frame.operation === "facility.occupancy" && !frame.mutationIntent && facilityOccupancyIntent(frame.rawText),
    collect,
    answer: (_ctx, envelope) => {
      const fact = factsFromEvidence(envelope)[0];
      const value = fact?.truth_state === "confirmed" ? fact.value as Summary : null;
      return {
        status: value ? "answered" : fact ? "unavailable" : "permission_restricted",
        answer: value
          ? `Buildings registry: ${value.homes} homes, ${value.occupied} marked occupied, ${value.pending} pending activation, and ${value.vacant} marked vacant. This is based on membership and current invitation status, not physical presence.`
          : fact ? "I couldn't verify complete Buildings occupancy totals. I won't report missing records as vacant." : "Select an authorized facility to check the Buildings registry.",
        presentation_policy: resultPresentation("text"),
      };
    },
  });
}
