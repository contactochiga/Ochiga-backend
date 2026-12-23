import { parseVisitorReadTarget } from "../domains/visitors/visitorReadTarget";
import { facilityOccupancyIntent } from "./facilityOccupancyIntent";
import { facilityOperationalReportIntent } from "./facilityOperationalReportIntent";
import { facilityAutomationInventoryIntent } from "./facilityAutomationInventoryIntent";
import { facilityAutomationApprovalsIntent } from "./facilityAutomationApprovalsIntent";
import { consumerElectricityRead, isMaintenanceIssueStatusQuestion, isMaintenanceOpenSelectionQuestion } from "./consumerStatusQuestions";
import { consumerTimedPowerRequest, implicitRecurringRoomLighting } from "../../services/consumerAutomationProposal";
import { communityPublishIntent, parseCommunityInteraction } from "./communityMutation";
import { utilityTelemetryIntent } from "./utilityTelemetryIntent";
import { visitorCreateIntent, parseVisitorDecision } from "./visitorMutation";
import { sceneMutationOperation } from "./sceneMutation";
import type { SemanticFrame, SemanticConstraint, SemanticEntity, SemanticOperation } from "../contracts/semanticFrame";
import { type OyiDomain, isBusinessDomain } from "../runtime/languageUnderstanding";
import { isExplicitMaintenanceTurn, maintenanceAppointmentInstruction } from "./conversationIntentRouting";
import { normalizeLanguage } from "./LanguageNormalizer";
import { resolveReferences } from "./ReferenceResolver";
import { resolveTemporalScope } from "./TemporalResolver";

const ROOM_PATTERN = /\b(Bedroom\s*\d+|living room|master bedroom|kitchen|bathroom|room\s+\d+)\b/i;
const DEVICE_PATTERN = /\b([A-Za-z0-9' -]+?(?:light|switch|socket|plug|tv|air conditioner|ac|camera|channel\s*\d+))\b/i;

// A named status question is read-only, even if "switch off" occurs in the device name and state.
// Reject compound requests here; they must not be silently reduced to a status query.
export function explicitDeviceStatusQuestion(raw: string): string | null {
 const q=raw.trim().replace(/^(?:oyi[,:]?\s*)?(?:please\s+)?/i,"").replace(/[?.!]+$/,"");
 if(/\b(?:and then|then|and\s+(?:turn|switch|set|run|delete|remove|activate))\b/i.test(q))return null;
 const match=q.match(/^(?:is|are)\s+(?:the\s+|my\s+)?(.+?)\s+(?:currently\s+)?(?:on|off|online|offline|working)(?:\s+now)?$/i) ||
 q.match(/^(?:what is|what's|check|show me|tell me)\s+(?:the\s+)?(?:current\s+)?(?:state|status)\s+of\s+(?:the\s+|my\s+)?(.+)$/i);
 if(!match||!/\b(?:device|switch|light|socket|plug|tv|ac|air conditioner|camera)\b/i.test(match[1]))return null;
 return match[1].trim();
}

function deviceOperation(text: string): SemanticOperation | null {
  if (/\bturn\s+on|switch\s+on\b/i.test(text)) return "device.power.on";
  if (/\bturn\s+off|switch\s+off\b/i.test(text)) return "device.power.off";
  // Natural target-first imperatives ("turn the second device off") are
  // still mutations, not device availability reads or ordinal drill-downs.
  if (/\b(?:turn|switch)\b[^.!?]{0,80}\b(?:device|light|switch|socket|plug|tv|ac|air conditioner|it|one)\b[^.!?]{0,80}\boff\b/i.test(text)) return "device.power.off";
  if (/\b(?:turn|switch)\b[^.!?]{0,80}\b(?:device|light|switch|socket|plug|tv|ac|air conditioner|it|one)\b[^.!?]{0,80}\bon\b/i.test(text)) return "device.power.on";
  if (/\bdevices?\b.*\b(offline|online|available|availability|unavailable|down)\b|\b(offline|online|available|availability|unavailable|down)\b.*\bdevices?\b/i.test(text)) return "device.availability";
  if (/\bshow\b.*\bactivity\b/i.test(text)) return "device.activity";
  if (/\bshow\b.*\b(failures|failed|faults)\b/i.test(text)) return "device.failures";
  if (/\bdiagnose|why\b/i.test(text)) return "device.diagnosis";
  if (/\brelationships|related\b/i.test(text)) return "device.relationships";
  if (/\bis\b.*\bon\b|\bstatus\b|\bworking\b/i.test(text)) return "device.status";
  return null;
}

// Adjective-first account inventory is the same read as "which utilities
// are active?". Match only a standalone read, not a payment or compound turn.
function activeUtilityAccountsRead(text: string): boolean {
  return /^(?:oyi[,:]?\s+)?(?:please\s+)?(?:(?:can|could|would) you\s+)?(?:show(?: me)?|list|check|tell me|what are|which are)\s+(?:(?:the|my|our)\s+)?(?:(?:currently\s+)?(?:active|enabled|connected)\s+)utility accounts?(?:\s+(?:for|in|across|at)\s+(?:(?:this|the|my|our)\s+)?(?:estate|facility|home))?(?:\s+please)?[?.!]*$/i.test(text);
}

function operationFor(text: string, fallback: string): SemanticOperation {
  if (/\bwallet\b/i.test(text) && /\b(?:balance|how much (?:do i have|is in|left))\b/i.test(text) && !/\b(?:transactions?|history|fund|funding|top up|withdraw|transfer|pay|purchase|buy)\b/i.test(text)) return "inspect";
  const device = deviceOperation(text);
  if (device) return device;
  if (/\b(wallet|transactions?)\b.*\b(history|transactions?|recent)\b|\bshow wallet history\b|\brecent transactions?\b/i.test(text)) return "wallet.history";
  if (/\butilities?\b.*\b(active|enabled|connected|available|on)\b|\bwhich utilities?\b.*\b(active|enabled|connected|available|on)\b/i.test(text)) return "utilities.active";
  if (/\butilities?\b.*\b(usage|use|consumption|used)\b|\b(electricity|power|water|internet|gas)\b.*\b(usage|use|consumption|used)\b/i.test(text)) return "utilities.usage";
  if (/\b(meter|utility)\b.*\b(balance|credit)\b|\b(balance|credit)\b.*\b(meter|utility)\b/i.test(text)) return "utilities.balance";
  if (/\bmeter\b/i.test(text)) return "utilities.meter";
  if (/\butilities?\b.*\b(spent|spend|spending|cost|costs?|paid|payment)\b|\b(how much|spend|spent|spending|cost|costs?|paid)\b.*\b(utilities?|electricity|power|water|internet|gas)\b/i.test(text)) return "utilities.spending";
  // A bare spending question with no utility keyword ("What did I spend
  // this week?") is a wallet question by default -- the utilities.spending
  // branch above already wins whenever a utility keyword IS present, so
  // this generic fallback only ever fires once that's been ruled out.
  if (/\b(?:what did i|how much (?:did i|have i))\b[^.!?]{0,20}\b(?:spend|spent|pay|paid)\b/i.test(text)) return "wallet.history";
  return fallback as SemanticOperation;
}

function domainFor(text: string, normalizedDomain: OyiDomain | null, operation: SemanticOperation): OyiDomain | null {
  // classifyDomain (languageUnderstanding.ts) deliberately checks office/
  // corporate business phrasing before any Consumer/Facility smart-home
  // pattern, specifically so office_internal/public_corporate questions
  // never get stolen by generic branches like "reports" or "home" -- but
  // that ordering only protects against classifyDomain's OWN later
  // branches. This function's device/wallet/utilities operation heuristic
  // is a separate, independent override that ran unconditionally, so a
  // business question that happened to also contain device-operation
  // vocabulary (e.g. "how many devices are online in this portfolio?" --
  // "devices...online" reads as device.availability) would silently be
  // reclassified as "devices" and lose its already-correct business
  // domain entirely. Caught via live capabilityService.resolve() testing
  // during the Portfolio capability's regression pass, not by capability-
  // level tests (which call buildReadResponse directly and never exercise
  // this classifier at all) -- a caution for testing every future domain
  // the same way. Once classifyDomain has already resolved one of these
  // domains, nothing here should be allowed to override it.
  if (isBusinessDomain(normalizedDomain)) return normalizedDomain;
  if (operation.startsWith("device.")) return "devices";
  if (operation.startsWith("wallet.")) return "wallet";
  if (operation.startsWith("utilities.")) return "utilities";
  if (/\b(devices?|light|switch|socket|plug|tv|air conditioner|ac|channel\s*\d+)\b/i.test(text)) return "devices";
  return normalizedDomain;
}

function entityFor(text: string, domain: OyiDomain | null): SemanticEntity | null {
  if (domain === "devices") {
    const device = text.match(DEVICE_PATTERN)?.[0] || (/\b(light|switch|socket|plug|tv|ac)\b/i.test(text) ? RegExp.lastMatch : "");
    if (device) return { type: "device", text: device, normalizedText: device.replace(/\s+/g, " ").trim(), confidence: 0.82 };
  }
  if (domain === "rooms") {
    const room = text.match(ROOM_PATTERN)?.[0];
    if (room) return { type: "room", text: room, normalizedText: room.replace(/\s+/g, " ").trim(), confidence: 0.88 };
  }
  if (domain === "wallet") return { type: "wallet", text: "wallet", normalizedText: "wallet", confidence: 0.9 };
  if (domain === "utilities") return { type: "utility", text: "utilities", normalizedText: "utilities", confidence: 0.84 };
  return null;
}

function constraintsFor(text: string, domain: OyiDomain | null): SemanticConstraint[] {
  const constraints: SemanticConstraint[] = [];
  const room = text.match(ROOM_PATTERN)?.[0];
  if (room && domain !== "rooms") {
    constraints.push({ type: "room", text: room, normalizedText: room.replace(/\s+/g, " ").trim(), confidence: 0.88 });
  }
  const channel = text.match(/\bchannel\s*\d+\b/i)?.[0];
  if (channel) constraints.push({ type: "channel", text: channel, normalizedText: channel.replace(/\s+/g, " ").trim(), confidence: 0.9 });
  return constraints;
}

export function parseContextualMessageReply(raw:string){
 const match=raw.trim().replace(/^(?:oyi[,:]?\s*)?(?:please\s+)?/i,"").match(/^reply to (?:the )?(first|second|third|fourth|fifth|that|this) message:\s*([\s\S]{1,2000})$/i);
 return match&&match[2].trim()?{reference:match[1].toLowerCase(),body:match[2].trim()}:null;
}

export function namedConversationRead(raw: string): string | null {
 const text=raw.trim().replace(/^(?:oyi[,:]?\s*)?(?:please\s+)?/i,"");
 const match=text.match(/^(?:show(?: me)?|summari[sz]e|review)\s+(?:my\s+)?(?:recent\s+)?conversation\s+with\s+([^\n.!?:;]{1,120})[?.!]?$/i);
 const name=match?.[1]?.trim();
 if(!name || /\b(?:and|then|send|reply|delete|mark|unlock|turn|switch|approve|cancel)\b/i.test(name))return null;
 return name;
}

// A count of two personal inboxes is one read-only operation, not an
// instruction to separately act on the messages or notifications.
function isCombinedUnreadCount(text: string): boolean {
  return /^(?:how many|count|show(?: me)?(?: how many)?|check) +(?:my +)?(?:unread +messages? +and +(?:unread +)?notifications?|unread +notifications? +and +(?:unread +)?messages?)(?: +do i have| +are there| +for (?:my|this) home)?[?.!]?$/i.test(text.replace(/\s+/g, " "));
}

export function parseSemanticFrame(rawText: unknown, surface?: string): SemanticFrame {
  const normalized = normalizeLanguage(rawText);
  const consumerRead = surface === "consumer" && !isBusinessDomain(normalized.domain) && !normalized.mutation_intent;
  const electricityRead = consumerRead ? consumerElectricityRead(normalized.raw_text) : null;
  const maintenanceDetail = consumerRead && (isMaintenanceIssueStatusQuestion(normalized.raw_text) || isMaintenanceOpenSelectionQuestion(normalized.raw_text));
  const maintenance = !isBusinessDomain(normalized.domain) && (maintenanceDetail || isExplicitMaintenanceTurn(normalized.normalized_text));
  const appointmentInstruction = maintenance ? maintenanceAppointmentInstruction(normalized.raw_text) : null;
  const automationRequest = normalized.raw_text.trim().replace(/^(?:oyi[,:]?\s*)?(?:please\s+)?(?:(?:can|could|would) you\s+)?/i, "");
  const createAutomation = !isBusinessDomain(normalized.domain) && ((surface === "consumer" && (consumerTimedPowerRequest(normalized.raw_text) || implicitRecurringRoomLighting(normalized.raw_text))) || /^(?:create|set up|make|add)\s+(?:(?:a|an|new)\s+)*(?:automation|routine)\b/i.test(automationRequest));
  const editAutomation = !isBusinessDomain(normalized.domain) && /^(?:edit|change|reschedule)\s+[^.!?]*\b(?:automation|routine)\b/i.test(automationRequest);
  const lifecycle = !isBusinessDomain(normalized.domain) ? automationRequest.match(/^(pause|disable|resume|enable|activate|test|delete|remove)\s+(?:my\s+|the\s+)?(?:automation\s+.+?|.+?\s+automation)[.!]?$/i) : null;
  const automationOperation: SemanticOperation | null = createAutomation ? "automation.create" : editAutomation ? "automation.edit" : lifecycle ? (/^test$/i.test(lifecycle[1]) ? "automation.test" : /^(delete|remove)$/i.test(lifecycle[1]) ? "automation.delete" : /^(pause|disable)$/i.test(lifecycle[1]) ? "automation.pause" : "automation.resume") : null;
  const suggestAutomation = !isBusinessDomain(normalized.domain) && /^(?:oyi[,:]?\s*)?(?:please\s+)?(?:suggest|recommend)\s+[^.!?]*\b(?:automation|routine)\b/i.test(normalized.raw_text.trim());
  const integrationRead = !suggestAutomation && !isBusinessDomain(normalized.domain) && !normalized.mutation_intent && !/\b(?:connect|disconnect|reconnect|link|unlink|sync|configure|setup|set up|enable|disable|remove|add|turn|switch)\b/i.test(normalized.raw_text) && /\b(?:integrations?|connected systems|tuya|smart life|alexa|google assistant|apple home|oyi edge|oyi watch)\b/i.test(normalized.raw_text) && /\b(?:status|connected|linked|available|working|show|list|which|what|check|is|are)\b/i.test(normalized.raw_text);
  // Explicit inbox reads take precedence over incidental device/room wording.
  // Never reinterpret a compound command as a read or downgrade a mutation.
  const inboxText = normalized.raw_text.trim().replace(/^(?:oyi[,:]?\s*)?(?:please\s+)?/i, "");
  const inboxRead = !isBusinessDomain(normalized.domain) && !normalized.mutation_intent &&
    !/\b(?:and then|and\s+(?:turn|switch|send|delete|mark|unlock|open|close|enable|disable|approve)|send|delete|dismiss|acknowledge|mark|reply|turn|switch|unlock|enable|disable|approve|cancel)\b/i.test(inboxText) &&
    /^(?:show|list|check|what|which|how many|do i have|have i received|any|summari[sz]e)\b/i.test(inboxText);
  const facilityAssets = surface === "facility" && !isBusinessDomain(normalized.domain) && !normalized.mutation_intent && /^(?:show(?: me)?|list|check) +(?:(?:the|our|my) +)?(?:current +)?(?:facility +)?(?:asset inventory|registered facility assets|registered assets)(?: +(?:for|in) +(?:this|the active) +(?:estate|facility))?[?.!]?$/i.test(inboxText.replace(/\s+/g, " "));
  const combinedUnreadCount = consumerRead && isCombinedUnreadCount(inboxText);
  const inboxDomain: OyiDomain | null = (combinedUnreadCount || inboxRead && /\bnotifications?\b/i.test(inboxText)) ? "notifications" :
    inboxRead && (namedConversationRead(inboxText) || /\b(?:(?:unread|new|recent|latest) messages?|messages? (?:are )?(?:unread|new))\b/i.test(inboxText)) ? "messages" : null;
  const notificationAck = !isBusinessDomain(normalized.domain) && (/^mark (?:the )?notification\b[\s\S]{0,250}\bas read[.!]?$/i.test(inboxText) || /^mark all (?:my )?(?:unread )?notifications as read[.!]?$/i.test(inboxText));
  const contextualReply = !isBusinessDomain(normalized.domain) && Boolean(parseContextualMessageReply(inboxText));
  const messageSend = contextualReply || /^(?:send (?:a )?message\b|message\s+[^:\n]{1,120}:)/i.test(inboxText);
  const sceneOperation = !isBusinessDomain(normalized.domain) ? sceneMutationOperation(normalized.raw_text) : null;
  const visitorCreate = !isBusinessDomain(normalized.domain) && visitorCreateIntent(normalized.raw_text);
  const visitorDecision = !isBusinessDomain(normalized.domain) ? parseVisitorDecision(normalized.raw_text) : null;
  const visitorRead = !isBusinessDomain(normalized.domain)&&!normalized.mutation_intent&&!visitorDecision&&!visitorCreate ? parseVisitorReadTarget(normalized.raw_text) : null;
  const statusTarget = !contextualReply && !isBusinessDomain(normalized.domain) && !sceneOperation && !automationOperation && !maintenance && !electricityRead && !visitorRead ? explicitDeviceStatusQuestion(normalized.raw_text) : null;
  const telemetry = !isBusinessDomain(normalized.domain) ? utilityTelemetryIntent(normalized.raw_text) : null;
  const activeUtilityAccounts = normalized.domain === "utilities" && !normalized.mutation_intent && activeUtilityAccountsRead(normalized.normalized_text);
  // Generic "status" otherwise becomes device.status before domain routing.
  const facilityAutomationRead = surface === "facility" && !normalized.mutation_intent && !isBusinessDomain(normalized.domain) && (Boolean(facilityAutomationInventoryIntent(normalized.normalized_text)) || facilityAutomationApprovalsIntent(normalized.normalized_text));
  const facilityReportRead = surface === "facility" && !normalized.mutation_intent && !isBusinessDomain(normalized.domain) && Boolean(facilityOperationalReportIntent(normalized.normalized_text));
  const facilityOccupancy = surface === "facility" && !normalized.mutation_intent && facilityOccupancyIntent(normalized.raw_text);
  const communityInteraction=parseCommunityInteraction(normalized.raw_text);
  const communityPublish=communityPublishIntent(normalized.raw_text);
  const operation = communityPublish ? "community.post.create" : communityInteraction ? communityInteraction.operation : visitorDecision ? visitorDecision.operation : visitorCreate ? "visitor.create" : visitorRead ? "inspect" : facilityReportRead ? "summarize" : facilityOccupancy ? "facility.occupancy" : facilityAutomationRead ? (normalized.operation === "list" ? "list" : "inspect") : facilityAssets ? "facility.assets.inventory" : statusTarget ? "device.status" : messageSend ? "messages.send" : notificationAck ? "notifications.acknowledge" : combinedUnreadCount ? "communications.unread_counts" : inboxDomain ? "list" : integrationRead ? "integrations.status" : (electricityRead || activeUtilityAccounts) ? "utilities.active" : maintenanceDetail ? "inspect" : sceneOperation || automationOperation || (suggestAutomation ? "automation.suggest" : appointmentInstruction || (maintenance ? normalized.operation as SemanticOperation : telemetry || operationFor(normalized.normalized_text, normalized.operation)));
  const domain = communityPublish || communityInteraction ? "community" : visitorCreate || visitorDecision || visitorRead ? "visitors" : facilityReportRead ? "reports" : facilityOccupancy ? "global" : facilityAutomationRead ? "automations" : facilityAssets ? "devices" : statusTarget ? "devices" : messageSend ? "messages" : notificationAck ? "notifications" : inboxDomain || (integrationRead ? "devices" : sceneOperation ? "scenes" : (automationOperation || suggestAutomation) ? "automations" : maintenance ? "maintenance" : domainFor(normalized.normalized_text, normalized.domain, operation));
  const primaryEntity: SemanticEntity | null = !facilityAssets && !facilityReportRead && !facilityOccupancy && !facilityAutomationRead && statusTarget ? {type:"device",text:statusTarget,normalizedText:statusTarget.toLowerCase(),confidence:0.95} : entityFor(normalized.normalized_text, domain);
  const constraints = constraintsFor(normalized.normalized_text, domain);
  return {
    rawText: normalized.raw_text,
    normalizedText: normalized.normalized_text,
    operation,
    domain,
    primaryEntity,
    constraints,
    temporalScope: resolveTemporalScope(normalized.normalized_text),
    references: resolveReferences(normalized.normalized_text),
    confidence: primaryEntity ? Math.max(0.75, primaryEntity.confidence) : 0.72,
    ambiguity: { required: false, reason: null, candidates: [] },
    corrections: normalized.corrections,
    mutationIntent: communityPublish || Boolean(communityInteraction) || Boolean(visitorDecision) || visitorCreate || (!statusTarget && (messageSend || notificationAck || Boolean(sceneOperation) || Boolean(automationOperation) || Boolean(appointmentInstruction) || normalized.mutation_intent || operation.startsWith("device.power."))),
  };
}
