// Shared writer effects, credential redaction, and scoped historical evidence.
// Database state is authoritative; neither code checks nor a record transition
// imply that any physical gate was operated.
import { supabaseAdmin } from "../supabase/supabaseClient";
import { notifyUser } from "./NotificationService";
import { publishSourceIntelligenceEvent } from "../intelligence-core";
import { createPublicApiError } from "./publicApi";
import { transitionVisitorAccessStatus, visitorCredentialValid, visitorTransitionAllowed, VisitorTransitionSnapshot } from "./visitorAccessTransition";
import { canonicalRole, hasPermission } from "../core/foundation";
import { householdDeniedPermissions } from "../core/foundation/householdPermissions";

const gateRoles = new Set(["estate_admin","facility_manager","security_operator","ochiga_admin","super_admin"]);
const gateMembershipRoles = new Set(["owner","admin","manager","security","estate_admin","facility_manager","security_operator","ochiga_admin","super_admin"]);

export async function hasVisitorGateAuthority(actor:any, estateId:string) {
  if (!actor?.id || !estateId || !gateRoles.has(canonicalRole(actor.role)) || !hasPermission(actor,"visitors.manage")) return false;
  const {data,error}=await supabaseAdmin.from("estate_memberships").select("role").eq("estate_id",estateId).eq("user_id",actor.id).eq("status","active");
  if(error) throw createPublicApiError(503,"visitor_authority_unavailable","Visitor gate authority could not be checked.");
  return (data||[]).some(row=>gateMembershipRoles.has(String(row.role||"").toLowerCase()));
}

export async function hasVisitorHomeAuthority(actor:any,estateId:string,homeId:string,permission:"visitors.create"|"visitors.manage"="visitors.create") {
  if(!actor?.id||!estateId||!homeId||!hasPermission(actor,permission))return false;
  const membership=await supabaseAdmin.from("home_memberships").select("status,permissions").eq("user_id",actor.id).eq("home_id",homeId).maybeSingle();
  if(membership.error)throw createPublicApiError(503,"visitor_authority_unavailable","Visitor home authority could not be checked.");
  if(membership.data?.status!=="active"||householdDeniedPermissions(membership.data.permissions,membership.data.status).includes(permission))return false;
  const home=await supabaseAdmin.from("homes").select("id,estate_id").eq("id",homeId).eq("estate_id",estateId).maybeSingle();
  if(home.error)throw createPublicApiError(503,"visitor_authority_unavailable","Visitor home could not be checked.");
  return !!home.data?.id;
}
export function ownsVisitorPass(row:any,actorId:string) {
 return [row?.created_by,row?.resident_id].some(id=>!!id&&String(id)===actorId);
}
export function visitorResponseRow(row:any,owner=false) {
 if(!row)return row;
 const {access_code,qr_s3_url,...rest}=row;
 return {...rest,access_code:owner&&visitorCredentialValid(row)?access_code:null,qr_s3_url:null};
}
export function visitorCard(row:any) {
 const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
 if(!row||![row.id,row.estate_id,row.home_id].every(x=>typeof x==="string"&&uuid.test(x))||typeof row.visitor_name!=="string"||!row.visitor_name.trim()||row.visitor_name.length>80||/[\p{Cc}\p{Cf}]/u.test(row.visitor_name)||!["active","pending","approved","entered","exited","denied","expired"].includes(row.status))return null;
 return {type:"visitor_pass",version:1,visitor_id:row.id,estate_id:row.estate_id,home_id:row.home_id,visitor_name:row.visitor_name,status:row.status,expires_at:row.expires_at&&Number.isFinite(Date.parse(row.expires_at))?new Date(row.expires_at).toISOString():null,observed_at:new Date().toISOString()};
}

const stateNotes:Record<string,string>={created:"Access request created",verified:"Code verified at gate; entry not yet confirmed",approved:"Access approved",entered:"Visitor entry logged",exited:"Visitor exit logged",denied:"Access denied",expired:"Credential expired",expires:"Scheduled access code expiry"};
type TimelineItem={at:string;type:string;note:string};
function date(value:unknown):string|null{return typeof value==="string"&&Number.isFinite(Date.parse(value))?new Date(value).toISOString():null;}
function point(type:string,at:unknown):TimelineItem|null{
 const d=date(at);
 return d&&stateNotes[type]?{at:d,type,note:stateNotes[type]}:null;
}
const sourceEvents:Record<string,string>={"visitor_access.created":"created","visitor_access.verified":"verified","visitor_access.approved":"approved","visitor_access.used":"entered","visitor_access.entered":"entered","visitor_access.exited":"exited","visitor_access.denied":"denied","visitor_access.expired":"expired"};
export async function readVisitorTimeline(row:any) {
 // Existing ledgers carry canonical source identity; constrain both tenant and
 // home and exact pass source ID. Never infer earlier timestamps from status.
 const events=await supabaseAdmin.from("ochiga_intelligence_events").select("source_event_id,event_type,occurred_at").eq("source_table","visitor_access").eq("estate_id",row.estate_id).eq("home_id",row.home_id).in("source_event_id",Object.keys(sourceEvents).map(key=>`${row.id}:${key}`));
 const timeline = new Map<string,TimelineItem>();
 const add=(type:string,at:unknown)=>{const p=point(type,at);if(p&&!timeline.has(type))timeline.set(type,p);};
 add("created",row.created_at);
 if(!events.error)for(const e of (events.data||[])) {
  // source_event_id is exact, not a prefix or case-insensitive match.
  if(e.source_event_id===`${row.id}:${e.event_type}`)add(sourceEvents[e.event_type],e.occurred_at);
 }
 add("expires",row.expires_at);
 const arrived_at=timeline.get("entered")?.at||null,exited_at=timeline.get("exited")?.at||null;
 const duration_minutes=arrived_at&&exited_at&&Date.parse(exited_at)>=Date.parse(arrived_at)?Math.round((Date.parse(exited_at)-Date.parse(arrived_at))/60000):null;
 const analytics=arrived_at?{visitor_access_id:row.id,estate_id:row.estate_id,home_id:row.home_id,arrived_at,exited_at,duration_minutes}:null;
 return {timeline:[...timeline.values()].sort((a,b)=>Date.parse(a.at)-Date.parse(b.at)),timeline_complete:!events.error&&(!["approved","entered","exited","denied","expired"].includes(row.status)||timeline.has(row.status))&&(!["entered","exited"].includes(row.status)||timeline.has("approved")&&timeline.has("entered")),analytics};
}

export async function readVisitorHomeLabel(row:any) {
 const {data,error}=await supabaseAdmin.from("homes").select("id,name,block,unit").eq("id",row.home_id).eq("estate_id",row.estate_id).maybeSingle();
 return !error&&data?.id===row.home_id?data:null;
}

export async function publishVisitorState(row:any,status:string,actorId:string,source:"consumer"|"facility",at=new Date().toISOString(),automationOrigin=false) {
 const eventType=`visitor_access.${status==="entered"?"used":status}`;
 return publishSourceIntelligenceEvent({source,surface:source,event_type:eventType,category:"visitor",estate_id:row.estate_id,home_id:row.home_id,actor_id:actorId,entity_type:"visitor_access",entity_id:row.id,entity_label:row.visitor_name||"Visitor access",severity:/denied|expired/.test(status)?"attention":"info",title:`${row.visitor_name||"Visitor"} access ${status}`,summary:status==="verified"?"Visitor code was checked at the gate; entry is not recorded.":`Visitor access is ${status}.`,payload:{status:row.status,expires_at:row.expires_at||null,...(["entered","exited"].includes(status)?{recording_mode:"authorized_staff_record",hardware_verified:false}:{})},occurred_at:at,automation_origin:automationOrigin},{source_table:"visitor_access",source_event_id:`${row.id}:${eventType}`});
}
async function notifyVisitorState(row:any,status:string,at:string,extra:Record<string,unknown>={}) {
 const residentId=row.resident_id||row.created_by;
 if(!residentId)return;
 const member=await supabaseAdmin.from("home_memberships").select("status").eq("home_id",row.home_id).eq("user_id",residentId).maybeSingle();
 if(member.error)throw createPublicApiError(503,"visitor_notification_authority_unavailable","Visitor notification recipient could not be checked.");
 if(member.data?.status!=="active")return;
 // Distinct lifecycle states need distinct policy cooldown keys. No bearer
 // credential, phone, QR or guest-link URL goes to any notification channel.
 const title=status==="created"?"New Visitor Created":status==="verified"?"Visitor Code Checked":`Visitor ${status[0].toUpperCase()+status.slice(1)}`;
 const message=status==="verified" ? "A visitor code was checked at the gate. Entry has not been recorded." : `Visitor "${row.visitor_name}" ${status}.`;
 const result=await notifyUser(residentId,{title,message,type:"visitor",entityId:row.id,payload:{kind:`visitor_access.${status}`,visitorId:row.id,visitor_id:row.id,estate_id:row.estate_id,home_id:row.home_id,status:row.status,at,...extra}});
 if(result?.error)throw createPublicApiError(503,"visitor_notification_unavailable","Visitor notification could not be recorded.");
}
export async function recordVisitorCodeCheck(row:any,actorId:string) {
 const at=new Date().toISOString();
 const publication=await publishVisitorState(row,"verified",actorId,"facility",at);
 // Event-store uniqueness distinguishes the first real code check from repeats.
 if(publication?.ok&&"event" in publication&&publication.event){try{await notifyVisitorState(row,"verified",at);}catch{/* verification remains recorded */}}
 return publication?.ok===true;
}
export async function recordVisitorCreated(row:any,actorId:string) {
 const at=date(row.created_at)||new Date().toISOString();
 await publishVisitorState(row,"created",actorId,"consumer",at);
 await notifyVisitorState(row,"created",at);
}

export type VisitorLifecycleResult={row:any;applied:boolean;analytics:any|null;durationMinutes:number|null;effectsComplete:boolean};
export async function applyVisitorLifecycle(row:any,target:string,actorId:string,source:"consumer"|"facility",reviewed?:VisitorTransitionSnapshot,automationOrigin=false):Promise<VisitorLifecycleResult> {
 if(!row?.id||!row.estate_id||!row.home_id||!row.visitor_name||!visitorTransitionAllowed(String(row.status),target))
   throw createPublicApiError(409,"visitor_state_conflict","Visitor lifecycle transition is not permitted.");
 if((target==="approved"||target==="entered")&&String(row.status)!=="entered"&&!visitorCredentialValid(row))
   throw createPublicApiError(409,"visitor_state_conflict","Visitor credential is expired or invalid.");
 // An existing same-state request may read evidence but never rewrite it.
 if(String(row.status)===target){
  const timeline=await readVisitorTimeline(row);
  return {row,applied:false,analytics:timeline.analytics,durationMinutes:timeline.analytics?.duration_minutes??null,effectsComplete:timeline.timeline_complete};
 }
 const snapshot=reviewed||{estate_id:row.estate_id,home_id:row.home_id,visitor_name:row.visitor_name,status:row.status,expires_at:row.expires_at??null};
 const at=new Date().toISOString();
 const outcome=await transitionVisitorAccessStatus(row.id,[String(row.status)],target,{},snapshot);
 if(outcome.code==="db_error")throw createPublicApiError(500,"visitor_update_failed","Visitor status could not be updated.");
 if(outcome.code==="not_found")throw createPublicApiError(404,"visitor_not_found","Visitor not found");
 if(outcome.code==="conflict")throw createPublicApiError(409,"visitor_state_conflict","Visitor status changed; refresh before retrying.");
 if(outcome.code==="already_in_target")return {row:outcome.row,applied:false,analytics:null,durationMinutes:null,effectsComplete:false};
 const current=outcome.row;
 // Production has no visitor_analytics table. The existing uniquely keyed
 // event ledger is the only source for recorded entry/exit times. Keep
 // the state transition authoritative even if secondary evidence fails.
 let effectsComplete=true;
 try { const publication=await publishVisitorState(current,target,actorId,source,at,automationOrigin);if(!publication?.ok)effectsComplete=false; }catch{effectsComplete=false;}
 let analytics:any=null,durationMinutes:number|null=null;
 try { const evidence=await readVisitorTimeline(current);analytics=evidence.analytics;durationMinutes=analytics?.duration_minutes??null;if(!evidence.timeline_complete)effectsComplete=false; }catch{effectsComplete=false;}
 try{await notifyVisitorState(current,target,at,target==="entered"?{arrivedAt:at}:target==="exited"?{exitedAt:at,...(durationMinutes===null?{}:{durationMinutes})}:{});}catch{effectsComplete=false;}
 return {row:current,applied:true,analytics,durationMinutes,effectsComplete};
}
