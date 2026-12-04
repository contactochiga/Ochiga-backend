import type { SemanticFrame, SemanticConstraint, SemanticEntity, SemanticOperation } from "../contracts/semanticFrame";
import { type OyiDomain, isBusinessDomain } from "../runtime/languageUnderstanding";
import { isExplicitMaintenanceTurn, maintenanceAppointmentInstruction } from "./conversationIntentRouting";
import { normalizeLanguage } from "./LanguageNormalizer";
import { resolveReferences } from "./ReferenceResolver";
import { resolveTemporalScope } from "./TemporalResolver";

const ROOM_PATTERN = /\b(Bedroom\s*\d+|living room|master bedroom|kitchen|bathroom|room\s+\d+)\b/i;
const DEVICE_PATTERN = /\b([A-Za-z0-9' -]+?(?:light|switch|socket|plug|tv|air conditioner|ac|camera|channel\s*\d+))\b/i;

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

function operationFor(text: string, fallback: string): SemanticOperation {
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

export function parseSemanticFrame(rawText: unknown): SemanticFrame {
  const normalized = normalizeLanguage(rawText);
  const maintenance = !isBusinessDomain(normalized.domain) && isExplicitMaintenanceTurn(normalized.normalized_text);
  const appointmentInstruction = maintenance ? maintenanceAppointmentInstruction(normalized.raw_text) : null;
  const explicitSceneRun = /^(?:oyi[,:]?\s*)?(?:please\s+)?(?:run|activate|start)\s+(?:my\s+|the\s+)?(?:scene\s+.+?|.+?\s+scene)[.!]?$/i.test(normalized.raw_text.trim());
  const lifecycle = normalized.raw_text.trim().match(/^(?:oyi[,:]?\s*)?(?:please\s+)?(pause|disable|resume|enable|activate|test|delete|remove)\s+(?:my\s+|the\s+)?(?:automation\s+.+?|.+?\s+automation)[.!]?$/i);
  const createAutomation = !isBusinessDomain(normalized.domain) && /^(?:oyi[,:]?\s*)?(?:please\s+)?(?:create|set up|make)\s+(?:a\s+|an\s+|new\s+)?automation\b/i.test(normalized.raw_text.trim());
  const editAutomation = !isBusinessDomain(normalized.domain) && /^(?:oyi[,:]?\s*)?(?:please\s+)?(?:edit|change|reschedule)\s+[^.!?]*\bautomation\b/i.test(normalized.raw_text.trim());
  const sceneManagement = !isBusinessDomain(normalized.domain) && !editAutomation && !createAutomation && !lifecycle ? normalized.raw_text.trim().match(/^(?:oyi[,:]?\s*)?(?:please\s+)?(create|make|edit|change|delete|remove)\s+[^.!?]*\bscene\b/i) : null;
  const suggestAutomation = !isBusinessDomain(normalized.domain) && /^(?:oyi[,:]?\s*)?(?:please\s+)?(?:suggest|recommend)\s+[^.!?]*\b(?:automation|routine)\b/i.test(normalized.raw_text.trim());
  const integrationRead = !isBusinessDomain(normalized.domain) && !normalized.mutation_intent && !/\b(?:connect|disconnect|reconnect|link|unlink|sync|configure|setup|set up|enable|disable|remove|add|turn|switch)\b/i.test(normalized.raw_text) && /\b(?:integrations?|connected systems|tuya|smart life|alexa|google assistant|apple home|oyi edge|oyi watch)\b/i.test(normalized.raw_text) && /\b(?:status|connected|linked|available|working|show|list|which|what|check|is|are)\b/i.test(normalized.raw_text);
  const operation = integrationRead ? "integrations.status" : suggestAutomation ? "automation.suggest" : sceneManagement ? (/^(create|make)$/i.test(sceneManagement[1])?"scene.create":/^(delete|remove)$/i.test(sceneManagement[1])?"scene.delete":"scene.edit") : editAutomation ? "automation.edit" : createAutomation ? "automation.create" : lifecycle ? (/^test$/i.test(lifecycle[1]) ? "automation.test" : /^(delete|remove)$/i.test(lifecycle[1]) ? "automation.delete" : /^(pause|disable)$/i.test(lifecycle[1]) ? "automation.pause" : "automation.resume") : explicitSceneRun ? "scene.run" : appointmentInstruction || (maintenance ? normalized.operation as SemanticOperation : operationFor(normalized.normalized_text, normalized.operation));
  const domain = integrationRead ? "devices" : suggestAutomation ? "automations" : sceneManagement ? "scenes" : editAutomation ? "automations" : createAutomation ? "automations" : lifecycle ? "automations" : explicitSceneRun ? "scenes" : maintenance ? "maintenance" : domainFor(normalized.normalized_text, normalized.domain, operation);
  const primaryEntity = entityFor(normalized.normalized_text, domain);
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
    mutationIntent: Boolean(sceneManagement) || editAutomation || createAutomation || Boolean(lifecycle) || explicitSceneRun || Boolean(appointmentInstruction) || normalized.mutation_intent || operation.startsWith("device.power."),
  };
}
