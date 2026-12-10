import { supabaseAdmin } from "../supabase/supabaseClient";
import { platformRoleForMembershipRole } from "./estateMembershipRoles";

const OFFICIAL_ROLES = new Set(["estate_admin", "facility_manager", "security_operator", "maintenance_operator"]);
const OFFICIAL_CATEGORIES = new Set(["announcement", "notice", "maintenance", "security", "service", "event", "live"]);

export function isOfficialCommunityPublication(category: unknown, role: unknown): boolean {
  return OFFICIAL_CATEGORIES.has(String(category || "").trim().toLowerCase()) &&
    OFFICIAL_ROLES.has(String(role || "").trim().toLowerCase());
}

export async function loadCommunityEstateRoles(estateId: string, authorIds: string[]): Promise<Map<string, string>> {
  const roles = new Map<string, string>();
  if (!authorIds.length) return roles;
  const { data, error } = await supabaseAdmin.from("estate_memberships")
    .select("user_id,role").eq("estate_id", estateId).eq("status", "active").in("user_id", authorIds);
  if (error) throw error;
  for (const row of data || []) {
    const id = String(row.user_id || "");
    if (id) roles.set(id, platformRoleForMembershipRole(String(row.role || "")));
  }
  return roles;
}
