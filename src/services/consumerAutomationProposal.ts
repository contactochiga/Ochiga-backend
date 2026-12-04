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
