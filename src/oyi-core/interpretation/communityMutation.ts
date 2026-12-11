// Text after the colon is publication content, never another instruction.
const prefix=/^(?:oyi[,:]?\s*)?(?:please\s+)?(?:(?:can|could|would) you\s+)?(?:post|publish|share)\s+(?:(?:this|a post|a message)\s+)?(?:to|in|on)\s+(?:the\s+)?(?:estate\s+)?community\s*:/i;
export function communityPublishIntent(raw:string):boolean{return prefix.test(raw.trim());}
export function parseCommunityPublish(raw:string):{body:string;title:string}|null{
 const value=raw.trim();
 if(!prefix.test(value))return null;
 const body=value.replace(prefix,"").trim();
 if(!body||body.length>2000||body.startsWith("__OYI_POST_V1__:"))return null;
 return {body,title:body.slice(0,80).trim()};
}
