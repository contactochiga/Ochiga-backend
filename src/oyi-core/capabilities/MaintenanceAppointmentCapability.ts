import { naturalMaintenanceReportDetails } from "../interpretation/conversationIntentRouting";
import { maintenanceDraftDetails, maintenanceCreationMatches } from "../domains/maintenance/maintenanceDraftDetails";
import type { CapabilityContext, CapabilityModule } from "../contracts/capability";
import type { DomainResult } from "../contracts/domainResult";
import type { OyiWorkflow } from "../contracts/workflow";
import { capabilityService } from "./CapabilityService";
import type { OyiAction } from "../contracts/action";
import type { CanonicalConversationRequestContext } from "../contracts/conversation";
import type { OyiDomainActionAdapter, DomainActionAdapterExecution } from "../actions/ActionService";
import { supabaseAdmin } from "../../supabase/supabaseClient";
import { randomUUID } from "crypto";
import { applyResidentMaintenanceAppointment, executeResidentMaintenanceReview, executeResidentMaintenanceCreate } from "../../controllers/maintenance.controller";
import { appointmentResponseAllowed } from "../../services/maintenanceAppointment";
import { workflowService, actionService } from "../workflows/defaultWorkflowActionServices";
import { resolveMaintenanceCandidate } from "../domains/maintenance/maintenanceTargetResolver";
import { resultPresentation } from "./ReadCapabilityModules";

export const appointmentCapabilityKey = "maintenance.appointment.respond";
const operations = ["maintenance.appointment.confirm","maintenance.appointment.reschedule","maintenance.appointment.cancel","maintenance.appointment.propose","maintenance.review.verify","maintenance.review.reopen","maintenance.request.create"];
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
  const review=operation.startsWith("maintenance.review.");
  const decision=review?(operation.endsWith(".verify")?"resolved":"unresolved"):operation.endsWith(".confirm")?"confirm":"reschedule";
  const membership=await supabaseAdmin.from("home_memberships").select("id").eq("home_id",s.homeId).eq("user_id",s.actorId).eq("status","active").maybeSingle();
  if(membership.error||!membership.data)return result("permission_restricted","I could not verify active home membership.");
  if(operation==="maintenance.request.create")return createRequestDraft(context,s);
  const {data,error}=await supabaseAdmin.from("maintenance_requests").select("id,title,status,appointment_status,scheduled_at,scheduled_end_at,updated_at").eq("estate_id",s.estateId).eq("home_id",s.homeId).eq("resident_id",s.actorId).order("created_at",{ascending:false}).limit(100);
  if(error)return result("unavailable","I could not retrieve your maintenance appointments.");
  const target=context.resolvedTurn.target;
  const row=chooseAppointmentRequest(data||[],context.input.message||"",target?.object_type==="maintenance_request"?target.canonical_id:null);
  if(!row)return result("answered","Please specify the maintenance request by its title. I have not changed any appointment.");
  if(review&&(!["completed","resolved"].includes(row.status)||!row.updated_at))return result("answered","Only completed maintenance work can be reviewed. No change was made.");
  if(!review&&(!appointmentResponseAllowed(row.appointment_status,decision)||!row.updated_at||!row.scheduled_at||!row.scheduled_end_at||Date.parse(row.scheduled_end_at)<=Date.now()||["completed","resolved","verified","closed","cancelled","canceled"].includes(row.status)))return result("answered","This request has no current appointment awaiting that response. No change was made.");
  const date=new Intl.DateTimeFormat("en-GB",{timeZone:"Africa/Lagos",day:"numeric",month:"long",year:"numeric",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
  const window=review?(decision==="resolved"?"Confirm satisfactory completion":"Reopen the existing request for further work"):date.format(new Date(row.scheduled_at))+" – "+date.format(new Date(row.scheduled_end_at))+" (Africa/Lagos)";
  const canonical={object_type:"maintenance_request",canonical_id:String(row.id),label:String(row.title),estate_id:s.estateId,home_id:s.homeId};
  const state=review?{decision,expected_updated_at:row.updated_at,feedback:String(context.input.message||"").slice(0,2000)}:{decision,scheduled_at:row.scheduled_at,scheduled_end_at:row.scheduled_end_at,expected_updated_at:row.updated_at,reason:decision==="reschedule"?String(context.input.message||"").slice(0,1000):undefined};
  const workflow=await workflowService.create({...context.resolvedTurn,capability_key:appointmentCapabilityKey,target:canonical},"awaiting_approval",{surface:"consumer",target:canonical,expires_at:new Date(Date.now()+10*60_000).toISOString()});
  const action=await actionService.create({workflow,actorId:s.actorId,target:canonical,requestedOperation:operation,requestedState:state});
  if(action.workflow_id!==workflow.workflow_id)return result("unavailable","An equivalent action is already pending. No appointment was changed.");
  await workflowService.attachAction(workflow,action.action_id);
  return {status:"awaiting_confirmation",answer:review?window+" for "+canonical.label+"?": "Please approve "+(decision==="confirm"?"confirming":"requesting a different time for")+" "+canonical.label+": "+window+".",actions:[{action_type:"approval",label:"Confirm action",workflow_id:workflow.workflow_id,action_id:action.action_id},{action_type:"cancel",label:"Cancel action",workflow_id:workflow.workflow_id,action_id:action.action_id}],presentation_policy:{...resultPresentation("text"),primary:"approval",allowed_supporting_blocks:["text","approval"],allowed_action_types:["approval","cancel"]},metadata:{workflow_id:workflow.workflow_id,action_id:action.action_id,confirmations:[{type:"governed_action_confirmation",workflow_id:workflow.workflow_id,action_id:action.action_id,capability_key:appointmentCapabilityKey,target_id:canonical.canonical_id,target_type:canonical.object_type,label:canonical.label,title:review?(decision==="resolved"?"Confirm issue resolved":"Reopen maintenance request"):decision==="confirm"?"Confirm appointment":"Request rescheduling",summary:window,command:operation,confirm_label:review?"Confirm":decision==="confirm"?"Confirm":"Request another time",cancel_label:"Cancel",expires_at:workflow.expires_at}]}};
}
async function createRequestDraft(context:CapabilityContext,s:{actorId:string;estateId:string;homeId:string},pending:OyiWorkflow|null=null, suppliedDescription?:string):Promise<DomainResult>{
  const description=suppliedDescription ?? (naturalMaintenanceReportDetails(String(context.input.message||"")) || String(context.input.message||"").trim().replace(/^oyi[,:]?\s*/i,"").replace(/^please\s+/i,"").replace(/^(?:(?:can|could) you\s+)?(?:report|create|submit|log|raise|file)\s+(?:a new\s+|a\s+|an\s+|new\s+)?(?:maintenance(?:\s+(?:issue|request|problem|fault))?|repair request|work order)\b\s*[:.,-]?\s*(?:for\s+|about\s+)?/i,"").trim());
  if(description.length<8||description.length>10000){
    const target={object_type:"maintenance_request",canonical_id:randomUUID(),label:"New maintenance request",estate_id:s.estateId,home_id:s.homeId};
    const workflow=pending||await workflowService.create({...context.resolvedTurn,domain:"maintenance",operation:"maintenance.request.create",capability_key:appointmentCapabilityKey,target},"awaiting_clarification",{surface:"consumer",target,unresolved_inputs:["description"],expires_at:new Date(Date.now()+600000).toISOString()});
    return maintenanceClarification(workflow,"Please describe the new maintenance issue and where it is located. No request has been created.");
  }
  const title=description.split(/[.!?](?:\s|$)/)[0].slice(0,200).trim();
  const {category,priority,priorityConflict}=maintenanceDraftDetails(description);
  if(priorityConflict)return result("answered","Please restate the maintenance issue with one priority: low, normal or high. No maintenance request has been created.");
  const canonical={object_type:"maintenance_request",canonical_id:pending?.target?.canonical_id||randomUUID(),label:title,estate_id:s.estateId,home_id:s.homeId};
  const roomMention=description.match(/\b(kitchen|bathroom|living room|master bedroom|bedroom\s*\d*|laundry room|garage)\b/i)?.[0]||null;
  let roomId:string|null=null, roomLabel:string|null=null;
  if(roomMention){
    const {data:rooms,error:roomError}=await supabaseAdmin.from("rooms").select("id,name").eq("estate_id",s.estateId).eq("home_id",s.homeId);
    if(roomError)return result("unavailable","I could not verify the room in your selected home. Please retry or use New request.");
    const matches=(rooms||[]).filter((room:any)=>String(room.name||"").trim().toLowerCase()===roomMention.trim().toLowerCase());
    if(matches.length>1)return result("answered","More than one room matches this location. Please specify the exact room name or use New request. No request has been created.");
    if(matches.length===1){roomId=String(matches[0].id);roomLabel=String(matches[0].name);}
  }
  const state={title,description,category,priority,room_id:roomId};
  const workflow=pending?await workflowService.transition(await workflowService.transition(pending,"ready_for_review",{target:canonical,unresolved_inputs:[]}),"awaiting_approval"):await workflowService.create({...context.resolvedTurn,capability_key:appointmentCapabilityKey,target:canonical},"awaiting_approval",{surface:"consumer",target:canonical,expires_at:new Date(Date.now()+10*60_000).toISOString()});
  const action=await actionService.create({workflow,actorId:s.actorId,target:canonical,requestedOperation:"maintenance.request.create",requestedState:state});
  if(action.workflow_id!==workflow.workflow_id)return result("unavailable","An equivalent action is already pending.");
  await workflowService.attachAction(workflow,action.action_id);
  const summary=`${description} — Category: ${category}; priority: ${priority}; location: ${roomLabel|| (roomMention?roomMention+" (reported, not linked to a room record)":"entire home")}.`;
  return {status:"awaiting_confirmation",answer:"Submit this new maintenance request to Facility? "+summary,actions:[{action_type:"approval",label:"Submit request",workflow_id:workflow.workflow_id,action_id:action.action_id},{action_type:"cancel",label:"Cancel",workflow_id:workflow.workflow_id,action_id:action.action_id}],presentation_policy:{...resultPresentation("text"),primary:"approval",allowed_supporting_blocks:["text","approval"],allowed_action_types:["approval","cancel"]},metadata:{workflow_id:workflow.workflow_id,action_id:action.action_id,confirmations:[{type:"governed_action_confirmation",workflow_id:workflow.workflow_id,action_id:action.action_id,capability_key:appointmentCapabilityKey,target_id:canonical.canonical_id,target_type:canonical.object_type,label:title,title:"Submit maintenance request",summary,command:"maintenance.request.create",confirm_label:"Submit request",cancel_label:"Cancel",expires_at:workflow.expires_at}]}};
}
function maintenanceClarification(workflow:OyiWorkflow,answer:string):DomainResult{
 return {status:"draft",answer,actions:[],presentation_policy:{...resultPresentation("text"),primary:"clarification",allowed_supporting_blocks:["text","clarification"]},metadata:{workflow_id:workflow.workflow_id,missing_input:"description",expires_at:workflow.expires_at}};
}
export async function continueMaintenanceClarification(context:CapabilityContext,workflow:OyiWorkflow):Promise<DomainResult|null>{
 if(workflow.capability_key!==appointmentCapabilityKey||workflow.operation!=="maintenance.request.create"||workflow.status!=="awaiting_clarification"||workflow.unresolved_inputs[0]!=="description")return null;
 const s=scope(context);
 if(!s||workflow.actor_id!==s.actorId||workflow.surface!=="consumer"||workflow.target?.home_id!==s.homeId||workflow.target?.estate_id!==s.estateId||workflow.thread_id!==(context.input.thread_id||context.resolvedTurn.thread_id)||!workflow.expires_at||!(Date.parse(workflow.expires_at)>Date.now()))return result("permission_restricted","This maintenance clarification is no longer valid in your active home.");
 const authority=capabilityService.canUse(appointmentCapabilityKey,{actor:context.actor,oisContext:context.oisContext,surface:"consumer",scope:{estate_id:s.estateId,home_id:s.homeId,building_id:null,room_id:null}});
 if(!authority.allowed)return result("permission_restricted","Your current permission does not allow this maintenance request.");
 const membership=await supabaseAdmin.from("home_memberships").select("id").eq("home_id",s.homeId).eq("user_id",s.actorId).eq("status","active").maybeSingle();
 if(membership.error||!membership.data)return result("permission_restricted","I could not verify active home membership.");
 const message=String(context.input.message||"").trim();
 // Do not consume an unrelated question, new command, or bare confirmation as issue details.
 if(/^(?:oyi[,:]?\s*)?(?:please\s+)?(?:show|list|check|what|why|how|when|who|is|are|can|could|would|turn|switch|buy|pay|send|create|report|open|close|cancel|confirm|yes|no|continue|resume|delete|approve|reject)\b/i.test(message))return null;
 if(!/\b(?:broken|leak\w*|blocked|clogged|damaged|faulty|not working|stopped|not flowing|not cooling|no water|no power|needs? repair|needs? fixing)\b/i.test(message)||message.length<8||message.length>10000)return maintenanceClarification(workflow,"Please describe the maintenance fault and its location. Nothing has been submitted.");
 return createRequestDraft(context,s,workflow,message);
}
export class MaintenanceAppointmentAdapter implements OyiDomainActionAdapter {
  domain="maintenance";
  constructor(private context:CanonicalConversationRequestContext){}
  async execute(action:OyiAction):Promise<DomainActionAdapterExecution>{
    const s=scope(this.context), state=action.requested_state as Record<string,any>;
    if(action.requested_operation==="maintenance.request.create"){
      if(!s||action.actor_id!==s.actorId||action.target.estate_id!==s.estateId||action.target.home_id!==s.homeId||action.target.object_type!=="maintenance_request"||!action.approved_at||!["approved","queued","sent"].includes(action.status)||!state||state.title!==action.target.label||!(/^[0-9a-f-]{36}$/i.test(action.target.canonical_id)))return {status:"provider_rejected",safe_error:{message:"Creation authority or action mismatch."}};
      try{const response=await executeResidentMaintenanceCreate({userId:s.actorId,estateId:s.estateId,homeId:s.homeId,requestId:action.target.canonical_id,title:state.title,description:state.description,category:state.category,priority:state.priority,room_id:state.room_id});
      return response.httpStatus===200&&response.body.ok?{status:"provider_accepted",result:{request_id:action.target.canonical_id}}:{status:"provider_rejected",safe_error:{message:String(response.body.error||"Request creation rejected.")}};}catch{return {status:"unobservable",safe_error:{message:"Creation result uncertain. Check Maintenance before retrying."}};}
    }
    const review=action.requested_operation==="maintenance.review.verify"||action.requested_operation==="maintenance.review.reopen";
    const decision=review?(action.requested_operation.endsWith(".verify")?"resolved":"unresolved"):action.requested_operation==="maintenance.appointment.confirm"?"confirm":action.requested_operation==="maintenance.appointment.reschedule"?"reschedule":null;
    if(!s||action.actor_id!==s.actorId||action.target.estate_id!==s.estateId||action.target.home_id!==s.homeId||action.target.object_type!=="maintenance_request"||!decision||state?.decision!==decision)return {status:"provider_rejected",safe_error:{message:"Appointment authority or action mismatch."}};
    if(review){
      if(typeof state.expected_updated_at!=="string"||!state.expected_updated_at)return {status:"provider_rejected",safe_error:{message:"Missing review snapshot."}};
      const response=await executeResidentMaintenanceReview({userId:s.actorId,estateId:s.estateId,homeId:s.homeId,requestId:action.target.canonical_id,decision,feedback:state.feedback,expectedUpdatedAt:state.expected_updated_at});
      return response.httpStatus===200&&response.body.ok?{status:"provider_accepted",result:response.body}:{status:"provider_rejected",safe_error:{message:String(response.body.error||"Maintenance review rejected.")}};
    }
    const response=await applyResidentMaintenanceAppointment({userId:s.actorId,estateId:s.estateId,homeId:s.homeId,requestId:action.target.canonical_id,body:state});
    return response.status===200&&response.body.ok?{status:"provider_accepted",result:response.body}:{status:"provider_rejected",safe_error:{message:String(response.body.error||"Appointment response rejected.")}};
  }
  async verify(action:OyiAction,execution:DomainActionAdapterExecution):Promise<DomainActionAdapterExecution>{
    const s=scope(this.context),state=action.requested_state as Record<string,any>;
    if(!s||action.actor_id!==s.actorId||action.target.estate_id!==s.estateId||action.target.home_id!==s.homeId)return {status:"unobservable"};
    if(action.requested_operation==="maintenance.request.create"){
      const {data,error}=await supabaseAdmin.from("maintenance_requests").select("id,title,status,description,category,priority,room_id").eq("id",action.target.canonical_id).eq("estate_id",s.estateId).eq("home_id",s.homeId).eq("resident_id",s.actorId).maybeSingle();
      if(error||!data||!maintenanceCreationMatches(data,state))return {status:"unobservable",result:execution.result};
      return {status:"confirmed",result:{request_id:data.id,status:data.status},evidence:[{type:"maintenance_creation_verified",status:data.status}]};
    }
    if(action.requested_operation==="maintenance.review.verify"||action.requested_operation==="maintenance.review.reopen"){
      const expected=action.requested_operation.endsWith(".verify")?"verified":"open";
      const {data,error}=await supabaseAdmin.from("maintenance_requests").select("id,status,verified_by_resident").eq("id",action.target.canonical_id).eq("estate_id",s.estateId).eq("home_id",s.homeId).eq("resident_id",s.actorId).maybeSingle();
      if(error||!data||data.status!==expected||data.verified_by_resident!==(expected==="verified"))return {status:"unobservable",result:execution.result};
      return {status:"confirmed",result:{...execution.result,status:expected},evidence:[{type:"maintenance_review_verified",status:expected}]};
    }
    const {data,error}=await supabaseAdmin.from("maintenance_requests").select("id,appointment_status,scheduled_at,scheduled_end_at").eq("id",action.target.canonical_id).eq("estate_id",s.estateId).eq("home_id",s.homeId).eq("resident_id",s.actorId).maybeSingle();
    const expected=state.decision==="confirm"?"confirmed":"rescheduling_requested";
    if(error||!data||data.appointment_status!==expected||Date.parse(data.scheduled_at)!==Date.parse(state.scheduled_at)||Date.parse(data.scheduled_end_at)!==Date.parse(state.scheduled_end_at))return {status:"unobservable",result:execution.result};
    return {status:"confirmed",result:{...execution.result,appointment_status:expected},evidence:[{type:"maintenance_appointment_verified",appointment_status:expected}]};
  }
}
export function buildMaintenanceAppointmentCapability():CapabilityModule{
  return {key:appointmentCapabilityKey,domain:"maintenance",rolloutStatus:"enabled",operations,supported_surfaces:["consumer"],scope_requirements:[{scope:"home",required:true},{scope:"estate",required:true}],permission_requirements:["maintenance.read"],risk_class:"consequential_action",confirmation_policy:"explicit_confirmation",presentation_policy:{primary:"approval",expose_evidence:"summary",allow_internal_ids:false},supports:frame=>frame.domain==="maintenance"&&operations.includes(frame.operation),resolve:async()=>({supported:true,reason:null}),collectEvidence:async()=>[],createDraft:draft};
}
