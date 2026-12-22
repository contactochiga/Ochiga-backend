import { integratedThreadVoiceEnabled, productionDeviceCanaryAllows, validThreadVoiceScope, type ThreadVoiceScope, type ThreadVoiceEvidence, type VerifiedThreadVoice } from "./threadVoiceAuthority";
import { canonicalRole, permissionsForRole } from "../../core/foundation/permissions";

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const STAFF = new Set(["owner","admin","manager","estate_admin","facility_manager","maintenance_operator"]);
const ACTIVE = new Set(["accepted","in_progress","blocked","overdue"]);
type Job = {id:string;estate_id:string;home_id:string;resident_id:string;assigned_to:string;status:string};
type Assignment = {assignment_id:string;request_id:string;estate_id:string;home_id:string;resident_id:string;technician_id:string;thread_id:string;revoked_at:string|null;accepted_at:string;opened_at:string|null};
type Account = {id:string;account_status:string};
export type MaintenanceVoiceEvidence = ThreadVoiceEvidence & {job:Job|null;assignment:Assignment|null;accounts:Account[]};
export type VerifiedMaintenanceThreadVoice = VerifiedThreadVoice & {maintenance:{requestId:string;assignmentId:string}};

/** Distinct, default-off release gate: ordinary conversation calling cannot enable jobs.
 * Even nonproduction tests require one exact assignment lease, never an estate-wide grant.
 */
export function maintenanceVoiceLease(env:NodeJS.ProcessEnv, now=Date.now()){
  if(env.OYI_MAINTENANCE_VOICE_ENABLED!=="true")return null;
  const p=(env.OYI_MAINTENANCE_VOICE_PILOT||"").split(",");
  if(p.length!==9||!p.slice(0,7).every(v=>UUID.test(v)))return null;
  const [estate,home,request,assignment,thread,resident,technician,start,end]=p;
  if(resident===technician||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(start)||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(end))return null;
  const from=Date.parse(start),until=Date.parse(end);
  if(!Number.isFinite(from)||!Number.isFinite(until)||new Date(from).toISOString()!==start||
    new Date(until).toISOString()!==end||now<from||now>=until||until-from>90*60_000)return null;
  return {estate,home,request,assignment,thread,resident,technician};
}

function explicitDeny(member:{permissions?:unknown}, keys:string[]){
  const p=member.permissions;
  return Boolean(p&&typeof p==="object"&&keys.some(k=>(p as Record<string,unknown>)[k]===false));
}

/** All inputs must be server reads, never claimed by a socket. No call receives
 * authority merely because the pair was previously assigned to a job. */
export function verifyMaintenanceThreadVoiceEvidence(scope:ThreadVoiceScope, e:MaintenanceVoiceEvidence, env:NodeJS.ProcessEnv, now=Date.now()):VerifiedMaintenanceThreadVoice|null{
  const p=maintenanceVoiceLease(env,now);
  return p?verifyExactAssignment(scope,e,p,now):null;
}

type AssignmentScope=NonNullable<ReturnType<typeof maintenanceVoiceLease>>;

function verifyExactAssignment(scope:ThreadVoiceScope,e:MaintenanceVoiceEvidence,p:AssignmentScope,now:number):VerifiedMaintenanceThreadVoice|null{
  if(!validThreadVoiceScope(scope)||scope.estateId!==p.estate||scope.homeId!==p.home||scope.threadId!==p.thread||
    scope.actorId!==(scope.surface==="consumer"?p.resident:p.technician)||
    scope.peerId!==(scope.surface==="consumer"?p.technician:p.resident))return null;
  const {assignment:b,job:j,thread:t,home:h}=e;
  if(!b||!j||!t||!h||h.id!==p.home||h.estate_id!==p.estate||t.id!==p.thread||t.estate_id!==p.estate||
    t.home_id!==p.home||t.kind!=="maintenance"||t.is_archived!==false||t.user_a_id!==p.resident||t.user_b_id!==p.technician||
    b.assignment_id!==p.assignment||b.request_id!==p.request||b.thread_id!==p.thread||b.estate_id!==p.estate||b.home_id!==p.home||
    b.resident_id!==p.resident||b.technician_id!==p.technician||b.revoked_at!==null||!b.opened_at||
    !Number.isFinite(Date.parse(b.accepted_at))||Date.parse(b.accepted_at)>now||!Number.isFinite(Date.parse(b.opened_at))||Date.parse(b.opened_at)>now||
    j.id!==p.request||j.estate_id!==p.estate||j.home_id!==p.home||j.resident_id!==p.resident||j.assigned_to!==p.technician||!ACTIVE.has(j.status))return null;
  const actors=[p.resident,p.technician].sort();
  if(e.accounts.length!==2||e.accounts.some(x=>x.account_status!=="active")||e.accounts.map(x=>x.id).sort().join()!==actors.join())return null;
  if(e.direct.length!==2||e.direct.some(x=>x.is_active!==true||x.thread_id!==p.thread||x.estate_id!==p.estate||x.home_id!==p.home)||
    e.direct.map(x=>x.user_id).sort().join()!==actors.join())return null;
  const staff=e.estates.filter(x=>x.estate_id===p.estate&&x.user_id===p.technician);
  const resident=e.estates.filter(x=>x.estate_id===p.estate&&x.user_id===p.resident);
  const household=e.household.filter(x=>x.home_id===p.home&&x.user_id===p.resident);
  if(staff.length!==1||resident.length!==1||household.length!==1||staff[0].status!=="active"||resident[0].status!=="active"||household[0].status!=="active"||
    !STAFF.has(staff[0].role.toLowerCase())||!permissionsForRole(canonicalRole(staff[0].role)).includes("support.read")||
    !["owner","admin","resident","member"].includes(household[0].role.toLowerCase())||
    e.household.some(x=>x.home_id===p.home&&x.user_id===p.technician)||explicitDeny(staff[0],["support.read","community.read","community.write"])||
    explicitDeny(resident[0],["support.read","community.read","community.write"])||explicitDeny(household[0],["support.read","community.read","community.write"]))return null;
  return {threadId:p.thread,pair:{estateId:p.estate,homeId:p.home,facilityActorId:p.technician,residentActorId:p.resident},
    maintenance:{requestId:p.request,assignmentId:p.assignment}};
}

/** Foundation only, deliberately not connected to runtime/inbox readiness.
 * Both switches are required, as are unchanged standard runtime/topology and
 * exact production device canary guards. Message flags are not voice authority.
 * The per-assignment private pilot is not consulted in this path. */
export function productionMaintenanceVoiceAuthorityEnabled(scope:ThreadVoiceScope,env:NodeJS.ProcessEnv,now=Date.now()):boolean{
  return env.OYI_MAINTENANCE_PRODUCTION_VOICE_AUTHORITY_ENABLED==="true"&&
    env.OYI_MAINTENANCE_VOICE_ENABLED==="true"&&validThreadVoiceScope(scope)&&
    integratedThreadVoiceEnabled(env)&&productionDeviceCanaryAllows(scope,env,now);
}

export function verifyProductionMaintenanceVoiceEvidence(scope:ThreadVoiceScope,e:MaintenanceVoiceEvidence,env:NodeJS.ProcessEnv,now=Date.now()):VerifiedMaintenanceThreadVoice|null{
  if(!productionMaintenanceVoiceAuthorityEnabled(scope,env,now))return null;
  // The tuple comes from a verified, persisted binding; never from client
  // request/assignment/participant fields. Every element is re-matched against
  // authenticated scope, exact thread, job, memberships and accounts below.
  const b=e.assignment;
  if(!b||![b.assignment_id,b.request_id,b.thread_id,b.estate_id,b.home_id,b.resident_id,b.technician_id].every(v=>UUID.test(v))||
    b.resident_id===b.technician_id||!b.opened_at||Date.parse(b.accepted_at)>Date.parse(b.opened_at))return null;
  return verifyExactAssignment(scope,e,{estate:b.estate_id,home:b.home_id,request:b.request_id,
    assignment:b.assignment_id,thread:b.thread_id,resident:b.resident_id,technician:b.technician_id},now);
}
