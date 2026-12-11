const categories: Array<[string,RegExp]>=[
 ["water",/\b(?:sink|plumb\w*|leak\w*|toilet|tap|pipe|water)\b/i],
 ["electricity",/\b(?:electric\w*|light\w*|socket|power)\b/i],
 ["hvac",/\b(?:hvac|air condition\w*|ac)\b/i],
 ["generator",/\bgenerator\b/i],
 ["carpentry",/\b(?:carpentry|carpenter|cabinet)\b/i],
 ["cleaning",/\b(?:cleaning|cleaner)\b/i],
 ["gardening",/\b(?:garden\w*|landscap\w*)\b/i],
 ["painting",/\b(?:paint\w*)\b/i],
 ["security",/\b(?:security|alarm|lock)\b/i],
 ["device",/\b(?:smart device|device)\b/i]
];
export function maintenanceDraftDetails(description:string){
 const matches=categories.filter(([,pattern])=>pattern.test(description)).map(([key])=>key);
 const explicit=Array.from(description.matchAll(/\b(?:priority\s*[:=]?\s*(low|normal|medium|high)|(low|normal|medium|high)\s+priority)\b/gi),m=>(m[1]||m[2]).toLowerCase().replace("normal","medium"));
 const priorities=[...new Set(explicit)];
 return {category:matches.length===1?matches[0]:"general",priority:priorities.length===1?priorities[0]:"medium",priorityConflict:priorities.length>1};
}
export function maintenanceCreationMatches(row:Record<string,unknown>,state:Record<string,unknown>):boolean{
 return row.title===state.title && row.description===state.description && row.category===state.category && row.priority===state.priority && (row.room_id??null)===(state.room_id??null);
}
