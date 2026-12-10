import type { OisContext } from "../../types/oisContext";
import { supabaseAdmin } from "../../supabase/supabaseClient";
import { resolveConsumerAutomationAuthority } from "../../services/consumerAutomationAuthority";
import { projectRoutineSuggestions } from "./homeRoutineSuggestionProjection";

export async function readHomeRoutineSuggestions(context:OisContext){
 if(context.surface!=="consumer"||!context.actor_id||!context.estate_id||!context.home_id)return {suggestions:[],partial:true};
 if(!["devices.read","devices.control","automations.read"].every(p=>context.permissions.includes(p)))return {suggestions:[],partial:false};
 const scope={actorId:context.actor_id,estateId:context.estate_id,homeId:context.home_id};
 try{
  await resolveConsumerAutomationAuthority({created_by:scope.actorId,estate_id:scope.estateId,home_id:scope.homeId});
  const [history,devices,rules]=await Promise.all([
   supabaseAdmin.from("ai_execution_ledger").select("id,actor_user_id,initiator_id,estate_id,home_id,device_id,origin,execution_source,execution_status,verified,automation_reference,requested_at,metadata").eq("actor_user_id",scope.actorId).eq("estate_id",scope.estateId).eq("home_id",scope.homeId).eq("origin","app").eq("execution_source","app").eq("verified",true).eq("execution_status","executed").gte("requested_at",new Date(Date.now()-14*86400000).toISOString()).order("requested_at",{ascending:false}).limit(500),
   supabaseAdmin.from("devices").select("id,estate_id,home_id,category,is_virtual").eq("estate_id",scope.estateId).eq("home_id",scope.homeId).limit(500),
   supabaseAdmin.from("consumer_automations").select("id,actions").eq("estate_id",scope.estateId).eq("home_id",scope.homeId).eq("surface","consumer").limit(200)
  ]);
  if(history.error||devices.error||rules.error||!Array.isArray(history.data)||!Array.isArray(devices.data)||!Array.isArray(rules.data)||history.data.length>=500||devices.data.length>=500||rules.data.length>=200)return {suggestions:[],partial:true};
  return {suggestions:projectRoutineSuggestions(history.data,devices.data,rules.data,scope),partial:false};
 }catch{return {suggestions:[],partial:true};}
}
