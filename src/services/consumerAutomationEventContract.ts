import { isRegisteredTriggerEventType } from "../intelligence-core/triggerRegistry";

// Initial candidates only. Discovery and execution remain disabled until
// publishers, authority, durable delivery and run-ledger changes are verified.
export const CONSUMER_EVENT_CANDIDATES = ["device.online","device.offline","visitor_access.used","visitor_access.exited","maintenance.created","maintenance.completed"] as const;
export type ConsumerEventTrigger = { type:"event"; event_type:typeof CONSUMER_EVENT_CANDIDATES[number] };
export type ConsumerEventScope = { estate_id:string|null; home_id:string|null };
export function matchConsumerAutomationEvent(rule:ConsumerEventScope & {enabled:boolean;surface:string;trigger:unknown},event:ConsumerEventScope & {id:string;event_type:string;metadata?:Record<string,unknown>|null}):{ok:true;occurrenceKey:string}|{ok:false;reason:string}{
 const deny=(reason:string)=>({ok:false as const,reason});
 if(rule.surface!=="consumer" || rule.enabled!==true) return deny("rule_not_enabled");
 if(!rule.estate_id || !rule.home_id || rule.estate_id!==event.estate_id || rule.home_id!==event.home_id) return deny("scope_mismatch");
 if(event.metadata?.automation_origin===true) return deny("automation_origin");
 if(typeof event.id!=="string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(event.id)) return deny("missing_event_identity");
 const trigger=rule.trigger as ConsumerEventTrigger|null;
 if(!trigger || trigger.type!=="event" || !CONSUMER_EVENT_CANDIDATES.some(t=>t===trigger.event_type) || !isRegisteredTriggerEventType(trigger.event_type) || trigger.event_type!==event.event_type) return deny("trigger_mismatch");
 return {ok:true,occurrenceKey:"event:"+event.id};
}
