import type { SemanticOperation } from "../contracts/semanticFrame";

// Explicit scene mutations must win over incidental device wording.
export function parseSceneMutation(message: string): {operation: SemanticOperation; name: string; newName?: string; device?: string; desired?: boolean; channel?: string} | null {
 const text=message.trim().replace(/^(?:oyi[,:]?\s*)?(?:please\s+)?(?:(?:can|could|would) you\s+)?/i,"").replace(/[.!?]+$/,"");
 const create=text.match(/^(?:create|make|add)\s+(?:a\s+|new\s+)*scene\s+(?:called|named)\s+(.+?)\s+that\s+turns?\s+(on|off)\s+(?:the\s+)?(.+)$/i);
 if(create){const device=create[3].match(/^(.+?)(?:\s+channel\s+([1-9]\d*))?$/i)!;return {operation:"scene.create",name:create[1].trim(),desired:create[2].toLowerCase()==="on",device:device[1].trim(),channel:device[2]?"switch_"+device[2]:undefined};}
 const rename=text.match(/^rename\s+(?:(?:the|my)\s+)?(?:scene\s+(.+?)|(.+?)\s+scene)\s+to\s+(.+)$/i);
 if(rename)return {operation:"scene.edit",name:(rename[1]||rename[2]).trim().replace(/^(?:named|called)\s+/i,""),newName:rename[3].trim()};
 const mutate=text.match(/^(run|execute|activate|delete|remove)\s+(?:(?:the|my)\s+)?(?:scene\s+(.+?)|(.+?)\s+scene)$/i);
 if(mutate)return {operation:/^(delete|remove)$/i.test(mutate[1])?"scene.delete":"scene.run",name:(mutate[2]||mutate[3]).trim().replace(/^(?:named|called)\s+/i,"")};
 return null;
}
export function sceneMutationOperation(message: string): SemanticOperation | null {
 const exact=parseSceneMutation(message);
 if(exact)return exact.operation;
 const m=message.trim().replace(/^(?:oyi[,:]?\s*)?(?:please\s+)?(?:(?:can|could|would) you\s+)?/i,"").match(/^(create|make|add|rename|edit|change|run|execute|activate|delete|remove)\b[^.!?]*\bscene\b/i);
 if(!m)return null;
 return /^(create|make|add)$/i.test(m[1])?"scene.create":/^(rename|edit|change)$/i.test(m[1])?"scene.edit":/^(delete|remove)$/i.test(m[1])?"scene.delete":"scene.run";
}
