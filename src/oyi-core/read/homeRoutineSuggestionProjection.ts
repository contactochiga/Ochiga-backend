import type { HomeSuggestion } from "./homeSuggestionProjection";

type Row=Record<string,unknown>;
const obj=(v:unknown):Row=>v&&typeof v==="object"&&!Array.isArray(v)?v as Row:{};
const str=(v:unknown)=>typeof v==="string"?v:"";
const DAY=86400000;
export function projectRoutineSuggestions(rows:Row[],devices:Row[],rules:Row[],scope:{actorId:string;estateId:string;homeId:string},now=Date.now()):HomeSuggestion[]{
 const inventory=new Map(devices.filter(d=>d.estate_id===scope.estateId&&d.home_id===scope.homeId&&d.is_virtual===false&&["light","lighting","dj","dd"].includes(str(d.category).toLowerCase())).map(d=>[str(d.id),d]));
 // Suppress any device already referenced by an automation, including paused
 // rules. This intentionally errs on the side of not suggesting duplicates.
 const covered=new Set(rules.flatMap(r=>Array.isArray(r.actions)?r.actions.map(a=>str(obj(a).device_id)):[]));
 const groups=new Map<string,{device:string;desired:boolean;days:Map<string,number[]>}>();
 const seen=new Set<string>();
 for(const row of rows){
  const id=str(row.id),device=str(row.device_id),result=obj(obj(row.metadata).result);
  if(!id||seen.has(id)||!inventory.has(device)||covered.has(device)||row.actor_user_id!==scope.actorId||row.initiator_id!==scope.actorId||row.estate_id!==scope.estateId||row.home_id!==scope.homeId||row.origin!=="app"||row.execution_source!=="app"||row.execution_status!=="executed"||row.verified!==true||row.automation_reference||result.source!=="app"||result.final_status!=="state_confirmed"||result.confirmation_status!=="state_confirmed"||result.physical_effect_status!=="confirmed"||result.target_type!=="device")continue;
  const command=obj(result.normalized_command),entries=Object.entries(command);
  if(entries.length!==1||!["switch","switch_1","power"].includes(entries[0][0])||typeof entries[0][1]!=="boolean")continue;
  const [key,desired]=entries[0] as [string,boolean];
  // A confirmed no-op is not behavioural evidence. Require a transition.
  if(obj(result.previous_state)[key]!==!desired||obj(result.observed_state)[key]!==desired)continue;
  const at=Date.parse(str(row.requested_at));
  if(!Number.isFinite(at)||at>now||at<now-14*DAY)continue;
  seen.add(id);
  const time=new Date(at),day=time.toISOString().slice(0,10),minute=time.getUTCHours()*60+time.getUTCMinutes();
  const groupKey=JSON.stringify([device,key,desired]);
  const g=groups.get(groupKey)||{device,desired,days:new Map<string,number[]>()};
  g.days.set(day,[...(g.days.get(day)||[]),minute]);groups.set(groupKey,g);
 }
 const candidates:Array<{device:string;count:number;desired:boolean;last:string}>=[];
 for(const g of groups.values()){
  // Use UTC solely to detect periodicity, never to infer a user's timezone.
  // Circular distance handles patterns crossing midnight.
  const distance=(a:number,b:number)=>Math.min(Math.abs(a-b),1440-Math.abs(a-b));
  for(const minutes of g.days.values())for(const center of minutes){
   const matched=[...g.days].filter(([,values])=>values.some(m=>distance(center,m)<=30)).map(([day])=>day).sort();
   if(matched.length>=5&&matched.length/g.days.size>=0.8&&Date.parse(matched.at(-1)!+"T23:59:59Z")>=now-3*DAY)candidates.push({device:g.device,count:matched.length,desired:g.desired,last:matched.at(-1)!});
  }
 }
 candidates.sort((a,b)=>b.count-a.count||b.last.localeCompare(a.last)||a.device.localeCompare(b.device));
 const best=candidates[0];
 if(!best)return [];
 // No device name or schedule from historical data enters an executable
 // prompt. The conversational capability must ask the resident for details.
 return [{id:"routine:"+best.device,domain:"automation",label:"Explore a recurring lighting routine",prompt:"Suggest a lighting automation for my home for review",urgency:"review",expires_at:new Date(now+60000).toISOString()}];
}
