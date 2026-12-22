import type { IntelligenceFact } from "../contracts/canonicalConversation";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const asRecord=(v:unknown):Record<string,unknown>=>v&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:{};
const label=(v:unknown,max=240)=>typeof v==="string"&&v.trim().length>0&&v.trim().length<=max&&!/[\p{Cc}\p{Cf}]/u.test(v)&&!uuid.test(v.trim())?v.trim():null;
const date=(v:unknown)=>typeof v==="string"&&Number.isFinite(Date.parse(v))?new Date(v).toISOString():null;
export function safeMaintenanceAvatar(value:unknown,originValue=process.env.SUPABASE_URL){
  try{const url=new URL(String(value||""));const origin=new URL(originValue||"").origin;
    return url.protocol==="https:"&&url.origin===origin&&!url.username&&!url.password&&!url.search&&!url.hash&&url.pathname.startsWith("/storage/v1/object/public/profile-avatars/")?url.href:null;
  }catch{return null;}
}
/** Presentation of confirmed, server-loaded fact only. No raw actor identity or
 * credentials. Historical cards do not authorize any live operation. */
export function buildMaintenanceResponseCard(fact:IntelligenceFact|null|undefined):Record<string,unknown>|null{
 if(!fact||fact.domain!=="maintenance"||fact.fact_type!=="maintenance_request"||fact.truth_state!=="confirmed"||fact.object?.object_type!=="maintenance_request")return null;
 const id=fact.object.canonical_id,estate=fact.scope.estate_id,home=fact.scope.home_id;
 if(![id,estate,home].every(v=>typeof v==="string"&&uuid.test(v)))return null;
 const v=asRecord(fact.value),title=label(v.title||fact.object.label),status=label(v.status,80),observed=date(fact.observed_at);
 if(!title||!status||!observed)return null;
 const p=asRecord(v.assigned_professional),name=label(p.display_name,100),role=label(p.role,80);
 const contact=name&&role&&typeof p.id==="string"&&uuid.test(p.id)?{id:p.id,name,role,specialization:label(p.specialization,100),avatar_url:safeMaintenanceAvatar(p.avatar_url),verified:true as const}:null;
 const start=date(v.scheduled_at),end=date(v.scheduled_end_at),valid=Boolean(start&&end&&Date.parse(end)>Date.parse(start));
 const closed=/^(completed|resolved|verified|closed|cancelled|canceled|rejected)$/i.test(status);
 const appointmentState=closed?"closed":v.appointment_status==="rescheduling_requested"?"rescheduling_requested":v.appointment_status==="cancelled"?"cancelled":valid&&v.appointment_status==="confirmed"?"confirmed":valid&&v.appointment_status==="proposed"?"proposed":"not_recorded";
 const appointment=appointmentState==="confirmed"||appointmentState==="proposed"?{status:appointmentState,starts_at:start,ends_at:end}:null;
 const c=asRecord(v.communication),message=!!contact&&!closed&&c.can_message===true;
 return {type:"maintenance_request",version:1,request_id:id,estate_id:estate,home_id:home,title,status,priority:label(v.priority,40),observed_at:observed,updated_at:date(v.updated_at),
   lifecycle:{created_at:date(v.created_at),accepted_at:date(v.accepted_at),completed_at:date(v.completed_at),verified_at:date(v.verified_at),closed_at:date(v.closed_at),cancelled_at:date(v.cancelled_at)},contact,contact_state:contact?"verified":v.assigned_to?"unverified":"unassigned",appointment,appointment_state:appointmentState,communication:{message,call:message&&c.can_call===true}};
}
