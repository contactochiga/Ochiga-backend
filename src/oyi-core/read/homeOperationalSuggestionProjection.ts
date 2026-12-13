import type { IntelligenceFact } from "../contracts/canonicalConversation";
import type { HomeSuggestion } from "./homeSuggestionProjection";

const HOUR=3600000, DAY=24*HOUR;
const lower=(x:unknown)=>String(x??"").trim().toLowerCase();
const date=(x:unknown)=>Date.parse(String(x??""));
const recent=(x:unknown,now:number,window:number)=>{const t=date(x);return Number.isFinite(t)&&t<=now&&t>=now-window;};
const upcoming=(x:unknown,now:number,window:number)=>{const t=date(x);return Number.isFinite(t)&&t>=now&&t<=now+window;};
export function projectOperationalSuggestions(facts: IntelligenceFact[], scope:{estateId:string;homeId:string}, permissions:readonly string[], now=Date.now()):HomeSuggestion[]{
 const result:HomeSuggestion[]=[];
 for(const fact of facts){
  if(fact.truth_state!=="confirmed"||!fact.fact_id||fact.scope.estate_id!==scope.estateId)continue;
  const community=fact.fact_type==="community_post"&&fact.scope.home_id===null;
  if(!community&&fact.scope.home_id!==scope.homeId)continue;
  const v=(fact.value&&typeof fact.value==="object"?fact.value:{}) as Record<string,unknown>;
  const status=lower(v.status);
  const safeLabel=(x:unknown)=>typeof x==="string"?x.replace(/[\r\n\t]+/g," ").trim().slice(0,80):"";
  const maintenanceDetail=()=>{const category=safeLabel(v.category).replace(/[_-]+/g," ");const label=safeLabel(v.title||fact.object?.label);const subject=label&&!/^maintenance request$/i.test(label)?label:category||"Maintenance request";return `${subject} · ${status.replace(/_/g," ")}`;};
  const add=(domain:string,permission:string,label:string,prompt:string,urgency="review",deadline=now+60000,description?:string)=>{
   if(!permissions.includes(permission)||!Number.isFinite(deadline)||deadline<=now)return;
   result.push({id:"live:"+fact.fact_id,domain,label,description,prompt,urgency,expires_at:new Date(Math.min(now+60000,deadline)).toISOString()});
  };
  switch(fact.fact_type){
   case "maintenance_request":{
    if(!["open","pending","assigned","accepted","in_progress","scheduled","reopened","awaiting_approval","submitted"].includes(status))break;
    const start=date(v.scheduled_at),end=date(v.scheduled_end_at);
    if(["scheduled","confirmed","accepted"].includes(lower(v.appointment_status))&&upcoming(v.scheduled_at,now,DAY)){
      add("maintenance","maintenance.read","Upcoming maintenance appointment","Show my upcoming maintenance appointments",start-now<=2*HOUR?"act":"review",start,"Confirmed appointment within 24 hours.");
    }else if(["scheduled","confirmed","accepted","in_progress"].includes(lower(v.appointment_status))&&start<=now&&end>now){
      add("maintenance","maintenance.read","Current maintenance appointment","Show my current maintenance requests","act",end,maintenanceDetail());
    }else{
      add("maintenance","maintenance.read","Review maintenance requests","Show my current maintenance requests",["urgent","high","critical"].includes(lower(v.priority))?"act":"review",now+60000,maintenanceDetail());
    }break;
   }
   case "visitor_access":
    if(status==="pending"&&date(v.expires_at)>now)add("visitor","visitors.read","Review pending visitors","Show my pending visitors","review",date(v.expires_at));
    break;
   case "security_incident":
    if(!v.resolved_at&&!v.closed_at&&["open","active","unresolved","investigating","escalated","pending","acknowledged"].includes(status))add("security","security.read","Review security incidents","Show current security incidents",["critical","high"].includes(lower(v.severity))?"urgent":"act");
    break;
   case "device_availability": {
    const stateDeadline=typeof v.state_valid_until==="string"?date(v.state_valid_until):now+60000;
    if(v.is_virtual!==true&&lower(v.freshness)==="fresh"&&["offline","unreachable"].includes(lower(v.availability)))add("device","devices.read","Check offline devices","Show offline devices","act",stateDeadline,"A connected device is currently reported offline.");
    break;
   }
   case "service_account":{
    const utility=fact.domain==="utilities";const domain=utility?"utility":"services";const permission=utility?"utilities.read":"services.read";
    const prompt=utility?"Show my utility service accounts":"Show my active services";
    if(v.enabled===true&&v.active===false)add(domain,permission,utility?"Review utility setup":"Review home service setup",prompt);
    else if(v.active===true&&upcoming(v.due_date,now,2*DAY))add(domain,permission,utility?"Upcoming utility due date":"Upcoming service due date",prompt,"review",date(v.due_date));
    else if(v.active===true&&upcoming(v.expires_at,now,2*DAY))add(domain,permission,utility?"Utility service expiring":"Home service expiring",prompt,"review",date(v.expires_at));
    break;
   }
   case "wallet_transaction":
    if(status==="failed"&&recent(v.date,now,DAY))add("wallet","wallet.read","Review recent wallet issue","Show recent wallet transactions","review",date(v.date)+DAY,"A wallet transaction failed within the last 24 hours.");
    break;
   case "automation":
    if(v.enabled===true&&["failed","partial","error"].includes(lower(v.last_run_status))&&recent(v.last_run_at,now,DAY))add("automation","automations.read","Review latest automation run","Show recent automation activity","act",date(v.last_run_at)+DAY,"An enabled automation recently failed or ran partially.");
    break;
   case "community_post":
    if(community&&v.is_official===true&&lower(v.priority)==="high"&&recent(fact.occurred_at,now,DAY))add("community","community.read","Recent important estate update","Show the latest community posts","review",date(fact.occurred_at)+DAY,"An important official estate announcement was posted within 24 hours.");
    break;
  }
 }
 return result;
}
