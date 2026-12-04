// A scheduled occurrence has no event payload or verified presence evidence.
 // Never interpret unknown conditions as true. Empty legacy objects remain unconditional.
export function evaluateScheduledAutomationCondition(input: unknown, now = new Date()): {ok:true}|{ok:false;code:string;reason:string} {
  const denied=(code:string,reason:string)=>({ok:false as const,code,reason});
  if(input == null) return {ok:true};
  if(typeof input !== "object" || Array.isArray(input)) return denied("unsupported_condition","Unsupported scheduled condition format.");
  const condition=input as Record<string,unknown>;
  if(Object.keys(condition).length===0) return {ok:true};
  if(condition.type!=="time_window" || Object.keys(condition).some(k=>!["type","start","end","timezone"].includes(k))) return denied("unsupported_condition","Condition requires a supported evidence source.");
  const {start,end,timezone}=condition;
  const valid=(v:unknown):v is string=>typeof v==="string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
  if(!valid(start)||!valid(end)||start===end||typeof timezone!=="string"||!timezone.trim()) return denied("invalid_condition","Time window requires distinct valid times and an explicit timezone.");
  try{
    const parts=new Intl.DateTimeFormat("en-GB",{timeZone:timezone,hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(now);
    const local=parts.find(p=>p.type==="hour")?.value+":"+parts.find(p=>p.type==="minute")?.value;
    const matched=start<end?local>=start&&local<end:local>=start||local<end;
    return matched?{ok:true}:denied("condition_not_met","Current local time is outside the configured window.");
  }catch{return denied("invalid_condition","Condition timezone or evaluation time is invalid.");}
}
