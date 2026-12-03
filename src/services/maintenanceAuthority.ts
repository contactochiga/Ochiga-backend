import { supabaseAdmin } from "../supabase/supabaseClient";

const MAINTENANCE_ROLES = new Set(["owner","admin","manager","estate_admin","facility_manager","maintenance_operator"]);
export async function hasActiveMaintenanceAuthority(estateId: string, userId: string): Promise<boolean> {
  if (!estateId || !userId) return false;
  const {data,error}=await supabaseAdmin.from("estate_memberships").select("role").eq("estate_id",estateId).eq("user_id",userId).eq("status","active");
  if(error) throw new Error("Maintenance authority lookup unavailable");
  return (data||[]).some(member=>MAINTENANCE_ROLES.has(String(member.role).toLowerCase()));
}
