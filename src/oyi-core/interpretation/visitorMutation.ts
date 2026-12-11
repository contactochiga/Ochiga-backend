// Bounded first release: immediate activation, never silently reinterpret scheduled visits.
export function visitorCreateIntent(message: string): boolean {
 return /^(?:oyi[,:]?\s*)?(?:please\s+)?(?:(?:can|could|would) you\s+)?(?:create|add|register|generate)\s+(?:a\s+|an\s+|new\s+)*(?:visitor(?:\s+(?:pass|invitation|access(?:\s+code)?))?|guest(?:\s+pass)?|access code for (?:a\s+)?visitor)\b/i.test(message.trim());
}
export function parseVisitorCreate(message: string): {name:string;phone:string;hours:number}|null {
 const m=message.trim().replace(/[.!?]+$/,"").match(/^(?:oyi[,:]?\s*)?(?:please\s+)?(?:(?:can|could|would) you\s+)?(?:create|add|register|generate)\s+(?:a\s+|an\s+|new\s+)*(?:visitor(?:\s+(?:pass|invitation|access(?:\s+code)?))?|guest(?:\s+pass)?|access code for (?:a\s+)?visitor)\s+(?:for|named|called)\s+([\p{L}][\p{L} .'-]{0,79}?)\s*[,;]?\s+(?:with\s+)?(?:phone(?:\s+number)?|mobile)\s*[:=]?\s*(\+?[\d ()-]{7,24}?)(?:\s*[,;]?\s+(?:valid for|for|expires in)\s+(\d{1,2})\s+hours?)?$/iu);
 if(!m)return null;
 const name=m[1].trim(),phone=m[2].replace(/[ ()-]/g,""),hours=m[3]?Number(m[3]):12;
 if(!/^\+?\d{7,15}$/.test(phone)||!Number.isInteger(hours)||hours<1||hours>12||/\b(?:tomorrow|today|tonight|next|at|then|and)\b/i.test(name))return null;
 return {name,phone,hours};
}

export type VisitorDraftFields={name?:string;phone?:string;hours?:number};
export function visitorDraftMissing(fields:VisitorDraftFields):"name"|"phone"|"hours"|null{
 return !fields.name?"name":!fields.phone?"phone":!fields.hours?"hours":null;
}
export function visitorDraftInput(field:"name"|"phone"|"hours",raw:string):VisitorDraftFields|null{
 const value=raw.trim().replace(/[.!?]+$/,"");
 if(field==="name"){
  const name=value.replace(/^(?:(?:his|her|their|the visitor's) name is|name\s*:)\s*/i,"").trim();
  if(!/^[\p{L}][\p{L} .'-]{0,79}$/u.test(name)||/\b(?:yes|no|cancel|tomorrow|today|tonight|next|then|and|show|list|check|turn|switch|buy|pay|send|create|report|open|close|confirm|continue|delete|approve|reject|what|why|how|when|who|is|are|can|could|would)\b/i.test(name))return null;
  return {name};
 }
 if(field==="phone"){
  const phone=value.replace(/^(?:phone(?: number)?|mobile)\s*[:=]?\s*/i,"").replace(/[ ()-]/g,"");
  return /^\+?\d{7,15}$/.test(phone)?{phone}:null;
 }
 const match=value.match(/^(?:(?:valid for|for|expires in)\s+)?(\d{1,2})\s*(?:hours?|hrs?)?$/i);
 const hours=match?Number(match[1]):0;
 return Number.isInteger(hours)&&hours>=1&&hours<=12?{hours}:null;
}
// Only simple, unambiguous partial instructions are eligible for continuation.
// Scheduled/compound or malformed complete requests must not become immediate passes.
export function parseVisitorDraftStart(message:string):VisitorDraftFields|null{
 if(!visitorCreateIntent(message))return null;
 const value=message.trim().replace(/[.!?]+$/,"");
 const complete=parseVisitorCreate(value);
 if(complete){
  // In conversation, ask for validity rather than silently using the legacy 12h default.
  return /\b(?:valid for|for|expires in)\s+\d{1,2}\s+hours?$/i.test(value)?complete:{name:complete.name,phone:complete.phone};
 }
 const match=value.match(/^(?:oyi[,:]?\s*)?(?:please\s+)?(?:(?:can|could|would) you\s+)?(?:create|add|register|generate)\s+(?:a\s+|an\s+|new\s+)*(?:visitor(?:\s+(?:pass|invitation|access(?:\s+code)?))?|guest(?:\s+pass)?|access code for (?:a\s+)?visitor)(?:\s+(?:for|named|called)\s+(.+))?$/i);
 if(!match)return null;
 if(!match[1])return {};
 return visitorDraftInput("name",match[1]);
}

/** Exact named approval only; do not interpret entry, extension or revocation as approval. */
export function parseVisitorApproval(message:string):string|null{
 const m=message.trim().replace(/[.!?]+$/,"").match(/^(?:oyi[,:]?\s*)?(?:please\s+)?(?:(?:can|could|would) you\s+)?approve\s+(?:the\s+|my\s+)?visitor(?:\s+pass)?\s+(?:for\s+|named\s+|called\s+)?([\p{L}][\p{L} .'-]{0,79})$/iu);
 const name=m?.[1]?.trim();
 if(!name||/\b(?:and|then|tomorrow|tonight|today|all|everyone|it|them|entry|exit|gate|access code|request|requests)\b/i.test(name))return null;
 return name;
}

export function parseVisitorDecision(message:string):{operation:"visitor.approve"|"visitor.deny"|"visitor.revoke"|"visitor.extend";name:string;hours?:number}|null{
 const extension=message.trim().replace(/[.!?]+$/,"").match(/^(?:oyi[,:]?\s*)?(?:please\s+)?(?:(?:can|could|would) you\s+)?extend\s+(?:the\s+|my\s+)?visitor(?:\s+pass)?\s+(?:for\s+)?(.+?)\s+by\s+(\d{1,2})\s+hours?$/iu);
 if(extension){
  const name=parseVisitorApproval("Approve visitor "+extension[1]),hours=Number(extension[2]);
  return name&& !/\b(?:approve|deny|revoke|cancel|extend|open|close|switch|turn|with|before|after)\b/i.test(name)&&hours>=1&&hours<=12?{operation:"visitor.extend",name,hours}:null;
 }
 const match=message.trim().replace(/[.!?]+$/,"").match(/^(?:oyi[,:]?\s*)?(?:please\s+)?(?:(?:can|could|would) you\s+)?(approve|deny|revoke)\s+(?:the\s+|my\s+)?visitor(?:\s+(?:pass|access))?\s+(?:for\s+|named\s+|called\s+)?(.+)$/iu);
 if(!match)return null;
 const name=parseVisitorApproval("Approve visitor "+match[2]);
 if(!name||/\b(?:approve|deny|revoke|cancel|extend|open|close|switch|turn|with|before|after)\b/i.test(name))return null;
 const verb=match[1].toLowerCase();
 return {operation:verb==="approve"?"visitor.approve":verb==="deny"?"visitor.deny":"visitor.revoke",name};
}
