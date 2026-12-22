import {maintenanceCommunicationPilot} from "./maintenanceCommunicationPilot";
import {supabaseAdmin} from "../supabase/supabaseClient";
import {jobMessageEnabled,jobTextProductionReadEnabled,jobMessageActive} from "./maintenanceCommunicationActions";
import {hasActiveMaintenanceAuthority} from "./maintenanceAuthority";

export type MaintenanceInboxContext = {
  kind: "maintenance"; request_id: string; title: string | null; contact_state: "active" | "history_only";
};
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export function formatMaintenanceHistoryContext(requestId: string, title: unknown, active=false): MaintenanceInboxContext | null {
  if (!uuid.test(requestId)) return null;
  const clean = typeof title === "string" ? title.replace(/[\p{Cc}\p{Cf}]+/gu," ").replace(/\s+/g," ").trim().slice(0,100) : "";
  return {kind:"maintenance",request_id:requestId,title:clean || null,contact_state:active?"active":"history_only"};
}

/** The UI state is advisory; message INSERT revalidates the exact assignment under lock. */
export async function readMaintenanceInboxContext(input: {
  thread: { id: string; estate_id: string; home_id: string | null; kind: string; title?: unknown; user_a_id: string; user_b_id: string };
  actorId: string; estateId: string; activeHomeId: string | null; surface: unknown;
}): Promise<MaintenanceInboxContext | null> {
  const {thread,actorId,estateId,activeHomeId,surface}=input;
  const pilot=maintenanceCommunicationPilot();
  const production=jobTextProductionReadEnabled();
  const pilotExact=Boolean(pilot&&estateId===pilot.estate&&thread.home_id===pilot.home&&
    thread.user_a_id===pilot.resident&&thread.user_b_id===pilot.technician&&
    actorId===(surface==="consumer"?pilot.resident:pilot.technician));
  if((!pilotExact&&!production)||process.env.OYI_MAINTENANCE_COMMUNICATION_READ_ENABLED!=="true" || thread.kind!=="maintenance" ||
      !thread.home_id || thread.estate_id!==estateId || !["consumer","facility"].includes(String(surface)))return null;
  if(surface==="consumer" ? activeHomeId!==thread.home_id : activeHomeId && activeHomeId!==thread.home_id)return null;
  const [bind,home,member]=await Promise.all([
    supabaseAdmin.from("maintenance_communication_bindings").select("request_id,resident_id,technician_id,revoked_at")
      .eq("thread_id",thread.id).eq("estate_id",estateId).eq("home_id",thread.home_id).maybeSingle(),
    supabaseAdmin.from("homes").select("id").eq("id",thread.home_id).eq("estate_id",estateId).maybeSingle(),
    supabaseAdmin.from("dm_thread_members").select("user_id").eq("thread_id",thread.id)
      .eq("estate_id",estateId).eq("home_id",thread.home_id).eq("user_id",actorId).eq("is_active",true).maybeSingle(),
  ]);
  if(bind.error||home.error||member.error)throw Object.assign(new Error("Job conversation availability could not be verified"),{statusCode:503});
  const b=bind.data;
  if(!b||(!production&&b.request_id!==pilot?.request)||!home.data||!member.data||b.resident_id!==thread.user_a_id||b.technician_id!==thread.user_b_id)return null;
  if(surface==="facility"){
    if(actorId!==b.technician_id||!await hasActiveMaintenanceAuthority(estateId,actorId))return null;
  }else{
    if(actorId!==b.resident_id)return null;
    const resident=await supabaseAdmin.from("home_memberships").select("user_id").eq("home_id",thread.home_id)
      .eq("user_id",actorId).eq("status","active").maybeSingle();
    if(resident.error)throw Object.assign(new Error("Home membership could not be verified"),{statusCode:503});
    if(!resident.data)return null;
  }
  if(!production)return formatMaintenanceHistoryContext(b.request_id,thread.title,jobMessageEnabled()&&b.revoked_at===null);
  const users=await supabaseAdmin.from("users").select("id").in("id",[b.resident_id,b.technician_id]).eq("account_status","active");
  if(users.error)throw Object.assign(new Error("Job participant availability could not be verified"),{statusCode:503});
  const ids=new Set((users.data||[]).map(u=>u.id));
  if(!ids.has(actorId))return null;
  if(!jobMessageEnabled()||b.revoked_at!==null)return formatMaintenanceHistoryContext(b.request_id,thread.title);
  const [job,resident,technician,members]=await Promise.all([
    supabaseAdmin.from("maintenance_requests").select("resident_id,assigned_to,status")
      .eq("id",b.request_id).eq("estate_id",estateId).eq("home_id",thread.home_id).maybeSingle(),
    supabaseAdmin.from("home_memberships").select("user_id").eq("home_id",thread.home_id)
      .eq("user_id",b.resident_id).eq("status","active").maybeSingle(),
    hasActiveMaintenanceAuthority(estateId,b.technician_id),
    supabaseAdmin.from("dm_thread_members").select("user_id").eq("thread_id",thread.id)
      .eq("estate_id",estateId).eq("home_id",thread.home_id).eq("is_active",true)
  ]);
  if(job.error||resident.error||members.error)throw Object.assign(new Error("Job assignment availability could not be verified"),{statusCode:503});
  const memberIds=new Set((members.data||[]).map(m=>m.user_id));
  const active=Boolean(job.data&&jobMessageActive(job.data.status)&&job.data.resident_id===b.resident_id&&job.data.assigned_to===b.technician_id&&
      ids.has(b.resident_id)&&ids.has(b.technician_id)&&resident.data&&technician&&memberIds.size===2&&
      memberIds.has(b.resident_id)&&memberIds.has(b.technician_id));
  return formatMaintenanceHistoryContext(b.request_id,thread.title,active);
}
