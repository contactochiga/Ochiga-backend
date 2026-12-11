// Only explicitly supplied text is eligible for publication; no implicit
// announcement, attachment, schedule or generated draft is published.
export function parseCommunityPublication(message:string):{body:string}|null{
 const match=message.trim().match(/^(?:oyi[,:]?\s*)?(?:please\s+)?(?:publish|post|share)\s+(?:(?:a\s+)?(?:resident\s+)?(?:community\s+post|post\s+(?:to|in)\s+(?:the\s+)?community)|(?:this\s+)?(?:to|in)\s+(?:the\s+)?community)\s*:\s*([\s\S]{1,4000})$/i);
 const body=match?.[1]?.trim();
 if(!body||body.startsWith("__OYI_POST_V1__:"))return null;
 return {body};
}
