import {supabaseAdmin} from "../../supabase/supabaseClient";
import {authorizeThreadVoiceFromStore} from "./threadVoiceAuthorityStore";
import {authorizeProductionMaintenanceVoiceEvidenceFromStore} from "./productionMaintenanceVoiceAuthorityStore";
import type {ProductionVoiceCall} from "./productionVoiceDelivery";
import type {VerifiedThreadVoice} from "./threadVoiceAuthority";
/** Fresh account checks for both seats, and exact current direct/maintenance
 * authority from existing stores. No ambient role or room/broadcast fallback. */
export async function authorizeProductionVoiceDeliveryFromStore(c:ProductionVoiceCall):Promise<VerifiedThreadVoice|null>{
 const ids=[c.scope.actorId,c.scope.peerId].sort();
 const active=async()=>{
   const {data,error}=await supabaseAdmin.from("users").select("id,account_status").in("id",ids);
   return !error&&data?.length===2&&data.every(x=>x.account_status==="active")&&data.map(x=>x.id).sort().join()===ids.join();
 };
 try{
   if(!await active())return null;
   const grant=c.maintenance?await authorizeProductionMaintenanceVoiceEvidenceFromStore(c.scope):await authorizeThreadVoiceFromStore(c.scope);
   if(!grant||(c.maintenance?grant.maintenance?.requestId!==c.maintenance.requestId||grant.maintenance?.assignmentId!==c.maintenance.assignmentId:!!grant.maintenance)||!await active())return null;
   return grant;
 }catch{return null;}
}

export async function authorizeProductionRuntimeVoiceFromStore(scope:ProductionVoiceCall["scope"]):Promise<VerifiedThreadVoice|null>{
 const ids=[scope.actorId,scope.peerId].sort();
 try{
  const active=async()=>{const {data,error}=await supabaseAdmin.from("users").select("id,account_status").in("id",ids);return !error&&data?.length===2&&data.every(x=>x.account_status==="active")&&data.map(x=>x.id).sort().join()===ids.join();};
  if(!await active())return null;
  const maintenance=await authorizeProductionMaintenanceVoiceEvidenceFromStore(scope);
  if(maintenance)return await active()?maintenance:null;
  const ordinary=await authorizeThreadVoiceFromStore(scope);
  return ordinary&&!ordinary.maintenance&&await active()?ordinary:null;
 }catch{return null;}
}
