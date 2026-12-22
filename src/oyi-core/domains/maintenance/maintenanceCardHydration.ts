import {supabaseAdmin} from "../../../supabase/supabaseClient";
import type {OisContext} from "../../../types/oisContext";
import {maintenanceFactColumns,projectMaintenanceFacts} from "./maintenanceEvidence";
import {buildMaintenanceResponseCard} from "../../presentation/maintenanceResponseCard";
import {projectHomeReadPermissions} from "../../capabilities/readPermissionPolicy";

const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const supervisors=new Set(["owner","admin","manager","estate_admin","facility_manager"]);
const statuses=new Set(["new","open","assigned","accepted","in_progress","blocked","overdue","completed","resolved","verified","closed","cancelled","canceled","rejected"]);
const actions=new Set(["maintenance_created","maintenance_assigned","maintenance_updated","maintenance_appointment_proposed","maintenance_appointment_confirmed","maintenance_appointment_rescheduling_requested","maintenance_appointment_cancelled","resident_verified","resident_reported_unresolved"]);
const safeStatus=(v:unknown)=>typeof v==="string"&&statuses.has(v)?v:null;
const safeAction=(v:unknown)=>typeof v==="string"&&actions.has(v)?v.replace(/^maintenance_/,""):"status_changed";
const date=(v:unknown)=>typeof v==="string"&&Number.isFinite(Date.parse(v))?new Date(v).toISOString():null;
const denied={status:404,body:{error:"Maintenance request not found"}};
const unavailable={status:503,body:{error:"Maintenance detail is unavailable"}};

/** Exact live card read, independent of persisted conversation text or model.
 * The context must already have been authenticated and membership-resolved.
 * A historical card is never an entitlement to a request. */
export async function readExactMaintenanceCard(input:{requestId:string;actorId:string;context:OisContext|null|undefined;deniedPermissions?:string[]}){
  const {requestId,actorId,context}=input;
  if(!context||actorId!==context.actor_id||!uuid.test(actorId)||!uuid.test(requestId)||!context.estate_id||!uuid.test(context.estate_id)||
     !["consumer","facility"].includes(context.surface))return denied;
  if(!projectHomeReadPermissions(context.permissions||[],input.deniedPermissions||[]).includes("maintenance.read"))return denied;
  const estate=context.estate_id,home=context.home_id;
  if(home&&!uuid.test(home))return denied;
  try{
    let q=supabaseAdmin.from("maintenance_requests").select(maintenanceFactColumns).eq("id",requestId).eq("estate_id",estate);
    if(context.surface==="consumer"){
      if(!home)return denied;
      const member=await supabaseAdmin.from("home_memberships").select("user_id").eq("home_id",home).eq("user_id",actorId).eq("status","active").maybeSingle();
      if(member.error)return unavailable;
      if(!member.data)return denied;
      q=q.eq("home_id",home).eq("resident_id",actorId);
    }else{
      const roles=await supabaseAdmin.from("estate_memberships").select("role").eq("estate_id",estate).eq("user_id",actorId).eq("status","active");
      if(roles.error)return unavailable;
      const eligible=(roles.data||[]).map(m=>String(m.role).toLowerCase());
      if(!eligible.some(r=>supervisors.has(r))){
        if(!eligible.includes("maintenance_operator"))return denied;
        q=q.eq("assigned_to",actorId);
      }
      if(home)q=q.eq("home_id",home);
    }
    const {data:row,error}=await q.maybeSingle();
    if(error)return unavailable;
    if(!row||!row.home_id||!uuid.test(row.home_id))return denied;
    const exactHome=await supabaseAdmin.from("homes").select("id").eq("id",row.home_id).eq("estate_id",estate).maybeSingle();
    if(exactHome.error)return unavailable;
    if(!exactHome.data)return denied;
    const [facts,timeline]=await Promise.all([
      projectMaintenanceFacts([row],{estate_id:estate,home_id:row.home_id},actorId,context.surface),
      supabaseAdmin.from("maintenance_request_timeline").select("id,action,from_status,to_status,created_at").eq("maintenance_request_id",requestId).eq("estate_id",estate).order("created_at",{ascending:false}).limit(200)
    ]);
    if(timeline.error)return unavailable;
    const card=buildMaintenanceResponseCard(facts[0]);
    // Recheck row revision after secondary reads: retry from the client if the
    // assignment or lifecycle changed while assembling a snapshot.
    const current=await supabaseAdmin.from("maintenance_requests").select("id,updated_at,assigned_to,resident_id,home_id,status").eq("id",requestId).eq("estate_id",estate).maybeSingle();
    if(current.error)return unavailable;
    if(!current.data||!["updated_at","assigned_to","resident_id","home_id","status"].every(k=>current.data![k as keyof typeof current.data]===row[k as keyof typeof row]))return unavailable;
    if(!card)return unavailable;
    const items=(timeline.data||[]).flatMap(t=>{
      const created_at=date(t.created_at);
      return created_at&&uuid.test(String(t.id))?[{id:t.id,action:safeAction(t.action),from_status:safeStatus(t.from_status),to_status:safeStatus(t.to_status),created_at}]:[];
    }).reverse();
    return {status:200,body:{card,items}};
  }catch{return unavailable;}
}
