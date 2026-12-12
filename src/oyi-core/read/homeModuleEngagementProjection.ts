import type { HomeSuggestion } from "./homeSuggestionProjection";
type Row=Record<string,unknown>;
const obj=(v:unknown):Row=>v&&typeof v==="object"&&!Array.isArray(v)?v as Row:{};
const DAY=86400000;
const modules:Record<string,{domain:string;permission:string;label:string;prompt:string}>={
 wallet:{domain:"wallet",permission:"wallet.read",label:"Wallet activity",prompt:"Show recent wallet transactions"},
 maintenance:{domain:"maintenance",permission:"maintenance.read",label:"Maintenance requests",prompt:"Show my current maintenance requests"},
 community:{domain:"community",permission:"community.read",label:"Estate community",prompt:"Show the latest community posts"},
 scenes:{domain:"scene",permission:"scenes.read",label:"Your scenes",prompt:"Show my scenes"},
 automations:{domain:"automation",permission:"automations.read",label:"Your automations",prompt:"Show recent automation activity"},
 utilities:{domain:"utility",permission:"utilities.read",label:"Utility services",prompt:"Show my utility service accounts"},
 visitors:{domain:"visitor",permission:"visitors.read",label:"Visitor access",prompt:"Show my pending visitors"},
};
export function projectModuleEngagement(rows:Row[],threads:Row[],scope:{actorId:string;estateId:string;homeId:string},permissions:readonly string[],now=Date.now()):HomeSuggestion[]{
 const allowed=new Set(threads.filter(t=>t.user_id===scope.actorId&&t.surface==="consumer"&&t.estate_id===scope.estateId&&t.home_id===scope.homeId).map(t=>t.id));
 const seen=new Set<string>(), scores=new Map<string,{score:number;count:number;days:Set<string>;last:number}>();
 for(const row of rows){
  const m=obj(row.metadata),turn=obj(m.resolved_turn),frame=obj(turn.semantic_frame),sc=obj(turn.scope);
  const domain=String(frame.domain||turn.domain||""), config=modules[domain],request=String(m.conversation_request_id||""),at=Date.parse(String(row.created_at||""));
  // Count authenticated, persisted conversation engagement, not assumed module visits or successful mutations.
  if(!config||!permissions.includes(config.permission)||!allowed.has(row.thread_id)||row.user_id!==scope.actorId||row.role!=="assistant"||m.canonical_response_authoritative!==true||m.persistence_saved!==true||sc.home_id!==scope.homeId||sc.estate_id!==scope.estateId||!request||seen.has(request)||!Number.isFinite(at)||at>now||at<now-14*DAY)continue;
  if(!["inform","inspect","list","summarize","wallet.history","utilities.balance","utilities.usage","utilities.active","utilities.meter","utilities.spending"].includes(String(frame.operation||turn.operation||""))||frame.mutationIntent!==false||obj(frame.ambiguity).required===true)continue;
  seen.add(request);const item=scores.get(domain)||{score:0,count:0,days:new Set<string>(),last:0};item.score+=Math.exp(-(now-at)/(7*DAY));item.count++;item.days.add(new Date(at).toISOString().slice(0,10));item.last=Math.max(item.last,at);scores.set(domain,item);
 }
 return [...scores].filter(([,v])=>v.count>=2).sort((a,b)=>b[1].score-a[1].score||b[1].last-a[1].last||a[0].localeCompare(b[0])).slice(0,3).map(([domain,engagement])=>{const c=modules[domain];return {id:"usage:module:"+domain,domain:c.domain,relevance_score:engagement.score,label:c.label,description:engagement.days.size>=2?"Frequently discussed with Oyi":"Recently discussed with Oyi",prompt:c.prompt,urgency:"review",expires_at:new Date(now+60000).toISOString()};});
}
