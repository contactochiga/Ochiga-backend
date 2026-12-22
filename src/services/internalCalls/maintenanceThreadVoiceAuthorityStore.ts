import {supabaseAdmin} from "../../supabase/supabaseClient";
import {integratedThreadVoiceEnabled,productionDeviceCanaryAllows,type ThreadVoiceScope} from "./threadVoiceAuthority";
import {maintenanceVoiceLease,verifyMaintenanceThreadVoiceEvidence} from "./maintenanceThreadVoiceAuthority";

/** Job-specific authority requires both the existing standard canary
 * and the independent, exact accepted assignment lease. */
export async function authorizeMaintenanceThreadVoiceFromStore(scope:ThreadVoiceScope){
  const p=maintenanceVoiceLease(process.env);
  if(!p||!integratedThreadVoiceEnabled(process.env)||!productionDeviceCanaryAllows(scope,process.env)||scope.threadId!==p.thread||scope.estateId!==p.estate||scope.homeId!==p.home||
    scope.actorId!==(scope.surface==="consumer"?p.resident:p.technician)||
    scope.peerId!==(scope.surface==="consumer"?p.technician:p.resident))return null;
  const actors=[p.resident,p.technician];
  const [thread,home,estates,household,direct,accounts,assignment,job]=await Promise.all([
    supabaseAdmin.from("dm_threads").select("id,estate_id,home_id,user_a_id,user_b_id,kind,is_archived").eq("id",p.thread).eq("estate_id",p.estate).eq("home_id",p.home).maybeSingle(),
    supabaseAdmin.from("homes").select("id,estate_id").eq("id",p.home).eq("estate_id",p.estate).maybeSingle(),
    supabaseAdmin.from("estate_memberships").select("user_id,estate_id,role,status,permissions").eq("estate_id",p.estate).in("user_id",actors),
    supabaseAdmin.from("home_memberships").select("user_id,home_id,role,status,permissions").eq("home_id",p.home).in("user_id",actors),
    supabaseAdmin.from("dm_thread_members").select("user_id,thread_id,estate_id,home_id,is_active").eq("thread_id",p.thread).eq("estate_id",p.estate).eq("home_id",p.home).eq("is_active",true),
    supabaseAdmin.from("users").select("id,account_status").in("id",actors),
    supabaseAdmin.from("maintenance_communication_bindings").select("assignment_id,request_id,estate_id,home_id,resident_id,technician_id,thread_id,revoked_at,accepted_at,opened_at").eq("assignment_id",p.assignment).eq("thread_id",p.thread).eq("estate_id",p.estate).eq("home_id",p.home).eq("request_id",p.request).maybeSingle(),
    supabaseAdmin.from("maintenance_requests").select("id,estate_id,home_id,resident_id,assigned_to,status").eq("id",p.request).eq("estate_id",p.estate).eq("home_id",p.home).maybeSingle(),
  ]);
  if([thread,home,estates,household,direct,accounts,assignment,job].some(r=>r.error))return null;
  return verifyMaintenanceThreadVoiceEvidence(scope,{thread:thread.data,home:home.data,estates:estates.data||[],household:household.data||[],direct:direct.data||[],accounts:accounts.data||[],assignment:assignment.data,job:job.data},process.env);
}
