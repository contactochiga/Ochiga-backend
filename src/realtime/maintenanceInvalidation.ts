import { getIO } from "./io";
import { supabaseAdmin } from "../supabase/supabaseClient";

const OPS=new Set(["owner","admin","manager","estate_admin","facility_manager","maintenance_operator"]);

/** Invalidation only: never broadcast resident details into shared estate rooms. */
export async function emitMaintenanceInvalidation(estateId:string,requestId:string){
 const io=getIO();if(!io||!estateId||!requestId)return;
 const {data:row,error}=await supabaseAdmin.from("maintenance_requests").select("id,estate_id,home_id,resident_id,updated_at").eq("id",requestId).eq("estate_id",estateId).maybeSingle();
 if(error||!row)throw new Error("maintenance_realtime_request_unavailable");
 const ops=await supabaseAdmin.from("estate_memberships").select("user_id,role").eq("estate_id",estateId).eq("status","active");
 if(ops.error)throw new Error("maintenance_realtime_audience_unavailable");
 const audience=new Set<string>((ops.data||[]).filter(m=>OPS.has(String(m.role).toLowerCase())).map(m=>String(m.user_id)));
 if(row.resident_id&&row.home_id){
  const resident=await supabaseAdmin.from("home_memberships").select("id").eq("home_id",row.home_id).eq("user_id",row.resident_id).eq("status","active").maybeSingle();
  if(!resident.error&&resident.data)audience.add(String(row.resident_id));
 }
 const payload={estate_id:row.estate_id,home_id:row.home_id||null,request_id:row.id,updated_at:row.updated_at||null};
 // A staff.manage socket may join another user's room under the legacy subscription
 // contract. Never use room membership as authority for Maintenance delivery.
 const sockets=await io.fetchSockets();
 deliverMaintenanceInvalidation(sockets,audience,payload);
}
export function deliverMaintenanceInvalidation(sockets:Iterable<{data:{user?:{id?:unknown}};emit:(event:string,payload:any)=>unknown}>,audience:ReadonlySet<string>,payload:{estate_id:string;home_id:string|null;request_id:string;updated_at:string|null}){
 for(const socket of sockets){
  const authenticatedId=String(socket.data.user?.id||"");
  if(authenticatedId&&audience.has(authenticatedId))socket.emit("maintenance.updated",payload);
 }
}
export function emitMaintenanceInvalidationSafely(estateId:string,requestId:string){
 void emitMaintenanceInvalidation(estateId,requestId).catch(error=>console.warn("[maintenance-realtime] invalidation failed",requestId,String(error?.message||error)));
}
