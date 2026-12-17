import type { CanonicalConversationRequest } from "../contracts/canonicalConversation";
import type { SemanticFrame } from "../contracts/semanticFrame";

function question(message: string): string {
  return message.toLowerCase().replace(/[’‘]/g, "'").trim()
    .replace(/^(?:oyi[,:]?\s+)?(?:please\s+)?/, "").replace(/[?.!]+$/, "").trim();
}

export function isContextStatusQuestion(message: string): boolean {
  return /^what(?:'s| is) happening(?: (?:right )?now)?(?: here(?: (?:right )?now)?)?$/.test(question(message));
}

export function isExplicitHomeStatusQuestion(message: string): boolean {
  return /^what(?:'s| is) happening (?:in|at|around) (?:my|our|this|the) (?:home|house|apartment)(?: (?:right )?now)?$/.test(question(message));
}

export function isActiveDeviceQuestion(message: string): boolean {
  return /^(?:(?:which|what) devices? (?:are|is) (?:currently )?active|(?:show|list)(?: me)? (?:the |my )?active devices?)(?: (?:right )?now)?$/.test(question(message));
}

// Read-only phrase boundaries deliberately exclude action and compound turns.
export function isMaintenanceOpenSelectionQuestion(message: string): boolean {
  return /^(?:which|what) (?:maintenance (?:requests?|issues?)|repair requests?) (?:is|are) (?:still )?(?:open|unresolved)(?: (?:in|for) (?:my|our|this|the) home)?$/.test(question(message));
}

export function isMaintenanceIssueStatusQuestion(message: string): boolean {
  const q = question(message);
  return /^what(?:'s| is) (?:the )?status of (?:the |my )?[a-z0-9 -]{1,100} (?:issues?|faults?|repairs?)$/.test(q)
    && !/\b(?:then|and|device|switch|sensor|automation|scene|visitor|payment|wifi|network|account)\b/.test(q);
}

export function consumerElectricityRead(message: string): "account" | "bills" | null {
  const q = question(message);
  const tail = "(?: (?:in|for|at) (?:my|our|this|the) (?:home|house|apartment))?";
  if (new RegExp("^(?:(?:show(?: me)?|check)(?: the| my| our)? electricity account status|what(?:'s| is) (?:the status of (?:the |my |our )?electricity account|(?:the |my |our )?electricity account status))" + tail + "$").test(q)) return "account";
  if (new RegExp("^(?:(?:show(?: me)?|list|check)(?: the| my| our)? electricity (?:bills?(?: and dues)?|dues|charges)|what (?:is|are) (?:the |my |our )?electricity (?:bills?(?: and dues)?|dues|charges))" + tail + "$").test(q)) return "bills";
  return null;
}

// UI location selects a read capability only; it can never confer access
// or substitute for the server's resolved home/membership.
export function applyConsumerStatusQuestion(input: CanonicalConversationRequest, frame: SemanticFrame): SemanticFrame {
  if (input.surface !== "consumer" || frame.mutationIntent) return frame;
  const ui = (input.context || {}) as Record<string, unknown>;
  const module = String(input.module || ui.module || "").toLowerCase();
  const path = String(ui.route || ui.page || "").split(/[?#]/, 1)[0].replace(/\/$/, "");
  const selectedDevice = input.device_id || ui.device_id
    || (input.target?.target_type === "device" && input.target.target_id)
    || (["device", "device_channel"].includes(String(input.operational_object?.object_type)) && input.operational_object?.canonical_id);
  const deviceWorkspace = ["/devices"].includes(path) || ["devices", "device"].includes(module);
  const homeWorkspace = ["/ai", "/home"].includes(path) && (!module || ["home", "ai", "intelligence", "dashboard"].includes(module))
    || (!path && (!module || ["home", "ai", "intelligence"].includes(module)));
  if (isActiveDeviceQuestion(input.message) || (isContextStatusQuestion(input.message) && deviceWorkspace && !selectedDevice)) {
    return { ...frame, domain: "devices", operation: "device.availability", primaryEntity: null, references: [] };
  }
  if (isExplicitHomeStatusQuestion(input.message) || (isContextStatusQuestion(input.message) && homeWorkspace && !selectedDevice && !(input.room_id || ui.room_id))) {
    return { ...frame, domain: "home", operation: "summarize", primaryEntity: null, references: [] };
  }
  return frame;
}
