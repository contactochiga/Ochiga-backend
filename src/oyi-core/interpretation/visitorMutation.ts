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
