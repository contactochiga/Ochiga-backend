import type { CapabilityContext, CapabilityModule } from "../contracts/capability";
import type { DomainResult } from "../contracts/domainResult";
import type { OyiAction } from "../contracts/action";
import type { CanonicalConversationRequestContext } from "../contracts/conversation";
import type { OyiDomainActionAdapter, DomainActionAdapterExecution } from "../actions/ActionService";
import { supabaseAdmin } from "../../supabase/supabaseClient";
import { applyResidentMaintenanceAppointment } from "../../controllers/maintenance.controller";
import { appointmentResponseAllowed } from "../../services/maintenanceAppointment";
import { workflowService, actionService } from "../workflows/defaultWorkflowActionServices";
import { resultPresentation } from "./ReadCapabilityModules";

export const appointmentCapabilityKey = "maintenance.appointment.respond";
const operations = ["maintenance.appointment.confirm","maintenance.appointment.reschedule","maintenance.appointment.cancel","maintenance.appointment.propose"];
function scope(context: CanonicalConversationRequestContext) {
  const actorId = context.actor?.id;
  const estateId = context.oisContext?.estate_id;
  const homeId = context.oisContext?.home_id;
  return context.input.surface === "consumer" && actorId && context.oisContext?.actor_id === actorId && estateId && homeId ? {actorId,estateId,homeId} : null;
}
function result(status: DomainResult["status"], answer: string): DomainResult {
  return {status,answer,presentation_policy:resultPresentation("text")};
}
function words(value: unknown) {
  return String(value||"").toLowerCase().match(/[a-z0-9]+/g)||[];
}
export function chooseAppointmentRequest(rows: Record<string,any>[], message:string, targetId?:string|null) {
  if(targetId) return rows.find(row=>row.id===targetId)||null;
  const ignored=new Set(["my","the","a","an","i","to","for","and","appointment","visit","maintenance","request","confirm","proposed","reschedule","oyi","on","water"]); // require distinctive matching where multiple requests exist
  const query=new Set(words(message).filter(w=>!ignored.has(w)));
  const ranked=rows.map(row=>({row,score:[...new Set(words(row.title).filter(w=>!ignored.has(w)))].filter(w=>query.has(w)).length})).sort((a,b)=>b.score-a.score);
  if(ranked[0]?.score>0 && ranked[0].score>(ranked[1]?.score||0))return ranked[0].row;
  if(rows.length===1 && query.size===0)return rows[0];
  return null;
}
async function draft(context:CapabilityContext):Promise<DomainResult>{
  const s=scope(context);
  if(!s)return result("permission_restricted","Use your authorized resident home to respond to a maintenance appointment.");
  const operation=context.resolvedTurn.semantic_frame.operation;
  if(operation.endsWith(".cancel")||operation.endsWith(".propose"))return result("unsupported","Facility must manage appointment cancellation and replacement. You can request another time here.");
  const decision=operation.endsWith(".confirm")?"confirm":"reschedule";
  const membership=await supabaseAdmin.from("home_memberships").select("id").eq("home_id",s.homeId).eq("user_id",s.actorId).eq("status","active").maybeSingle();
  if(membership.error||!membership.data)return result("permission_restricted","I could not verify active home membership.");
  const {data,error}=await supabaseAdmin.from("maintenance_requests").select("id,title,status,appointment_status,scheduled_at,scheduled_end_at,updated_at").eq("estate_id",s.estateId).eq("home_id",s.homeId).eq("resident_id",s.actorId).order("created_at",{ascending:false}).limit(100);
  if(error)return result("unavailable","I could not retrieve your maintenance appointments.");
  const target=context.resolvedTurn.target;
  const row=chooseAppointmentRequest(data||[],context.input.message||"",target?.object_type==="maintenance_request"?target.canonical_id:null);
  if(!row)return result("answered","Please specify the maintenance request by its title. I have not changed any appointment.");
  if(!appointmentResponseAllowed(row.appointment_status,decision)||!row.updated_at||!row.scheduled_at||!row.scheduled_end_at||Date.parse(row.scheduled_end_at)<=Date.now()||["completed","resolved","verified","closed","cancelled","canceled"].includes(row.status))return result("answered","This request has no current appointment awaiting that response. No change was made.");
  const date=new Intl.DateTimeFormat("en-GB",{timeZone:"Africa/Lagos",day:"numeric",month:"long",year:"numeric",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
  const window=date.format(new Date(row.scheduled_at))+" – "+date.format(new Date(row.scheduled_end_at))+" (Africa/Lagos)";
  const canonical={object_type:"maintenance_request",canonical_id:String(row.id),label:String(row.title),estate_id:s.estateId,home_id:s.homeId};
  const state={decision,scheduled_at:row.scheduled_at,scheduled_end_at:row.scheduled_end_at,expected_updated_at:row.updated_at};
  const workflow=await workflowService.create({...context.resolvedTurn,capability_key:appointmentCapabilityKey,target:canonical},"awaiting_approval",{surface:"consumer",target:canonical,expires_at:new Date(Date.now()+10*60_000).toISOString()});
  const action=await actionService.create({workflow,actorId:s.actorId,target:canonical,requestedOperation:operation,requestedState:state});
  if(action.workflow_id!==workflow.workflow_id)return result("unavailable","An equivalent action is already pending. No appointment was changed.");
  await workflowService.attachAction(workflow,action.action_id);
  return {status:"awaiting_confirmation",answer:"Please approve "+(decision==="confirm"?"confirming":"requesting a different time for")+" "+canonical.label+": "+window+". No change has been made yet.",actions:[{action_type:"approval",label:"Confirm action",workflow_id:workflow.workflow_id,action_id:action.action_id},{action_type:"cancel",label:"Cancel action",workflow_id:workflow.workflow_id,action_id:action.action_id}],presentation_policy:{...resultPresentation("text"),primary:"approval",allowed_supporting_blocks:["text","approval"],allowed_action_types:["approval","cancel"]},metadata:{workflow_id:workflow.workflow_id,action_id:action.action_id}};
}
export class MaintenanceAppointmentAdapter implements OyiDomainActionAdapter {
  domain="maintenance";
  constructor(private context:CanonicalConversationRequestContext){}
  async execute(action:OyiAction):Promise<DomainActionAdapterExecution>{
    const s=scope(this.context), state=action.requested_state as Record<string,any>;
    const decision=action.requested_operation==="maintenance.appointment.confirm"?"confirm":action.requested_operation==="maintenance.appointment.reschedule"?"reschedule":null;
    if(!s||action.actor_id!==s.actorId||action.target.estate_id!==s.estateId||action.target.home_id!==s.homeId||action.target.object_type!=="maintenance_request"||!decision||state?.decision!==decision)return {status:"provider_rejected",safe_error:{message:"Appointment authority or action mismatch."}};
    const response=await applyResidentMaintenanceAppointment({userId:s.actorId,estateId:s.estateId,homeId:s.homeId,requestId:action.target.canonical_id,body:state});
    return response.status===200&&response.body.ok?{status:"provider_accepted",result:response.body}:{status:"provider_rejected",safe_error:{message:String(response.body.error||"Appointment response rejected.")}};
  }
  async verify(action:OyiAction,execution:DomainActionAdapterExecution):Promise<DomainActionAdapterExecution>{
    const s=scope(this.context),state=action.requested_state as Record<string,any>;
    if(!s||action.actor_id!==s.actorId||action.target.estate_id!==s.estateId||action.target.home_id!==s.homeId)return {status:"unobservable"};
    const {data,error}=await supabaseAdmin.from("maintenance_requests").select("id,appointment_status,scheduled_at,scheduled_end_at").eq("id",action.target.canonical_id).eq("estate_id",s.estateId).eq("home_id",s.homeId).eq("resident_id",s.actorId).maybeSingle();
    const expected=state.decision==="confirm"?"confirmed":"rescheduling_requested";
    if(error||!data||data.appointment_status!==expected||Date.parse(data.scheduled_at)!==Date.parse(state.scheduled_at)||Date.parse(data.scheduled_end_at)!==Date.parse(state.scheduled_end_at))return {status:"unobservable",result:execution.result};
    return {status:"confirmed",result:{...execution.result,appointment_status:expected},evidence:[{type:"maintenance_appointment_verified",appointment_status:expected}]};
  }
}
export function buildMaintenanceAppointmentCapability():CapabilityModule{
  return {key:appointmentCapabilityKey,domain:"maintenance",rolloutStatus:"enabled",operations,supported_surfaces:["consumer"],scope_requirements:[{scope:"home",required:true},{scope:"estate",required:true}],permission_requirements:["maintenance.read"],risk_class:"consequential_action",confirmation_policy:"explicit_confirmation",presentation_policy:{primary:"approval",expose_evidence:"summary",allow_internal_ids:false},supports:frame=>frame.domain==="maintenance"&&operations.includes(frame.operation),resolve:async()=>({supported:true,reason:null}),collectEvidence:async()=>[],createDraft:draft};
}
