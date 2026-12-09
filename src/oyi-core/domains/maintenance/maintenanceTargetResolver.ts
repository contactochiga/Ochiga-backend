// Shared read/action matching; only operates on already authorized candidates.
const stop=new Set("my the a an i is to of for and what when who request maintenance status problem fix coming assigned technician appointment visit current has been about this with confirm proposed reschedule oyi on please accept can could you have don t".split(" "));
function tokens(value:unknown){return [...new Set((String(value||"").toLowerCase().match(/[a-z0-9]+/g)||[]).filter(w=>!stop.has(w)))];}
function matches(a:string,b:string){
  if(a===b)return true;
  // Adjacent transposition only, for substantive words (e.g. toliet).
  if(a.length!==b.length||a.length<5)return false;
  const diff=[...a].map((c,i)=>c===b[i]?-1:i).filter(i=>i>=0);
  return diff.length===2&&diff[1]===diff[0]+1&&a[diff[0]]===b[diff[1]]&&a[diff[1]]===b[diff[0]];
}
export function resolveMaintenanceCandidate<T>(rows:T[],message:string,identity:(row:T)=>{id:unknown;title:unknown;description?:unknown},targetId?:string|null,allowSingleRead=false):T|null{
  if(targetId)return rows.find(row=>identity(row).id===targetId)||null;
  const query=tokens(message);
  const ranked=rows.map(row=>({row,score:tokens(identity(row).title).filter(w=>query.some(q=>matches(w,q))).length * 3 + tokens(identity(row).description).filter(w=>query.some(q=>matches(w,q))).length})).sort((a,b)=>b.score-a.score);
  if(ranked[0]?.score>0&&ranked[0].score>(ranked[1]?.score||0))return ranked[0].row;
  if(rows.length===1&&(allowSingleRead||query.length===0))return rows[0];
  return null;
}

// Keep named reads separate from generic who/when/ordinal continuations.
// A new explicit subject always goes through fresh scoped evidence.
export function isMaintenanceNamedRead(message: string): boolean {
 const q=message.trim();
 // An unqualified domain switch is not a newly named fault.
 if (/^(?:what about|tell me about|explain|go back to|switch back to)\s+(?:the\s+|my\s+|that\s+|this\s+)?(?:maintenance(?:\s+(?:issue|request|problem))?|repair(?:\s+(?:issue|request))?|work order)[?.!]*$/i.test(q)) return false;
 return /^(?:what|who|when|where|how|is|has|show|tell|give|check)\b/i.test(q) &&
 (/\b(?:maintenance|repair|work order)\b/i.test(q)|| /\b(?:technician|assigned|appointment)\b.*\b(?:fix|repair)\b/i.test(q)) &&
 !isMaintenanceLifecycleFollowUp(q);
}
export function isMaintenanceLifecycleFollowUp(message:string):boolean {
 return /^(?:what happens next|what should (?:i|we) do next|what(?:'s| is) (?:the )?next step|who (?:is|has been) assigned(?: to (?:it|that|this))?|when (?:is|will) the technician (?:come|arrive|be coming|coming)|when is (?:the|my) appointment|what is (?:its|the) status|what has happened so far|what about (?:the|my) appointment)[?.!]*$/i.test(message.trim());
}

// An elliptical read may name another record without repeating the domain.
// Require an explicit subject; leave pronouns, ordinals and domain switches
// to their existing resolvers. The caller must verify active domain and scope.
export function maintenanceContextSubject(message:string):string|null {
 const m=message.trim();
 const subject=m.match(/^(?:what about|how about|tell me about|and what about)\s+(?:(?:the|my)\s+)?(.+?)[?.!]*$/i)?.[1]?.replace(/\s+(?:again|once more|as before|from earlier|we discussed earlier)$/i,"").trim();
 if(!subject || isMaintenanceLifecycleFollowUp(m) || /^(?:it|this|that|them|these|those|one|the one|another|others?|(?:first|second|third|last|latest|oldest|unresolved|open|failed)(?: one)?|(?:maintenance|repair|work order)(?: (?:issue|request|problem))?)$/i.test(subject)) return null;
 if(/\b(?:device status|device state|smart device|connected device|switched on|switched off|online|offline|power state|is on|is off)\b/i.test(subject))return null;
 if(/\b(?:cancel\w*|delet\w*|creat\w*|submit\w*|confirm\w*|reschedul\w*|reopen\w*|assign\w*|turn on|turn off|send\w*|pay\w*|buy\w*|schedul\w*)\b/i.test(subject))return null;
 return subject;
}
// A subject switch is stricter than general fuzzy search: every substantive
// subject token must match the title or description of the same record.
// This avoids "bathroom roof" silently selecting the bathroom light.
export function resolveMaintenanceContextSubject<T>(rows:T[],subject:string,identity:(row:T)=>{id:unknown;title:unknown;description?:unknown}):T|null {
 const query=tokens(subject);
 if(!query.length)return null;
 const eligible=rows.filter(row=>{
   const candidate=[...tokens(identity(row).title),...tokens(identity(row).description)];
   return query.every(q=>candidate.some(w=>matches(w,q)));
 });
 return resolveMaintenanceCandidate(eligible,subject,identity,undefined,false);
}
