import {productionVoiceRuntimeGate} from "./internalCalls/productionVoiceRuntimeGate";
import {productionVoiceCapability} from "./internalCalls/productionVoiceCapability";
import {hasActiveMaintenanceAuthority} from "./maintenanceAuthority";
import {maintenanceCommunicationPilot} from "./maintenanceCommunicationPilot";
import { maintenanceVoiceLease } from "./internalCalls/maintenanceThreadVoiceAuthority";
import { authorizeThreadVoiceFromStore } from "./internalCalls/threadVoiceAuthorityStore";
import {Request,Response} from "express";
import {supabaseAdmin} from "../supabase/supabaseClient";

type Job={id:string;estate_id:string;home_id:string|null;resident_id:string|null;assigned_to:string|null;status:string};
export const jobMessageActive=(status:string)=>["accepted","in_progress","blocked","overdue"].includes(status);
// Independent rollout control. Existing private pilot and voice flags cannot
// activate general text, and general text cannot grant voice.
export const jobTextProductionReadEnabled=()=>process.env.OYI_MAINTENANCE_COMMUNICATION_READ_ENABLED==="true" &&
  process.env.OYI_MAINTENANCE_COMMUNICATION_PRODUCTION_TEXT_ENABLED==="true";
export const jobMessageEnabled=()=>process.env.OYI_MAINTENANCE_COMMUNICATION_READ_ENABLED==="true" &&
  process.env.OYI_MAINTENANCE_COMMUNICATION_MESSAGE_ENABLED==="true" &&
  (jobTextProductionReadEnabled()||maintenanceCommunicationPilot()!==null);
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
type Projection={can_accept:boolean;can_message:boolean;can_call:boolean};
type Binding={assignment_id:string;request_id:string;estate_id:string;home_id:string;resident_id:string;technician_id:string;thread_id:string|null};

function pilotCandidate(job:Job,actor:string,surface:unknown) {
  const p=maintenanceCommunicationPilot();
  return Boolean(p&&job.id===p.request&&job.estate_id===p.estate&&job.home_id===p.home&&
    job.resident_id===p.resident&&job.assigned_to===p.technician&&jobMessageActive(job.status)&&
    ((surface==="facility"&&job.assigned_to===actor)||(surface==="consumer"&&job.resident_id===actor)));
}
function exactTextCandidate(job:Job,actor:string,surface:unknown) {
  return Boolean([job.id,job.estate_id,job.home_id,job.resident_id,job.assigned_to,actor].every(v=>typeof v==="string"&&uuid.test(v)) &&
    job.resident_id!==job.assigned_to&&jobMessageActive(job.status)&&
    ((surface==="facility"&&job.assigned_to===actor)||(surface==="consumer"&&job.resident_id===actor)));
}
async function candidate(job:Job,actor:string,surface:unknown) {
  if(pilotCandidate(job,actor,surface))return true;
  if(!jobTextProductionReadEnabled()||!exactTextCandidate(job,actor,surface))return false;
  const [home,resident,users,technician]=await Promise.all([
    supabaseAdmin.from("homes").select("id").eq("id",job.home_id!).eq("estate_id",job.estate_id).maybeSingle(),
    supabaseAdmin.from("home_memberships").select("user_id").eq("home_id",job.home_id!).eq("user_id",job.resident_id!).eq("status","active").maybeSingle(),
    supabaseAdmin.from("users").select("id").in("id",[job.resident_id!,job.assigned_to!]).eq("account_status","active"),
    hasActiveMaintenanceAuthority(job.estate_id,job.assigned_to!)
  ]);
  if(home.error||resident.error||users.error)throw Error("Job communication authority unavailable");
  const ids=new Set((users.data||[]).map(u=>u.id));
  return Boolean(home.data&&resident.data&&technician&&ids.has(job.resident_id!)&&ids.has(job.assigned_to!));
}
function bindingMatches(job:Job,b:Binding) {
  return b.estate_id===job.estate_id&&b.home_id===job.home_id&&b.resident_id===job.resident_id&&b.technician_id===job.assigned_to;
}

export async function projectMaintenanceCommunication(jobs:Job[],actor:string,estate:string,surface:unknown) {
  const result = new Map<string,Projection>();
  if(!jobMessageEnabled())return result;
  const scoped=jobs.filter(j=>j.estate_id===estate&&(pilotCandidate(j,actor,surface)||(jobTextProductionReadEnabled()&&exactTextCandidate(j,actor,surface))));
  const possible:Job[]=[];
  for(let i=0;i<scoped.length;i+=25){
    const batch=scoped.slice(i,i+25);
    const allowed=await Promise.all(batch.map(j=>candidate(j,actor,surface).catch(()=>false)));
    possible.push(...batch.filter((_,index)=>allowed[index]));
  }
  if(!possible.length)return result;
  for(let i=0;i<possible.length;i+=100){
    const batch=possible.slice(i,i+100);
    const {data,error}=await supabaseAdmin.from("maintenance_communication_bindings")
      .select("assignment_id,request_id,estate_id,home_id,resident_id,technician_id,thread_id")
      .eq("estate_id",estate).in("request_id",batch.map(j=>j.id)).is("revoked_at",null);
    if(error)return new Map<string,Projection>();
    const byJob=new Map((data as Binding[]||[]).map(b=>[b.request_id,b]));
    for(const job of batch){
      const b=byJob.get(job.id);
      const canMessage=Boolean(b&&bindingMatches(job,b));
      const lease=maintenanceVoiceLease(process.env);
      let canCall=false;
      if(canMessage&&b?.thread_id&&productionVoiceRuntimeGate(process.env)){
        if(surface==="facility"){
          const grant=await productionVoiceCapability({actorId:actor,peerId:b.resident_id,threadId:b.thread_id,estateId:estate,homeId:b.home_id,surface});
          canCall=grant?.maintenance?.requestId===job.id&&grant.maintenance.assignmentId===b.assignment_id;
        }
      }else if(canMessage&&pilotCandidate(job,actor,surface)&&b?.thread_id&&lease&&lease.request===job.id&&lease.assignment===b.assignment_id&&
        lease.thread===b.thread_id&&lease.home===b.home_id&&lease.estate===estate&&
        (surface==="consumer"||surface==="facility")){
        const grant=await authorizeThreadVoiceFromStore({actorId:actor,peerId:surface==="consumer"?b.technician_id:b.resident_id,
          threadId:b.thread_id,estateId:estate,homeId:b.home_id,surface}).catch(()=>null);
        canCall=grant?.maintenance?.requestId===job.id&&grant.maintenance.assignmentId===b.assignment_id;
      }
      result.set(job.id,{can_accept:surface==="facility"&&!b,can_message:canMessage,can_call:canCall});
    }
  }
  return result;
}

export function maintenanceCommunicationAction(operation:"accept"|"thread",expectedSurface:"facility"|"consumer"){
  return async (req:Request,res:Response)=>{
    if(!jobMessageEnabled()||req.oisContext?.surface!==expectedSurface)
      return res.status(404).json({error:"Job communication is not available"});
    const actor=String(req.user?.id||""),estate=String(req.oisContext.estate_id||"");
    const home=String(req.oisContext.home_id||""),request=String(req.params.id||"");
    if(!uuid.test(actor)||!uuid.test(estate)||!uuid.test(request)||(home&&!uuid.test(home))||
       (expectedSurface==="consumer"&&!home)|| (operation==="accept"&&expectedSurface!=="facility"))
      return res.status(404).json({error:"Job communication is not available"});
    const pilot=maintenanceCommunicationPilot();
    if(!jobTextProductionReadEnabled()&&(!pilot||estate!==pilot.estate||request!==pilot.request||(home&&home!==pilot.home)||
      actor!==(expectedSurface==="consumer"?pilot.resident:pilot.technician)))
      return res.status(404).json({error:"Job communication is not available"});
    try{
      let read=supabaseAdmin.from("maintenance_requests").select("id,estate_id,home_id,resident_id,assigned_to,status")
        .eq("estate_id",estate).eq("id",request);
      if(home)read=read.eq("home_id",home);
      const {data:job,error}=await read.maybeSingle();
      if(error)return res.status(503).json({error:"Could not verify the work order"});
      if(!job||!await candidate(job,actor,expectedSurface))return res.status(404).json({error:"Job communication is not available"});
      if(operation==="accept"){
        const accepted=await supabaseAdmin.rpc("accept_maintenance_communication_binding",
          {p_request:request,p_estate:estate,p_home:job.home_id,p_technician:actor});
        if(accepted.error)return res.status(503).json({error:"Could not confirm job communication"});
        if(typeof accepted.data!=="string"||!uuid.test(accepted.data))return res.status(409).json({error:"Job assignment changed"});
        return res.json({ok:true,communication:{can_accept:false,can_message:true,can_call:false}});
      }
      const binding=await supabaseAdmin.from("maintenance_communication_bindings")
        .select("assignment_id,request_id,estate_id,home_id,resident_id,technician_id,thread_id")
        .eq("request_id",request).eq("estate_id",estate).eq("home_id",job.home_id).is("revoked_at",null).maybeSingle();
      if(binding.error)return res.status(503).json({error:"Could not verify the job conversation"});
      if(!binding.data||!bindingMatches(job,binding.data))return res.status(409).json({error:"The assigned technician has not accepted this job conversation"});
      const opened=await supabaseAdmin.rpc("open_maintenance_communication_thread",
        {p_assignment:binding.data.assignment_id,p_request:request,p_estate:estate,p_home:job.home_id,p_actor:actor});
      if(opened.error)return res.status(503).json({error:"Could not open the job conversation"});
      if(typeof opened.data!=="string"||!uuid.test(opened.data))return res.status(409).json({error:"Job assignment changed"});
      return res.json({thread_id:opened.data,estate_id:estate,home_id:job.home_id,request_id:request});
    }catch{return res.status(503).json({error:"Could not verify job communication"});}
  };
}
