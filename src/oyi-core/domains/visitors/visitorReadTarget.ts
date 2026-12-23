// Explicit bounded visitor-only reads. They must not be swallowed by the
// generic device "status" detector or inherit unrelated previous domains.
export type VisitorReadTarget = {kind:"named";name:string}|{kind:"latest"}|{kind:"selected"}|{kind:"ordinal";ordinal:number}|{kind:"detail"};
export function isVisitorObjectType(type:unknown):boolean{
 return typeof type==="string"&&["visitor","access_pass","visitor_access"].includes(type);
}
/** Explicit broad reads should not inherit a selected visitor page target. */
export function isExplicitVisitorList(message:unknown):boolean{
 const raw=String(message||"");
 return /\b(?:all|pending|my|our|recent)\s+(?:visitors|guests|visitor (?:passes|records|access requests)|access passes)\b/i.test(raw)||
 /\b(?:visitor (?:history|passes|records|access requests)|visitors|guests|access passes)\b/i.test(raw)&&/\b(?:list|show|history|count|how many)\b/i.test(raw)&&!parseVisitorReadTarget(raw);
}
const ordinals:Record<string,number>={first:1,second:2,third:3,fourth:4,fifth:5,sixth:6,seventh:7,eighth:8,ninth:9,tenth:10};
export function parseVisitorReadTarget(message:unknown):VisitorReadTarget|null{
 const raw=String(message||"").trim().replace(/^(?:oyi[,:]?\s*)?(?:please\s+)?/i,"").replace(/[?.!]+$/,"").trim();
 if(!/\b(?:visitors?|guests?|access pass(?:es)?)\b/i.test(raw)||! /^(?:show|tell|check|give|display|what|which|is|has|did|when|who|read|inspect|view)\b/i.test(raw))return null;
 // Preserve mutation handling of mixed requests rather than treating one
 // half as safe-looking read. The semantic parser additionally checks its
 // existing normalized mutation intent.
 if(/\b(?:and then|then (?:open|unlock|approve|deny|revoke|send|share|create|extend|delete|cancel)|and (?:open|unlock|approve|deny|revoke|send|share|create|extend|delete|cancel))\b/i.test(raw))return null;
 if(/\b(?:the\s+)?(?:latest|newest|most recent)\s+(?:(?:visitor|guest)\s+(?:pass|access(?:\s+record)?|record)|visitor)\b/i.test(raw)&&!/\b(?:passes|records|visitors|guests)\b/i.test(raw))return {kind:"latest"};
 const ordinal=raw.match(/\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|[1-9]\d?(?:st|nd|rd|th))\s+(?:(?:visitor|guest)(?:\s+(?:pass|record))?|access pass)\b/i);
 if(ordinal){const key=ordinal[1].toLowerCase();return {kind:"ordinal",ordinal:ordinals[key]||parseInt(key,10)};}
 if(/\b(?:this|that|selected|current|the same)\s+(?:visitor|guest|access pass)(?:\s+(?:pass|record))?\b/i.test(raw))return {kind:"selected"};
 // Match the actual named request, not an arbitrary substring in names.
 // Prefer named suffix following a specific entity, not "for this home".
 const suffix=raw.match(/\b(?:visitor\s+access(?:\s+(?:record|pass))?|visitor\s+(?:record|pass)|guest\s+(?:pass|access|record)|access pass)\s+(?:for|of|belonging to)\s+(.{1,80})$/i);
 const namedDetail=raw.match(/\b(?:visitor|guest)\s+(?:details?|status)\s+(?:for|of|named)\s+(.{1,80})$/i)||raw.match(/\b(?:details?|status)\s+(?:for|of)\s+(?:the\s+)?(?:visitor|guest)\s+(?:named\s+)?(.{1,80})$/i);
 const possessive=raw.match(/(?:details?|status|record)\s+(?:of|for)\s+(.{1,80}?)['’]s\s+(?:visitor|guest)\s+(?:pass|access|record)$/i);
 const name=(suffix?.[1]||namedDetail?.[1]||possessive?.[1]||"").trim().replace(/^["“']+|["”']+$/g,"");
 if(name&&!/^(?:my|this|the active|our)\s+(?:home|estate|facility|visitor|guest)\b/i.test(name)&&!/^(?:me|all|today|tomorrow|this week)$/i.test(name)&&!/[\p{Cc}\p{Cf}]/u.test(name))return {kind:"named",name};
 if(/\b(?:details?|status|record)\b/i.test(raw)&&! /\b(?:all|list|records|passes|pending|visitors|guests)\b/i.test(raw))return {kind:"detail"};
 return null;
}
