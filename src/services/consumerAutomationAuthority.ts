import { supabaseAdmin } from "../supabase/supabaseClient";
import { hasPermission, permissionsForRole } from "../core/foundation";
import { householdDeniedPermissions } from "../core/foundation/householdPermissions";
import { resolveOisContext } from "./context/contextResolutionService";
import type { AuthUser } from "../middleware/auth";

// Background rules use the rule's home, not the creator's currently selected home.
export async function resolveConsumerAutomationAuthority(automation: any) {
  if (!automation.created_by || !automation.estate_id || !automation.home_id) throw new Error("Automation scope or creator missing");
  const {data:user,error}=await supabaseAdmin.from("users").select("id,role,email,permission_scopes").eq("id",automation.created_by).maybeSingle();
  if(error || !user) throw new Error("Automation creator unavailable");
  const {data:membership,error:membershipError}=await supabaseAdmin.from("home_memberships").select("status,permissions").eq("home_id",automation.home_id).eq("user_id",user.id).maybeSingle();
  if(membershipError || membership?.status!=="active") throw new Error("Automation creator no longer has active home membership");
  const denied=householdDeniedPermissions(membership.permissions,membership.status);
  const scopes=Array.isArray(user.permission_scopes)?user.permission_scopes:[];
  const actor={...user,estate_id:automation.estate_id,home_id:automation.home_id,permission_scopes:scopes,household_denied_permissions:denied,permissions:permissionsForRole(user.role,scopes).filter(permission=>!denied.includes(permission))} as AuthUser;
  const context=await resolveOisContext(actor,{surface:"consumer",estate_id:automation.estate_id,home_id:automation.home_id});
  if(context.home_id!==automation.home_id || context.estate_id!==automation.estate_id || !hasPermission(actor,"devices.control")) throw new Error("Current automation authority denied");
  return {actor,req:{user:actor,oisContext:context,headers:{},body:{source:"automation"}}};
}
