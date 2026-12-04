import type { CapabilityContext, CapabilityModule } from "../contracts/capability";
import type { DomainResult } from "../contracts/domainResult";
import type { OyiAction } from "../contracts/action";
import type { CanonicalConversationRequestContext } from "../contracts/conversation";
import type { OyiDomainActionAdapter, DomainActionAdapterExecution } from "../actions/ActionService";
import { supabaseAdmin } from "../../supabase/supabaseClient";
import { applyResidentMaintenanceAppointment } from "../../controllers/maintenance.controller";
import { appointmentResponseAllowed } from "../../services/maintenanceAppointment";
import { workflowService, actionService } from "../workflows/defaultWorkflowActionServices";
import { resolveMaintenanceCandidate } from "../domains/maintenance/maintenanceTargetResolver";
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
export function chooseAppointmentRequest(rows: Record<string,any>[], message:string, targetId?:string|null) {
  return resolveMaintenanceCandidate(rows,message,row=>({id:row.id,title:row.title}),targetId);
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
  const start=new Date(row.scheduled_at),end=new Date(row.scheduled_end_at);
  const day=new Intl.DateTimeFormat("en-GB",{timeZone:"Africa/Lagos",day:"numeric",month:"long",year:"numeric"});
  const time=new Intl.DateTimeFormat("en-GB",{timeZone:"Africa/Lagos",hour:"numeric",minute:"2-digit",hour12:true});
  const window=day.format(start)===day.format(end)?day.format(start)+" · "+time.format(start)+"–"+time.format(end)+" (Lagos time)":date.format(start)+" – "+date.format(end)+" (Lagos time)";
  const canonical={object_type:"maintenance_request",canonical_id:String(row.id),label:String(row.title),estate_id:s.estateId,home_id:s.homeId};
  const state={decision,scheduled_at:row.scheduled_at,scheduled_end_at:row.scheduled_end_at,expected_updated_at:row.updated_at};
  const workflow=await workflowService.create({...context.resolvedTurn,capability_key:appointmentCapabilityKey,target:canonical},"awaiting_approval",{surface:"consumer",target:canonical,expires_at:new Date(Date.now()+10*60_000).toISOString()});
  const action=await actionService.create({workflow,actorId:s.actorId,target:canonical,requestedOperation:operation,requestedState:state});
  if(action.workflow_id!==workflow.workflow_id)return result("unavailable","An equivalent action is already pending. No appointment was changed.");
  await workflowService.attachAction(workflow,action.action_id);
  return {status:"awaiting_confirmation",answer:"Please approve "+(decision==="confirm"?"confirming":"requesting a different time for")+" "+canonical.label+": "+window+". Your approval is required before any change.",actions:[{action_type:"approval",label:"Confirm action",workflow_id:workflow.workflow_id,action_id:action.action_id},{action_type:"cancel",label:"Cancel action",workflow_id:workflow.workflow_id,action_id:action.action_id}],presentation_policy:{...resultPresentation("text"),primary:"approval",allowed_supporting_blocks:["text","approval"],allowed_action_types:["approval","cancel"]},metadata:{workflow_id:workflow.workflow_id,action_id:action.action_id,confirmations:[{type:"governed_action_confirmation",workflow_id:workflow.workflow_id,action_id:action.action_id,capability_key:appointmentCapabilityKey,target_id:canonical.canonical_id,target_type:canonical.object_type,label:canonical.label,title:decision==="confirm"?"Confirm appointment":"Request rescheduling",summary:window,command:operation,confirm_label:decision==="confirm"?"Confirm":"Request another time",cancel_label:"Cancel",expires_at:workflow.expires_at}]}};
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
