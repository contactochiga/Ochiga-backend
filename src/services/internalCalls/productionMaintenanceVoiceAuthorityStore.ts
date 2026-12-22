import {supabaseAdmin} from "../../supabase/supabaseClient";
import type {ThreadVoiceScope} from "./threadVoiceAuthority";
import {productionMaintenanceVoiceAuthorityEnabled,verifyProductionMaintenanceVoiceEvidence,type VerifiedMaintenanceThreadVoice} from "./maintenanceThreadVoiceAuthority";

const bindingFields="assignment_id,request_id,estate_id,home_id,resident_id,technician_id,thread_id,revoked_at,accepted_at,opened_at";
const jobFields="id,estate_id,home_id,resident_id,assigned_to,status";

/** Read-only production authority foundation. NOT intentionally reachable via
 * call setup, socket, APNs, card, or inbox readiness. The terminal history and
 * native runtime must independently support production before wiring this up.
 * The existing exact device canary is required, never widened here. */
export async function authorizeProductionMaintenanceVoiceEvidenceFromStore(scope:ThreadVoiceScope):Promise<VerifiedMaintenanceThreadVoice|null>{
  if(!productionMaintenanceVoiceAuthorityEnabled(scope,process.env))return null;
  const {estateId:estate,homeId:home,threadId:thread,actorId,peerId,surface}=scope;
  const resident=surface==="consumer"?actorId:peerId,technician=surface==="facility"?actorId:peerId;
  const actors=[resident,technician];
  const bindingQuery=()=>supabaseAdmin.from("maintenance_communication_bindings").select(bindingFields)
    .eq("thread_id",thread).eq("estate_id",estate).eq("home_id",home)
    .eq("resident_id",resident).eq("technician_id",technician).maybeSingle();
  try{
    const binding=await bindingQuery();
    if(binding.error||!binding.data||binding.data.revoked_at!==null)return null;
    const b=binding.data;
    const jobQuery=()=>supabaseAdmin.from("maintenance_requests").select(jobFields)
      .eq("id",b.request_id).eq("estate_id",estate).eq("home_id",home).eq("resident_id",resident).eq("assigned_to",technician).maybeSingle();
    const [threadRow,homeRow,estates,household,direct,accounts,job]=await Promise.all([
      supabaseAdmin.from("dm_threads").select("id,estate_id,home_id,user_a_id,user_b_id,kind,is_archived").eq("id",thread).eq("estate_id",estate).eq("home_id",home).maybeSingle(),
      supabaseAdmin.from("homes").select("id,estate_id").eq("id",home).eq("estate_id",estate).maybeSingle(),
      supabaseAdmin.from("estate_memberships").select("user_id,estate_id,role,status,permissions").eq("estate_id",estate).in("user_id",actors),
      supabaseAdmin.from("home_memberships").select("user_id,home_id,role,status,permissions").eq("home_id",home).in("user_id",actors),
      supabaseAdmin.from("dm_thread_members").select("user_id,thread_id,estate_id,home_id,is_active").eq("thread_id",thread).eq("estate_id",estate).eq("home_id",home).eq("is_active",true),
      supabaseAdmin.from("users").select("id,account_status").in("id",actors),
      jobQuery()
    ]);
    if([threadRow,homeRow,estates,household,direct,accounts,job].some(r=>r.error))return null;
    const first=verifyProductionMaintenanceVoiceEvidence(scope,{thread:threadRow.data,home:homeRow.data,estates:estates.data||[],
      household:household.data||[],direct:direct.data||[],accounts:accounts.data||[],job:job.data,assignment:b},process.env);
    if(!first)return null;
    // Sequential re-read catches job reassignment/revocation interleaving
    // between initial binding discovery and the other evidence lookups. Live
    // runtime would still require reauthorization at every transition.
    const [latestBinding,latestJob,latestEstates,latestHousehold,latestAccounts,latestDirect,latestThread]=await Promise.all([
      bindingQuery(),jobQuery(),
      supabaseAdmin.from("estate_memberships").select("user_id,estate_id,role,status,permissions").eq("estate_id",estate).in("user_id",actors),
      supabaseAdmin.from("home_memberships").select("user_id,home_id,role,status,permissions").eq("home_id",home).in("user_id",actors),
      supabaseAdmin.from("users").select("id,account_status").in("id",actors),
      supabaseAdmin.from("dm_thread_members").select("user_id,thread_id,estate_id,home_id,is_active").eq("thread_id",thread).eq("estate_id",estate).eq("home_id",home).eq("is_active",true),
      supabaseAdmin.from("dm_threads").select("id,estate_id,home_id,user_a_id,user_b_id,kind,is_archived").eq("id",thread).eq("estate_id",estate).eq("home_id",home).maybeSingle()
    ]);
    if([latestBinding,latestJob,latestEstates,latestHousehold,latestAccounts,latestDirect,latestThread].some(r=>r.error)||
      !latestBinding.data||!latestJob.data||
      bindingFields.split(",").some(k=>latestBinding.data![k as keyof typeof latestBinding.data]!==b[k as keyof typeof b]))return null;
    return verifyProductionMaintenanceVoiceEvidence(scope,{thread:latestThread.data,home:homeRow.data,estates:latestEstates.data||[],
      household:latestHousehold.data||[],direct:latestDirect.data||[],accounts:latestAccounts.data||[],job:latestJob.data,assignment:latestBinding.data},process.env);
  }catch{return null;}
}
