import { validateAutomationTrigger, nextAutomationRunAt } from "./automationScheduleService";

/** Convert only schedules with unambiguous local-time semantics. Never activate a proposal. */
export function canonicalConsumerSchedule(trigger:unknown, timezone:string) {
  if(!trigger || typeof trigger!=="object" || Array.isArray(trigger) || !timezone) return null;
  const raw=trigger as Record<string,unknown>;
  if(raw.needs_clarification===true)return null;
  let candidate:Record<string,unknown>;
  if(raw.type==="schedule"){
    if(raw.timezone && raw.timezone!==timezone)return null;
    candidate={...raw,timezone};
  } else if(raw.type==="time" && typeof raw.cron==="string"){
    const fields=raw.cron.trim().split(/\s+/);
    if(fields.length!==5)return null;
    const [minute,hour,day,month,week]=fields;
    if(!/^\d{1,2}$/.test(minute)||!/^\d{1,2}$/.test(hour)||Number(minute)>59||Number(hour)>23||day!=="*"||month!=="*")return null;
    const local_time=hour.padStart(2,"0")+":"+minute.padStart(2,"0");
    if(week==="*")candidate={type:"schedule",schedule_type:"daily",local_time,timezone};
    else {
      if(!/^[0-6](?:,[0-6])*$/.test(week))return null;
      candidate={type:"schedule",schedule_type:"weekdays",local_time,weekdays:[...new Set(week.split(",").map(Number))],timezone};
    }
  } else return null;
  const checked=validateAutomationTrigger(candidate);
  if(!checked.ok||!nextAutomationRunAt(checked.trigger))return null;
  return checked.trigger;
}

export function buildPausedConsumerAutomationProposal(input:unknown, devices:ReadonlyArray<{id:string;name?:string}>, timezone:string){
  if(!input||typeof input!=="object"||Array.isArray(input))return null;
  const proposal=input as Record<string,any>;
  const name=typeof proposal.name==="string"?proposal.name.trim():"";
  if(!name||name.length>80||proposal.needs_clarification===true)return null;
  const trigger=canonicalConsumerSchedule(proposal.trigger,timezone);
  const action=proposal.action;
  if(!trigger||!action||action.type!=="device"||action.needs_clarification===true||typeof action.device_id!=="string"||devices.filter(d=>d.id===action.device_id).length!==1)return null;
  const command=action.command;
  if(!command||typeof command!=="object"||Array.isArray(command))return null;
  const entries=Object.entries(command);
  // Only explicit boolean power commands; the route must still canonicalize
  // each against the actual device capabilities at the time of saving.
  if(entries.length!==1||! /^(switch|switch_[1-9][0-9]*|power)$/.test(entries[0][0])||typeof entries[0][1]!=="boolean")return null;
  return {name,surface:"consumer" as const,enabled:false,trigger,condition:{},actions:[{device_id:action.device_id,command:{[entries[0][0]]:entries[0][1]}}]};
}

const courtesy=/^(?:oyi[,:]?\s*)?(?:(?:please\s+)|(?:(?:can|could|would) you\s+)){0,2}/i;
const roomLights=String.raw`(?:all\s+)?(?:my\s+|the\s+)?([a-z][a-z0-9 -]{0,60}?)\s+lights?`;
const repeat=String.raw`(?:every (?:day|night|morning|evening)|each (?:day|night|morning|evening)|daily|nightly)`;
const clock=String.raw`(\d{1,2})(?::([0-5]\d))?\s*(am|pm)?(?:\s+(?:in\s+)?([A-Za-z_]+\/[A-Za-z_]+(?:\/[A-Za-z_]+)?))?`;
const verbFirst=new RegExp(String.raw`^(?:turn|switch)\s+(on|off)\s+`+roomLights+"$","i");
const targetFirst=new RegExp(String.raw`^(?:turn|switch|make sure)\s+`+roomLights+String.raw`\s+(?:go(?:es)?\s+)?(on|off)$`,"i");

function lightingText(message:string) { return message.trim().replace(courtesy,"").replace(/[.!?]$/,"").trim(); }

/** A recurring lighting instruction is never an immediate device command, even
 * when its time/conditions cannot be safely converted into a daily schedule. */
export function implicitRecurringRoomLighting(message:string):boolean{
 const q=lightingText(message);
 return /^(?:(?:every|each)\s+[^,]{1,45},?\s+|(?:daily|nightly)[,\s]+)?(?:turn\s|switch\s|make sure\s)/i.test(q) &&
  /\blights?\b/i.test(q) &&
  /\b(?:every|each)\s+(?:day|night|morning|evening|week|weekday|weekend|monday|tuesday|wednesday|thursday|friday|saturday|sunday)s?\b|\b(?:daily|nightly|weekly|weekdays|weekends)\b/i.test(q);
}

/** A timed device request must not become an immediate power proposal. This
 * recognizer protects routing only: it never determines a device or schedule. */
export function consumerTimedPowerRequest(message: string): boolean {
  const q = lightingText(message);
  if (/^(?:what|which|why|when|how|show|list|did|does|is|are)\b/i.test(q)) return false;
  const power = /\b(?:turn|switch|power)\s+(?:(?:it\s+)?(?:on|off)\b|[^.!?]{1,100}\b(?:on|off)\b)|\bmake sure\b[^.!?]{1,100}\b(?:on|off)\b/i.test(q);
  if (!power) return false;
  return /\b(?:automation|routine|schedule|scheduled|daily|nightly|weekly|weekdays|weekends|midnight|noon|tomorrow|tonight|later)\b|\b(?:every|each)\s+\w+|\bat\s+\d{1,2}\b|\bin\s+\d+\s*(?:seconds?|minutes?|hours?|days?|secs?|mins?|hrs?)\b|\b(?:when|after|before|until)\s+(?:i|we|sunrise|sunset)\b/i.test(q);
}

/** Supported daily room-light instructions produce a proposal, never an action.
 * Extra conditions/commands are not discarded or passed to the model fallback. */
export function parseDailyRoomLighting(message:string){
 const q=lightingText(message).replace(/^(?:create|set up|make|add)\s+(?:(?:a|an|new)\s+)*(?:automation|routine)\s+to\s+/i,"");
 const forms=[
  {pattern:new RegExp(String.raw`^(.+?)\s+`+repeat+String.raw`\s+at\s+`+clock+"$","i"), action:1, hours:2},
  {pattern:new RegExp(String.raw`^(.+?)\s+at\s+`+clock+String.raw`\s+`+repeat+"$","i"), action:1,hours:2},
  {pattern:new RegExp("^"+repeat+String.raw`\s+at\s+`+clock+String.raw`\s*,?\s+(.+)$`,"i"), action:5,hours:1},
 ];
 for(const {pattern,action,hours} of forms){
  const m=q.match(pattern);if(!m) continue;
  const v=m[action].match(verbFirst),t=m[action].match(targetFirst);
  if(!v&&!t)continue;
  const room=(v?.[2]||t![1]).trim(),desired=(v?.[1]||t![2]).toLowerCase()==="on";
  if(/\b(?:and|then|unless|except|not|if|never)\b/i.test(room))return null;
  let hour=Number(m[hours]);const meridiem=m[hours+2]?.toLowerCase();
  if(meridiem){if(hour<1||hour>12)return null;hour=hour%12+(meridiem==="pm"?12:0);}
  else if(hour>23||m[hours+1]===undefined)return null;
  return {room,desired,local_time:String(hour).padStart(2,"0")+":"+(m[hours+1]||"00"),timezone:m[hours+3]||null};
 }
 return null;
}

/** Exact named daily power request, separate from room lighting. No model
 * interpretation of the target, weekday, permission or channel is used. */
export function parseDailyNamedPower(message: string) {
  const q = lightingText(message)
    .replace(/\.\s*Schedule it only; do not turn it (?:on|off) now$/i, "")
    .replace(/^(?:create|set up|make|add)\s+(?:(?:a|an|new|daily)\s+)*(?:automation|routine)\s+to\s+/i, "")
    .replace(/\b([ap])\.m\.?\b\.?/gi, "$1m")
    .replace(/\s+time$/i, "");
  const devicePower = String.raw`(?:turn|switch)\s+(on|off)\s+(?:(?:the|my)\s+)?([a-z0-9][a-z0-9 _-]{0,78}?)`;
  const zone = String.raw`(?:\s+(?:in\s+)?([A-Za-z_]+\/[A-Za-z_]+(?:\/[A-Za-z_]+)?))?`;
  const daily = String.raw`(?:\s+(?:every day|each day|daily))`;
  const time = String.raw`\s+at\s+(\d{1,2})(?::([0-5]\d))?\s*(am|pm)?`;
  const forms = [
    new RegExp("^"+devicePower+daily+time+zone+"$","i"),
    new RegExp("^"+devicePower+time+daily+zone+"$","i"),
    new RegExp("^"+devicePower+time+zone+daily+"$","i"),
    new RegExp("^"+devicePower+time+zone+"$","i"),
  ];
  // The final form needs a daily creation prefix, not a one-time clock request.
  const dailyPrefix = /^(?:create|set up|make|add)\s+(?:(?:a|an|new)\s+)*daily\s+(?:automation|routine)\b/i.test(lightingText(message));
  for (let i=0;i<forms.length;i++) {
    if(i===3&&!dailyPrefix)continue;
    const m=q.match(forms[i]); if(!m)continue;
    const [,action,device,h,minutes,meridiem,timezone]=m;
    if (/\b(?:and|then|unless|except|not|if|never|or|now|today|tomorrow|every|each|daily)\b/i.test(device)) return null;
    let hour=Number(h);
    if(meridiem){if(hour<1||hour>12)return null;hour=hour%12+(meridiem.toLowerCase()==="pm"?12:0);}
    else if(hour>23||minutes===undefined)return null;
    return {device:device.trim(),desired:action.toLowerCase()==="on",local_time:String(hour).padStart(2,"0")+":"+(minutes||"00"),timezone:timezone||null};
  }
  return null;
}

/** Compare canonical schedule values, not JSONB key order. */
export function sameConsumerSchedule(actual:unknown,expected:unknown):boolean {
 const zone=(expected as any)?.timezone;
 if(typeof zone!=="string")return false;
 const a=canonicalConsumerSchedule(actual,zone),b=canonicalConsumerSchedule(expected,zone);
 if(!a||!b)return false;
 const stable=(value:any):any=>Array.isArray(value)?value.map(stable):value&&typeof value==="object"?Object.fromEntries(Object.keys(value).sort().map(k=>[k,stable(value[k])])):value;
 return JSON.stringify(stable(a))===JSON.stringify(stable(b));
}
export function sameAutomationRevision(actual:unknown,expected:unknown):boolean {
 if(typeof actual!=="string"||typeof expected!=="string")return false;
 // Normalize ISO formatting without losing Postgres sub-millisecond precision.
 const parts=(v:string)=>{const m=v.match(/^(.*?)(?:\.(\d+))?(Z|[+-]\d\d(?::?\d\d)?)$/);if(!m)return null;const t=Date.parse(m[1]+m[3]);return Number.isFinite(t)?[t,(m[2]||"").padEnd(9,"0")]:null;};
 const a=parts(actual),b=parts(expected);
 return !!a&&!!b&&a[0]===b[0]&&a[1]===b[1];
}
export function describeScheduledAutomation(trigger:any,actions:ReadonlyArray<{device_id:string;command:Record<string,unknown>}>,devices:ReadonlyArray<{id:string;name?:string}>):string {
 const time=String(trigger.local_time||"");
 const m=time.match(/^(\d{2}):(\d{2})$/);
 const local=m?(Number(m[1])%12||12)+":"+m[2]+(Number(m[1])>=12?" PM":" AM"):time;
 const repeat=trigger.schedule_type==="daily"?"Every day":trigger.schedule_type==="weekdays"?"Selected weekdays":"Once";
 return repeat+" at "+local+" ("+trigger.timezone+"). "+actions.map(a=>{const [key,value]=Object.entries(a.command)[0]||[];const name=devices.find(d=>d.id===a.device_id)?.name||"Selected device";return name+(key&&/^switch_\d+$/.test(key)?" · Channel "+key.slice(7):"")+" — "+(value===true?"Turn on":"Turn off");}).join("; ")+". Activates future scheduled runs only. No device will be operated now.";
}
