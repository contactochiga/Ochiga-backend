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

/** Configuration is narrower than the candidate registry. Only the two
 * maintenance publishers have a dedicated durable queue in this release. */
export const CONSUMER_EVENT_CONFIGURED_TYPES = ["maintenance.created","maintenance.completed"] as const;
export function validateConsumerEventTrigger(input:unknown, surface:string, enabled:boolean, scope:ConsumerEventScope, featureEnabled:boolean){
 const deny=(error:string,code:string)=>({ok:false as const,error,code});
 if(!featureEnabled)return deny("Event automation is not enabled.","event_automation_disabled");
 if(surface!=="consumer"||!scope.home_id||!scope.estate_id)return deny("Event automation requires an active consumer home.","event_scope_required");
 if(!input||typeof input!=="object"||Array.isArray(input))return deny("Invalid event trigger.","invalid_event_trigger");
 const raw=input as Record<string,unknown>;
 if(raw.type!=="event"||Object.keys(raw).some(k=>!["type","event_type"].includes(k))||!CONSUMER_EVENT_CONFIGURED_TYPES.some(t=>t===raw.event_type)||!isRegisteredTriggerEventType(String(raw.event_type)))return deny("Unsupported event trigger.","unsupported_event_trigger");
 return {ok:true as const,trigger:{type:"event" as const,event_type:String(raw.event_type)},enabled};
}
