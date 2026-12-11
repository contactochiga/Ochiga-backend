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

export type CommunityInteraction={operation:"community.comment.create"|"community.reaction.like";reference:string;body:string|null};
export function parseCommunityInteraction(raw:string):CommunityInteraction|null{
 const q=raw.trim().replace(/^(?:oyi[,:]?\s*)?(?:please\s+)?/i,"");
 const reference="(?:this|that|the first|the second|the third|the selected) (?:community )?(?:post|announcement)";
 const comment=q.match(new RegExp("^(?:comment on|reply(?: to)?) ("+reference+")\\s*:\\s*([\\s\\S]*)$","i"));
 if(comment){const body=comment[2].trim();return {operation:"community.comment.create",reference:comment[1],body:body&&body.length<=2000?body:null};}
 const like=q.match(new RegExp("^like ("+reference+")[.!]?$","i"));
 return like?{operation:"community.reaction.like",reference:like[1],body:null}:null;
}
