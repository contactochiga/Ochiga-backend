import type { IntelligenceFact } from "../contracts/canonicalConversation";
import type { HomeSuggestion } from "./homeSuggestionProjection";
type Row=Record<string,unknown>;
const obj=(v:unknown):Row=>v&&typeof v==="object"&&!Array.isArray(v)?v as Row:{};
const DAY=86400000;
// Read-only ranking from attributed, verified manual activity. Never infer
// personal usage from another resident, automation, or ambient telemetry.
export function projectUsageSuggestions(rows:Row[],facts:IntelligenceFact[],scope:{actorId:string;estateId:string;homeId:string},permissions:readonly string[],now=Date.now()):HomeSuggestion[]{
 if(!permissions.includes("devices.read"))return [];
 const inventory=new Map<string,IntelligenceFact>();
 for(const f of facts){const v=obj(f.value);if(f.fact_type==="device_availability"&&["confirmed","observed","unavailable"].includes(f.truth_state)&&f.scope.estate_id===scope.estateId&&f.scope.home_id===scope.homeId&&f.object?.object_type==="device"&&f.object.canonical_id&&v.is_virtual===false )inventory.set(f.object.canonical_id,f);}
 const counts=new Map<string,{score:number;count:number;last:number}>();
 const seen=new Set<string>();
 for(const r of rows){
  const id=String(r.id||""),device=String(r.device_id||""),at=Date.parse(String(r.requested_at||"")),result=obj(obj(r.metadata).result);
  if(!id||seen.has(id)||!inventory.has(device)||r.actor_user_id!==scope.actorId||r.initiator_id!==scope.actorId||r.home_id!==scope.homeId||r.estate_id!==scope.estateId||r.origin!=="app"||r.execution_source!=="app"||r.execution_status!=="executed"||r.verified!==true||r.automation_reference||result.source!=="app"||!(result.physical_effect_status==="confirmed"||(result.physical_effect_status==="inferred"&&result.final_status==="state_confirmed"&&result.confirmation_status==="state_confirmed"&&result.truth_state==="state_confirmed"&&result.canonical_device_id===device))||!Number.isFinite(at)||at>now||at<now-14*DAY)continue;
  seen.add(id);const old=counts.get(device)||{score:0,count:0,last:0};counts.set(device,{score:old.score+Math.exp(-(now-at)/(7*DAY)),count:old.count+1,last:Math.max(at,old.last)});
 }
 const best=[...counts].filter(([,v])=>v.count>=2).sort((a,b)=>b[1].score-a[1].score||b[1].last-a[1].last||a[0].localeCompare(b[0]))[0];
 if(!best)return [];
 const f=inventory.get(best[0])!,v=obj(f.value),label=String(f.object?.label||"Device").replace(/[\r\n]/g," ").trim().slice(0,100);
 // Category and type are canonical inventory metadata, not an instruction.
 const kind=[v.category,v.type,v.device_family].map(x=>String(x||"").toLowerCase()).join(" ");
 const device_kind=/\b(ac|air[_ -]?conditioner|climate|thermostat|hvac)\b/.test(kind)?"climate":/\b(fan)\b/.test(kind)?"fan":/\b(tv|television|media)\b/.test(kind)?"media":/\b(lock|door)\b/.test(kind)?"lock":/\b(light|lighting|lamp|bulb)\b/.test(kind)?"light":/\b(switch|socket|plug|outlet)\b/.test(kind)?"switch":"device";
 // Device names are display data only. Prompt remains bounded and read-only.
 const stateDeadline=typeof v.state_valid_until==="string"?Date.parse(v.state_valid_until):null;
 const fresh=f.truth_state==="confirmed"&&v.freshness==="fresh"&&(stateDeadline===null||(Number.isFinite(stateDeadline)&&stateDeadline>now));
 const status=!fresh?"Current state unverified":v.availability==="offline"?"Offline":v.availability==="online"&&v.operating_state===true?"On":v.availability==="online"&&v.operating_state===false?"Off":"Current power state unverified";
 return [{id:"usage:"+best[0],domain:"device",device_kind,relevance_score:best[1].score,label,description:status+" · Frequently used",target:{target_type:"device",target_id:best[0],home_id:scope.homeId,estate_id:scope.estateId,open_as:"page"},prompt:"Show my frequently used devices",urgency:"review",expires_at:new Date(fresh&&stateDeadline!==null?Math.min(now+60000,stateDeadline):now+60000).toISOString()}];
}
