import type { AwarenessReadItem } from "./canonicalAwarenessReadService";

const prompts: Record<string, { label: string; prompt: string; permission: string }> = {
  security: { label: "Review security", prompt: "Show current security incidents", permission: "security.read" },
  camera: { label: "Review security", prompt: "Show current security incidents", permission: "security.read" },
  visitor: { label: "Review visitor access", prompt: "Show my pending visitors", permission: "visitors.read" },
  maintenance: { label: "Review maintenance", prompt: "Show my current maintenance requests", permission: "maintenance.read" },
  device: { label: "Check devices", prompt: "Show offline devices", permission: "devices.read" },
  utility: { label: "Check utility services", prompt: "Show my utility service accounts", permission: "utilities.read" },
  wallet: { label: "Review wallet activity", prompt: "Show recent wallet transactions", permission: "wallet.read" },
  community: { label: "Read estate updates", prompt: "Show the latest community posts", permission: "community.read" },
  automation: { label: "Review automation activity", prompt: "Show recent automation activity", permission: "automations.read" },
  scene: { label: "Review scenes", prompt: "Show my scenes", permission: "scenes.read" },
};
const aliases: Record<string,string> = { visitors:"visitor", devices:"device", utilities:"utility", automations:"automation", scenes:"scene", cameras:"camera" };
const urgencyRank: Record<string,number> = { urgent:3, act:2, review:1 };
const domainOrder = ["security","camera","visitor","utility","maintenance","device","automation","wallet","community","scene"];
export type HomeSuggestion = { id:string; domain:string; label:string; description?:string; device_kind?:string; relevance_score?:number; target?:{target_type:"device";target_id:string;home_id:string;estate_id:string;open_as:"page"}; prompt:string; urgency:string; expires_at:string };

export function projectHomeSuggestions(items: AwarenessReadItem[], scope: {estateId:string;homeId:string}, permissions: readonly string[], now=Date.now()): HomeSuggestion[] {
  const eligible = items.flatMap(item => {
    const raw = String(item.domain || "").toLowerCase();
    const domain = aliases[raw] || raw;
    const action = prompts[domain];
    const expiry = Date.parse(item.expiresAt || "");
    const urgency = String(item.urgency || "").toLowerCase();
    if (!action || !permissions.includes(action.permission) || !item.awarenessId || item.status !== "open" || item.freshness !== "current" || !Number.isFinite(expiry) || expiry <= now || !urgencyRank[urgency]) return [];
    if (item.scope.estateId !== scope.estateId || item.scope.homeId !== scope.homeId) return [];
    return [{ item, domain, action, urgency, expiry }];
  }).sort((a,b)=>urgencyRank[b.urgency]-urgencyRank[a.urgency] || domainOrder.indexOf(a.domain)-domainOrder.indexOf(b.domain) || a.item.awarenessId.localeCompare(b.item.awarenessId));
  const seen = new Set<string>();
  const result: HomeSuggestion[] = [];
  for (const {item,domain,action,urgency,expiry} of eligible) {
    const key = item.incidentId || item.awarenessId;
    if (seen.has(key) || seen.has(action.prompt)) continue;
    seen.add(key); seen.add(action.prompt);
    // Deliberately use bounded read-only prompts; do not relay stored action
    // text, entity names, or executable commands into the conversation.
    result.push({id:item.awarenessId,domain,label:action.label,prompt:action.prompt,urgency,expires_at:new Date(Math.min(expiry,now+60_000)).toISOString()});
    // Limit only after merging with operational candidates.
  }
  return result;
}

/** Permission-scoped discovery is not an assertion about current activity.
 * Only used after all evidence-backed candidates, never as a mutation. */
export function projectHomeDiscoverySuggestions(scope:{estateId:string;homeId:string},permissions:readonly string[],now=Date.now()):HomeSuggestion[]{
 if(!scope.estateId||!scope.homeId)return [];
 const order=["device","community","wallet","maintenance","utility","visitor","automation","scene","security"];
 return order.flatMap(domain=>{
  const action=prompts[domain];
  if(!permissions.includes(action.permission))return [];
  const copy:Record<string,{label:string;prompt:string}>={
   device:{label:"Check your devices",prompt:"Show my devices and their current status"},
   community:{label:"Explore estate updates",prompt:"Show the latest community posts"},
   wallet:{label:"Review your wallet",prompt:"Show recent wallet transactions"},
   maintenance:{label:"Review maintenance",prompt:"Show my current maintenance requests"},
   utility:{label:"Review utilities",prompt:"Show my utility service accounts"},
   visitor:{label:"Review visitor access",prompt:"Show my pending visitors"},
   automation:{label:"Explore automations",prompt:"Show recent automation activity"},
   scene:{label:"Explore scenes",prompt:"Show my scenes"},
   security:{label:"Review security",prompt:"Show current security incidents"}
  };
  return [{id:"discovery:"+domain,domain,...copy[domain],description:"Available for this home",urgency:"review",expires_at:new Date(now+60000).toISOString()}];
 });
}

/** One display rank across both evidence sources. Live records take precedence
 * for the same domain at equal urgency; all candidates must still be current. */
export function mergeHomeSuggestions(canonical:HomeSuggestion[],live:HomeSuggestion[],now=Date.now(),predictive:HomeSuggestion[]=[],behavioural:HomeSuggestion[]=[]):HomeSuggestion[]{
 const tier=(x:HomeSuggestion)=>x.id.startsWith("discovery:")?4:x.id.startsWith("usage:")?3:x.id.startsWith("routine:")?2:x.id.startsWith("prediction:")?1:0;
 const ranked=[...live,...canonical,...predictive,...behavioural].filter(x=>Number.isFinite(Date.parse(x.expires_at))&&Date.parse(x.expires_at)>now&&urgencyRank[x.urgency])
 .sort((a,b)=>tier(a)-tier(b)||urgencyRank[b.urgency]-urgencyRank[a.urgency]||(tier(a)===3&&tier(b)===3?(b.relevance_score??0)-(a.relevance_score??0):(domainOrder.indexOf(a.domain)<0?99:domainOrder.indexOf(a.domain))-(domainOrder.indexOf(b.domain)<0?99:domainOrder.indexOf(b.domain))));
 const domains=new Set<string>(),promptsSeen=new Set<string>(),out:HomeSuggestion[]=[];
 for(const item of ranked){
   const domain=item.domain==="camera"?"security":item.domain;
   if(domains.has(domain)||promptsSeen.has(item.prompt))continue;
   domains.add(domain);promptsSeen.add(item.prompt);out.push(item);
   if(out.length===3)break;
 }
 return out;
}
