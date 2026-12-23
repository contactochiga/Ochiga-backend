import { supabaseAdmin } from "../supabase/supabaseClient";
import { canonicalRole, hasPermission } from "../core/foundation/permissions";
import { hasVisitorHomeAuthority } from "./visitorLifecycle";

export const SECURITY_DESK_TITLE = "Oyi security desk";
export function isSecurityDeskThread(thread:any) {
  return thread?.kind==="direct" && thread.title===SECURITY_DESK_TITLE;
}
export function isSecurityRole(role:unknown) { return canonicalRole(String(role||""))==="security_operator"; }
export function exactDeskPair(thread:any, members:any[], actorId:string) {
  const a=String(thread?.user_a_id||""),b=String(thread?.user_b_id||"");
  return Boolean(isSecurityDeskThread(thread)&&thread.estate_id&&thread.home_id&&a&&b&&a!==b&&[a,b].includes(actorId)&&
    members.length===2&&new Set(members.map(m=>String(m.user_id))).size===2&&members.every(m=>[a,b].includes(String(m.user_id))&&m.estate_id===thread.estate_id&&m.home_id===thread.home_id&&m.is_active===true));
}
async function activeAccount(id:string,estate:string) {
  const result=await supabaseAdmin.from("users").select("id,role,estate_id,account_status,permission_scopes,full_name,username,avatar_url,profile_image_url").eq("id",id).eq("estate_id",estate).eq("account_status","active").maybeSingle();
  if(result.error)throw result.error;
  return result.data;
}
export async function activeSecurityDesk(estate:string,id:string) {
  if(!estate||!id)return null;
  const [account,membership]=await Promise.all([activeAccount(id,estate),supabaseAdmin.from("estate_memberships").select("role").eq("estate_id",estate).eq("user_id",id).eq("status","active")]);
  if(membership.error)throw membership.error;
  return account&&isSecurityRole(account.role)&&hasPermission(account,"visitors.manage")&&(membership.data||[]).some(m=>isSecurityRole(m.role))?account:null;
}
export async function securityDeskContacts(estate:string) {
  const result=await supabaseAdmin.from("estate_memberships").select("user_id,role").eq("estate_id",estate).eq("status","active");
  if(result.error)throw result.error;
  const candidates=[...new Set((result.data||[]).filter(m=>isSecurityRole(m.role)).map(m=>String(m.user_id)))];
  const desks=(await Promise.all(candidates.map(id=>activeSecurityDesk(estate,id)))).filter(Boolean);
  return desks;
}
export async function uniqueSecurityDesk(estate:string) {
  const desks=await securityDeskContacts(estate);return desks.length===1?desks[0]:null;
}
export async function securityDeskThreadAuthority(thread:any,actorId:string,estate:string,home:string|null,surface?:string) {
  if(!isSecurityDeskThread(thread)||thread.estate_id!==estate||(home&&thread.home_id!==home))return false;
  const result=await supabaseAdmin.from("dm_thread_members").select("user_id,estate_id,home_id,is_active").eq("thread_id",thread.id).eq("is_active",true);
  if(result.error)throw result.error;
  if(!exactDeskPair(thread,result.data||[],actorId))return false;
  const peer=String(thread.user_a_id)===actorId?String(thread.user_b_id):String(thread.user_a_id);
  const deskId=surface==="facility"?actorId:peer;
  const residentId=surface==="facility"?peer:actorId;
  if(surface!=="facility"&&(surface!=="consumer"||home!==thread.home_id))return false;
  const [desk,resident,deskHome]=await Promise.all([activeSecurityDesk(estate,deskId),activeAccount(residentId,estate),
    supabaseAdmin.from("home_memberships").select("id").eq("home_id",thread.home_id).eq("user_id",deskId).eq("status","active").maybeSingle()]);
  if(deskHome.error)throw deskHome.error;
  return Boolean(desk&&resident&&!deskHome.data&& !isSecurityRole(resident.role)&&hasPermission(resident,"community.write")&&await hasVisitorHomeAuthority(resident,estate,thread.home_id));
}
