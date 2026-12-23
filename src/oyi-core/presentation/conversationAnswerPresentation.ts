import { isActiveDeviceQuestion, isContextStatusQuestion } from "../interpretation/consumerStatusQuestions";
import { explicitDeviceStatusQuestion } from "../interpretation/SemanticFrameParser";
import { resolveMaintenanceCandidate } from "../domains/maintenance/maintenanceTargetResolver";
import type {
  IntelligenceFact,
} from "../contracts/canonicalConversation";
import type { IntelligenceRequestContract } from "../interpretation/conversationIntentRouting";
import { utilitySpendingRows } from "../domains/utilities/utilityConversationAnswers";
import { safeDateLabel } from "./timeFreshness";
import { commandOutcomeTruth, commandOutcomeLabel } from "./commandOutcomeTruth";

export type ConversationTableBlock = {
  type: "table";
  title?: string | null;
  columns: Array<{ key: string; label: string }>;
  rows: Array<Record<string, string | number | null>>;
  compact?: boolean;
  snapshot?: Record<string, string | null>;
};

// Oyi Conversational Runtime Completion Programme, Phase 4 -- adaptive
// response blocks. Siblings of ConversationTableBlock, same convention
// (a discriminated "type" field, plain-data shape, no HTML). Backend
// returns semantic presentation intent; the frontend (Office's
// renderResponseBlocks(), Consumer's existing block renderer) decides
// how to draw it. DomainResult.blocks stays loosely typed
// (Array<Record<string, unknown>>) -- these types are a convention
// capabilities follow, not a runtime-enforced union, matching how
// ConversationTableBlock itself already works.
export type ConversationKeyValueBlock = {
  type: "key_value";
  title?: string | null;
  items: Array<{ label: string; value: string }>;
};

export type ConversationStatusBlock = {
  type: "status";
  label: string;
  tone?: "neutral" | "positive" | "warning" | "critical" | null;
};

// A record-list is a table with an identity: each row carries a hidden
// id (never rendered as a visible column) so a later turn's ordinal/
// pronoun reference ("the first two") can resolve back to a specific
// record without the user repeating names or IDs. total_count/truncated
// let the frontend show "32 open leads, showing 10" honestly rather than
// implying the table is the complete set when it isn't.
export type ConversationRecordListBlock = {
  type: "record_list";
  title?: string | null;
  columns: Array<{ key: string; label: string }>;
  rows: Array<{ id: string; status?: string | null } & Record<string, string | number | null>>;
  total_count?: number | null;
  truncated?: boolean;
};

// warning: something the user should know but that isn't blocking.
// limitation: an honest "I can't do that yet" boundary -- distinct tone
// from a warning, never phrased as if it were an error on the user's part.
export type ConversationNoteBlock = {
  type: "warning" | "limitation";
  text: string;
};

export type ConversationBlock =
  | ConversationTableBlock
  | ConversationKeyValueBlock
  | ConversationStatusBlock
  | ConversationRecordListBlock
  | ConversationNoteBlock;

export type PresentationFactPredicates = {
  factAppliesToContract: (fact: IntelligenceFact, contract: IntelligenceRequestContract) => boolean;
  isResidentVisibleOperationalFact: (fact: IntelligenceFact) => boolean;
  isUsefulDeviceActivityFact: (fact: IntelligenceFact) => boolean;
  securityRiskAllowed: (claim: string, facts: IntelligenceFact[], threshold: number) => boolean;
};

function text(value: unknown) {
  return value === undefined || value === null ? "" : String(value).trim();
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function cleanLabel(value: unknown, fallback: string) {
  const raw = text(value);
  return raw || fallback;
}

function isUuid(value: unknown) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(text(value));
}

function residentSafeLabel(value: unknown, fallback: string) {
  const label = text(value);
  if (!label || isUuid(label) || /^[0-9a-f-]{18,}$/i.test(label)) return fallback;
  return label;
}

function humanCommandDirection(value: unknown) {
  const command = recordOf(value);
  for (const [key, raw] of Object.entries(command)) {
    if (/^switch_\d+$/i.test(key) || ["switch", "power", "on"].includes(key)) {
      if (typeof raw === "boolean") return raw ? "On" : "Off";
    }
  }
  return "";
}

function recentChangeRows(facts: IntelligenceFact[], contract: IntelligenceRequestContract, predicates: PresentationFactPredicates) {
  return facts.filter((fact) => {
    if (contract.scope_mode === "room_scope" && contract.target.canonical_id && fact.scope.room_id !== contract.target.canonical_id) return false;
    return predicates.factAppliesToContract(fact, contract)
      && predicates.isResidentVisibleOperationalFact(fact)
      && predicates.isUsefulDeviceActivityFact(fact);
  });
}

function groupRecentChangeRows(facts: IntelligenceFact[]) {
  const grouped = new Map<string, Record<string, string | number | null>>();
  for (const fact of facts) {
    const value = recordOf(fact.value);
    const command = recordOf(value.command || value.expected_state || value.normalized_command);
    const action = humanCommandDirection(command) || cleanLabel(text(value.action || value.status || fact.fact_type).replace(/_/g, " "), "Updated");
    const result = fact.fact_type === "command_execution" ? commandOutcomeLabel(value) : cleanLabel(text(value.status).replace(/_/g, " "), "Recorded");
    const channel = text(value.channel_code).replace(/^switch_/i, "Channel ") || null;
    const device = residentSafeLabel(cleanLabel(fact.object?.label, "Device").replace(/\s+switch_\d+$/i, "").replace(/\s+Channel\s+\d+$/i, ""), "Device");
    const room = residentSafeLabel(recordOf(fact.value).room_name || fact.scope.room_id, "");
    const latest = fact.occurred_at || fact.observed_at;
    const key = [fact.object?.canonical_id || "scope", action, result, channel || ""].join(":").toLowerCase();
    const existing = grouped.get(key);
    if (existing) {
      existing.count = Number(existing.count || 1) + 1;
      if (Date.parse(latest) > Date.parse(String(existing.occurred_at || ""))) existing.occurred_at = latest;
      continue;
    }
    grouped.set(key, {
      event_id: fact.source_id || fact.fact_id,
      target_type: fact.object?.object_type || "home",
      target_id: fact.object?.canonical_id || "",
      device_name: device,
      room_name: room || null,
      channel_label: channel,
      action,
      result,
      occurred_at: safeDateLabel(latest, "Time unavailable", "relative"),
      sort_at: latest || null,
      truth_state: fact.truth_state,
      device_family: text(recordOf(fact.value).device_family || recordOf(fact.value).category) || "device",
      count: 1,
    });
  }
  return Array.from(grouped.values()).sort((a, b) => Date.parse(String(b.sort_at || "")) - Date.parse(String(a.sort_at || "")));
}

function deviceAvailabilityRows(facts: IntelligenceFact[]) {
  return facts
    .filter((fact) => fact.fact_type === "device_availability")
    .map((fact) => {
      const value = recordOf(fact.value);
      const status = text(value.availability) || "unknown";
      const when = safeDateLabel(fact.occurred_at, "", "relative");
      const room = residentSafeLabel(value.room_name, "");
      const family = text(value.device_family || value.category || value.type) || "device";
      const rawName = residentSafeLabel(fact.object?.label, "");
      const isVirtual = Boolean(value.is_virtual || value.presentation_type === "virtual_appliance" || /ir.*(tv|ac|remote)|virtual/i.test(`${family} ${rawName}`));
      const parentName = residentSafeLabel(value.parent_device_name || value.physical_device_name, "");
      const displayName = rawName && !/^(device|air)$/i.test(rawName)
        ? isVirtual && parentName && !rawName.includes("—") ? `${rawName} — controlled through ${parentName}` : rawName
        : /tv/i.test(family) ? "TV — controlled through Smart IR Hub"
          : /ac|air|climate/i.test(family) ? "AC — controlled through Smart IR Hub"
            : /ir|hub|remote/i.test(family) ? "Smart IR Hub"
              : "Unnamed smart device";
      const explanation = status === "offline"
        ? "Fresh evidence reports this device offline."
        : status === "online"
          ? "Fresh evidence reports this device online."
          : status === "provider_disconnected"
            ? "The provider connection is not available."
            : status === "stale" || status === "expired"
              ? "The latest reading is not recent enough to confirm current availability."
              : "Oyi does not have enough evidence to confirm availability.";
      return {
        device_id: fact.object?.canonical_id || "",
        name: displayName,
        room: room || null,
        device_family: family,
        status,
        last_observed_at: when || null,
        explanation,
      };
    });
}

function walletTransactionRows(facts: IntelligenceFact[]) {
  return facts
    .filter((fact) => fact.fact_type === "wallet_transaction" && fact.truth_state === "confirmed")
    .map((fact) => {
      const value = recordOf(fact.value);
      const amount = Number(value.amount || 0);
      const direction = text(value.direction).toLowerCase();
      const sign = direction === "debit" ? "-" : direction === "credit" ? "+" : "";
      return {
        date: safeDateLabel(fact.occurred_at, "Time unavailable", "date_time"),
        description: residentSafeLabel(value.description || fact.object?.label, "Wallet transaction"),
        type: cleanLabel(value.type, "transaction"),
        amount: `${sign}₦${Math.abs(amount).toLocaleString()}`,
        status: cleanLabel(value.status, "recorded"),
      };
    });
}

export function buildRecentChangesAnswer(facts: IntelligenceFact[], contract: IntelligenceRequestContract, predicates: PresentationFactPredicates) {
  const meaningfulFacts = recentChangeRows(facts, contract, predicates).filter((fact) => safeDateLabel(fact.occurred_at, "")).slice(0, 12);
  const meaningful = groupRecentChangeRows(meaningfulFacts).slice(0, 12);
  predicates.securityRiskAllowed("suspicious_access", meaningfulFacts, 2);
  if (!meaningful.length) {
    if (contract.scope_mode === "exact_target" && contract.target.label) return `I do not see useful recent activity for ${contract.target.label} in the authorised evidence window.`;
    return contract.temporal_scope.mode === "recent"
      ? "I do not see meaningful recent changes in this authorised scope."
      : "I do not see concrete changes for that period in this authorised scope.";
  }
  const from = contract.temporal_scope.from ? safeDateLabel(contract.temporal_scope.from, "the recent window", "date_time") : "the recent window";
  const label = contract.scope_mode === "exact_target" && contract.target.label ? ` for ${contract.target.label}` : "";
  return `${meaningful.length} meaningful change${meaningful.length === 1 ? "" : "s"}${label} were recorded since ${from}. I filtered routine background records and internal checks.`;
}

export function buildCommandOutcomeAnswer(command: Record<string, unknown> | null) {
  if (!command) return "I do not see an authorised recent command execution for this scope.";
  const channel = text(command.channel_code);
  const target = channel ? channel.replace(/^switch_/i, "Channel ") : "the device";
  const requestedAt = safeDateLabel(command.completed_at || command.requested_at, "", "relative");
  const when = requestedAt ? ` ${requestedAt}` : "";
  switch (commandOutcomeTruth(command)) {
    case "contradicted": return `The ${target} command did not produce the expected state. The available evidence contradicts the requested outcome.`;
    case "failed": return `The ${target} command did not complete successfully. ${text(command.safe_error_message) || "I have not marked the device as changed."}`;
    case "cancelled": return `The ${target} command was cancelled. I have not confirmed a resulting state change.`;
    case "timed_out": return `Verification of the ${target} command timed out. I cannot confirm the resulting state; check before retrying.`;
    case "state_confirmed": return `The requested device state for ${target} was confirmed${when}. ${text(command.physical_effect_status).toLowerCase() === "confirmed" ? "There is also physical-effect evidence." : "The connected appliance itself was not independently verified."}`;
    case "accepted": return `The controller accepted the ${target} command${when}, but I have not confirmed the resulting device state or physical response.`;
    case "dispatching": return `The ${target} command is being processed. Provider acceptance and the resulting state are not confirmed.`;
    default: return `The ${target} command was recorded, but I have not confirmed its outcome.`;
  }
}

function buildActiveDeviceSnapshot(facts: IntelligenceFact[]): string {
  const fresh = facts.filter(fact => fact.truth_state === "confirmed");
  const online = fresh.filter(fact => recordOf(fact.value).availability === "online");
  const offline = fresh.filter(fact => recordOf(fact.value).availability === "offline");
  const switchedOn = fresh.filter(fact => recordOf(fact.value).operating_state === true);
  const switchKnown = fresh.filter(fact => typeof recordOf(fact.value).operating_state === "boolean").length;
  const availabilityUnknown = facts.length - online.length - offline.length;
  const switchUnknown = facts.length - switchKnown;
  const names = (rows: IntelligenceFact[]) => {
    const listed = rows.slice(0, 4).map(fact => fact.object?.label || "Unnamed device").join(", ");
    return rows.length ? `: ${listed}${rows.length > 4 ? ` and ${rows.length - 4} more` : ""}` : "";
  };
  const lines = [
    `Switched on (${switchedOn.length})${names(switchedOn)}.`,
    `Online (${online.length})${names(online)}.`,
  ];
  if (offline.length) lines.push(`Offline (${offline.length})${names(offline)}.`);
  if (availabilityUnknown) lines.push(`I can’t confirm connectivity for ${availabilityUnknown} ${availabilityUnknown === 1 ? "device" : "devices"}.`);
  if (switchUnknown) lines.push(`Switch state isn’t confirmed for ${switchUnknown} ${switchUnknown === 1 ? "device" : "devices"}.`);
  lines.push("Online means connected, not necessarily switched on. A switch reading doesn’t confirm that the appliance itself is running.");
  return lines.join("\n");
}

function wantsConsumerDeviceSnapshot(contract: IntelligenceRequestContract | undefined, message: string) {
  return contract?.surface === "consumer" && (isActiveDeviceQuestion(message) || isContextStatusQuestion(message));
}

export function requestedSwitchState(message: string): boolean | null {
  const m = text(message);
  if (/\b(?:online|offline)\b/i.test(m)) return null;
  const match = m.match(/\b(?:devices?|switches|lights|sockets)\b[^?.!]{0,55}\b(?:are|is)\s+(?:(?:currently|now|still|switched|turned)\s+)*(on|off)\b/i);
  return match ? match[1].toLowerCase() === "on" : null;
}

export function buildDeviceAvailabilityInventoryAnswer(facts: IntelligenceFact[], contract?: IntelligenceRequestContract, message = "") {
  const availabilityFacts = facts.filter((fact) => fact.fact_type === "device_availability");
  if (facts.some(fact => fact.fact_type === "device_inventory_unavailable")) {
    return "I could not retrieve the authorised device inventory right now. I cannot confirm how many devices are registered or their current states.";
  }
  if (!availabilityFacts.length) {
    return contract?.scope_mode === "room_scope"
      ? "No devices were returned for this room in the authorised inventory."
      : "No devices were returned for this home in the authorised inventory.";
  }
  if (wantsConsumerDeviceSnapshot(contract, message)) return buildActiveDeviceSnapshot(availabilityFacts);
  const named = explicitDeviceStatusQuestion(message);
  if (named) {
    const norm = (v: unknown) => String(v || "").trim().toLowerCase().replace(/\s+/g, " ");
    const matched = availabilityFacts.filter(fact => norm(fact.object?.label) === norm(named));
    if (matched.length !== 1) return matched.length ? "More than one authorised device has that name. Specify a unique device." : "I could not identify that device in the authorised inventory.";
    const fact = matched[0], value = recordOf(fact.value), label = fact.object?.label || "The device";
    if (/\b(?:online|offline|working)\s*(?:now)?[?.!]*$/i.test(message)) return label + ": " + (["online","offline"].includes(String(value.availability)) ? String(value.availability) + " according to the current availability evidence." : "current availability is not confirmed.");
    if (typeof value.operating_state !== "boolean" || fact.truth_state !== "confirmed") return "I cannot confirm the current switch state of " + label + " from fresh, unambiguous evidence.";
    return label + " is currently switched " + (value.operating_state ? "on" : "off") + " according to the latest switch observation. Physical appliance operation is not independently verified.";
  }
  const requested = requestedSwitchState(message);
  if (requested !== null) {
    const matches = availabilityFacts.filter(fact => recordOf(fact.value).operating_state === requested);
    const unknown = availabilityFacts.filter(fact => typeof recordOf(fact.value).operating_state !== "boolean").length;
    const state = requested ? "on" : "off";
    const lines = matches.length ? [`Devices with a fresh switch-${state} observation:`, ...matches.slice(0, 12).map(fact => `• ${fact.object?.label || "Device"}`)] : [`I have no fresh switch-${state} observation for devices in this scope.`];
    if (unknown) lines.push(`${unknown} device(s) have no unambiguous current switch state.`);
    lines.push("Switch state does not independently verify appliance operation.");
    return lines.join("\n");
  }
  const asksForInventory = contract?.scope_mode === "room_scope" && /\b(show|list|view)\b[\s\S]{0,24}\b(devices?|hardware|lights?|switches?|sockets?)\b/i.test(text(message));
  if (/\bonline\b/i.test(message) && !/\boffline\b/i.test(message)) {
    const online = availabilityFacts.filter(fact => recordOf(fact.value).availability === "online");
    return online.length
      ? ["Devices confirmed online from current evidence:", ...online.slice(0, 12).map(fact => `• ${fact.object?.label || "Device"}`)].join("\n")
      : "No authorised devices are confirmed online from current evidence.";
  }
  if (asksForInventory) {
    const unavailable = availabilityFacts.filter((fact) => text(recordOf(fact.value).availability) !== "online").length;
    return `${availabilityFacts.length} authorised device${availabilityFacts.length === 1 ? "" : "s"} are listed for this room.${unavailable ? ` ${unavailable} need attention or clearer evidence.` : " None are currently flagged by the available evidence."}`;
  }
  const confirmedOffline = availabilityFacts.filter((fact) => text(recordOf(fact.value).availability) === "offline");
  const staleOrExpired = availabilityFacts.filter((fact) => ["stale", "expired"].includes(text(recordOf(fact.value).availability)));
  const unknown = availabilityFacts.filter((fact) => text(recordOf(fact.value).availability) === "unknown");
  if (!confirmedOffline.length) {
    const caveat = staleOrExpired.length
      ? ` ${staleOrExpired.length} device${staleOrExpired.length === 1 ? "" : "s"} have stale or expired readings, so I listed them separately instead of calling them offline.`
      : unknown.length
        ? ` ${unknown.length} device${unknown.length === 1 ? "" : "s"} have unknown availability.`
        : "";
    return `I do not see devices that are confirmed offline from fresh evidence in this home.${caveat}`;
  }
  const lines = confirmedOffline.slice(0, 12).map((fact) => {
    const when = safeDateLabel(fact.occurred_at, "", "relative");
    return `• ${fact.object?.label || "Device"}${when ? `, confirmed offline ${when}` : ""}`;
  });
  return ["Confirmed offline devices in this home:", ...lines].join("\n");
}

// Wave 6 Slice 4 -- freshness-safe phrasing for a canonical_awareness fact.
// "current" is the only freshness value allowed present-tense certainty;
// "stale"/"unspecified" are phrased as a past observation, never rewritten
// as current fact (Section 13's invariant).
function freshnessQualifiedStatement(statement: string, freshness: string) {
  const clean = statement.replace(/\.$/, "");
  if (freshness === "current") return `${clean}.`;
  if (freshness === "stale") return `Last observation: ${clean.charAt(0).toLowerCase()}${clean.slice(1)} (this reading is stale).`;
  return `Oyi last noted: ${clean.charAt(0).toLowerCase()}${clean.slice(1)} (freshness not confirmed).`;
}

// Section 11 -- multiple observations belonging to one incident are
// described as ONE coherent problem, not N duplicated lines. Grouping
// relies solely on the incident_id/incident_key the canonical adapter
// already attached to each fact's value -- no new correlation logic.
function groupCanonicalAwarenessFacts(facts: IntelligenceFact[]) {
  const groups = new Map<string, IntelligenceFact[]>();
  const order: string[] = [];
  for (const fact of facts) {
    const value = recordOf(fact.value);
    const key = JSON.stringify([fact.scope?.estate_id || null, fact.scope?.home_id || null, text(value.incident_id) || text(value.incident_key) || fact.fact_id]);
    if (!groups.has(key)) {
      groups.set(key, []);
      order.push(key);
    }
    groups.get(key)!.push(fact);
  }
  return order.map((key) => groups.get(key)!);
}

function urgencyRank(urgency: unknown) {
  const rank: Record<string, number> = { urgent: 3, act: 2, review: 1, monitor: 0 };
  return rank[text(urgency)] ?? 0;
}

export function buildHomeOperationalSummaryAnswer(facts: IntelligenceFact[], contract?: IntelligenceRequestContract, canonicalAwarenessStatus?: "complete" | "partial" | "unavailable") {
  const awarenessFacts = facts.filter((fact) => fact.fact_type === "canonical_awareness");
  const availabilityFacts = facts.filter((fact) => fact.fact_type === "device_availability");
  const recentFacts = facts.filter((fact) => fact.fact_type !== "device_availability" && fact.fact_type !== "canonical_awareness");

  if (awarenessFacts.length) {
    const groups = groupCanonicalAwarenessFacts(awarenessFacts).sort((a, b) => {
      const rankA = Math.max(...a.map((fact) => urgencyRank(recordOf(fact.value).urgency)));
      const rankB = Math.max(...b.map((fact) => urgencyRank(recordOf(fact.value).urgency)));
      return rankB - rankA;
    });
    const scopeLabel = contract?.scope_mode === "room_scope" ? "room" : "home";
    const lines: string[] = [
      `Oyi is currently tracking ${groups.length} active ${groups.length === 1 ? "item" : "items"} for this ${scopeLabel}.`,
    ];
    for (const group of groups.slice(0, 8)) {
      const primary = group[0];
      const primaryValue = recordOf(primary.value);
      const title = text(primaryValue.title);
      const statement = text(primary.statement);
      const qualified = title && !statement.toLowerCase().includes(title.toLowerCase()) ? title + ": " + statement : statement;
      lines.push(`• ${freshnessQualifiedStatement(qualified, primary.freshness)}`);
      if (group.length > 1) lines.push(`  (${group.length} related observations reviewed together as one item.)`);
      // Section 15: an awareness item's own suggested next step is
      // surfaced as a suggestion, never phrased as a decision or an
      // action already taken.
      const suggestion = text(primaryValue.recommended_action);
      if (suggestion) lines.push(`  Suggested next step: ${suggestion}`);
    }
    if (canonicalAwarenessStatus === "partial") {
      lines.push("Some observations for this scope could not be matched to a scoped record yet, so this list may be incomplete.");
    }
    lines.push(`Oyi did not reuse a selected drawer target or perform any action for this ${scopeLabel}-scope answer.`);
    return lines.join("\n");
  }

  if (canonicalAwarenessStatus === "unavailable") {
    // Section 9 -- UNAVAILABLE is a technical failure, not silence to
    // paper over. Device/recent-change evidence below still answers the
    // turn; this line is the one explicit, observable signal that the
    // awareness layer itself could not be reached this turn.
    return buildDeviceOnlyOperationalSummary(availabilityFacts, recentFacts, contract, "Oyi's operational awareness feed is temporarily unavailable, so this summary is based on device evidence only.");
  }
  if (canonicalAwarenessStatus === "complete" || canonicalAwarenessStatus === "partial") {
    // Section 9 -- EMPTY is a real, positive answer from canonical truth
    // ("nothing active exists"), not a reason to reach for a fallback.
    // Stated explicitly rather than silently omitted, so a caller cannot
    // mistake "canonical said nothing" for "canonical was never asked."
    const note = canonicalAwarenessStatus === "partial"
      ? "Oyi has no active awareness items for this scope right now, though a small number of recent observations could not be scope-matched yet."
      : "Oyi has no active awareness items for this scope right now.";
    return buildDeviceOnlyOperationalSummary(availabilityFacts, recentFacts, contract, note);
  }
  return buildDeviceOnlyOperationalSummary(availabilityFacts, recentFacts, contract, null);
}

function buildDeviceOnlyOperationalSummary(availabilityFacts: IntelligenceFact[], recentFacts: IntelligenceFact[], contract: IntelligenceRequestContract | undefined, leadingNote: string | null) {
  const confirmedOffline = availabilityFacts.filter((fact) => text(recordOf(fact.value).availability) === "offline").length;
  const notRecent = availabilityFacts.filter((fact) => ["stale", "expired", "unknown"].includes(text(recordOf(fact.value).availability))).length;
  const confirmedOnline = availabilityFacts.filter((fact) => text(recordOf(fact.value).availability) === "online").length;
  const attention = recentFacts.filter((fact) => /failed|warning|critical|timeout|unavailable|denied|offline/i.test(`${fact.statement} ${JSON.stringify(fact.value)}`));
  const groupedAttention = new Map<string, { label: string; count: number }>();
  for (const fact of attention) {
    const value = recordOf(fact.value);
    const subject = text(value.automation_name || fact.object?.label || value.device_name || value.title);
    const statement = fact.statement.replace(/\.$/, "");
    const label = subject && !statement.toLowerCase().includes(subject.toLowerCase()) ? `${subject}: ${statement}` : statement;
    const key = JSON.stringify([fact.domain, fact.scope?.home_id || null, value.automation_id || fact.object?.canonical_id || null, label]);
    const existing = groupedAttention.get(key);
    if (existing) existing.count++;
    else groupedAttention.set(key, { label, count: 1 });
  }
  const scopeLabel = contract?.scope_mode === "room_scope" ? "room" : "home";
  const lines = [
    confirmedOffline || notRecent || attention.length
      ? `There are ${confirmedOffline + notRecent + groupedAttention.size} attention groups in this ${scopeLabel} that need attention or clearer evidence.`
      : availabilityFacts.length ? `No urgent issue is visible in the available ${scopeLabel} evidence.` : `I do not have enough current evidence to assess this ${scopeLabel}.`,
    availabilityFacts.length
      ? `Devices: ${confirmedOnline} confirmed online, ${confirmedOffline} confirmed offline, ${notRecent} not recently confirmed.`
      : "Devices: inventory evidence is unavailable right now.",
    attention.length
      ? `Needs attention: ${groupedAttention.size} item${groupedAttention.size === 1 ? "" : "s"} in the authorised evidence window (${attention.length} observations).`
      : "Needs attention: no urgent item is visible in the authorised evidence window.",
  ];
  if (attention.length) {
    lines.push(...Array.from(groupedAttention.values()).slice(0, 5).map(item => `• ${item.label}${item.count > 1 ? ` (${item.count} observations)` : ""}.`));
    if (groupedAttention.size > 5) lines.push(`${groupedAttention.size - 5} additional groups are not shown here.`);
    lines.push("Review the affected records to establish the cause before taking action.");
  }
  lines.push(`Oyi did not reuse a selected drawer target or perform any action for this ${scopeLabel}-scope answer.`);
  return (leadingNote ? [leadingNote, ...lines] : lines).join("\n");
}

export function buildWalletHistoryAnswer(facts: IntelligenceFact[]) {
  const rows = walletTransactionRows(facts);
  if (facts.some(fact => fact.fact_type === "wallet_transaction" && fact.truth_state === "unavailable")) return "I couldn’t retrieve the complete wallet history right now.";
  if (!rows.length) return "I do not see any wallet transactions in the selected period.";
  return `${rows.length} wallet transaction${rows.length === 1 ? "" : "s"} on record for this period.`;
}

export function buildWalletBalanceAnswer(facts: IntelligenceFact[]) {
  if (facts.some((fact) => fact.truth_state === "unavailable")) {
    return "Wallet balance evidence is unavailable right now. I did not treat that as a zero balance.";
  }
  if (!facts.length) return "I do not see a wallet on record for this home.";
  const wallet = facts[0];
  const value = recordOf(wallet.value);
  const balance = typeof value.balance === "number" || (typeof value.balance === "string" && value.balance.trim()) ? Number(value.balance) : NaN;
  if (wallet.truth_state !== "confirmed" || !Number.isFinite(balance)) return "I couldn’t confirm your wallet balance right now.";
  const currency = text(value.currency) || "NGN";
  const frozen = Boolean(value.is_frozen);
  return `Wallet balance: ${currency} ${balance.toLocaleString()}${frozen ? ". This wallet is currently frozen." : "."}`;
}

function maintenanceRequestRows(facts: IntelligenceFact[]) {
  return facts
    .filter((fact) => fact.fact_type === "maintenance_request" && fact.truth_state === "confirmed")
    .map((fact) => {
      const value = recordOf(fact.value);
      return {
        title: residentSafeLabel(value.title || fact.object?.label, "Maintenance request"),
        status: cleanLabel(value.status, "unknown"),
        priority: cleanLabel(value.priority, "medium"),
        assignee: cleanLabel(value.assigned_to, "Unassigned"),
        date: safeDateLabel(fact.occurred_at, "Time unavailable", "date_time"),
      };
    });
}

// A detail question must use canonical request evidence, not a generic count
// or the previous conversation's appointment. Ambiguity is explicit.
export function selectMaintenanceDetailFact(facts: IntelligenceFact[], message: string, targetId?: string | null) {
  const available = facts.filter(fact => fact.fact_type === "maintenance_request" && fact.truth_state === "confirmed");
  return resolveMaintenanceCandidate(available,message,fact=>({id:fact.object?.canonical_id,title:recordOf(fact.value).title || fact.object?.label,description:recordOf(fact.value).description}),targetId,false);
}
export function buildMaintenanceDetailAnswer(facts: IntelligenceFact[], message: string, targetId?: string | null) {
  const available = facts.filter(fact => fact.fact_type === "maintenance_request" && fact.truth_state === "confirmed");
  const chosen = selectMaintenanceDetailFact(facts,message,targetId);
  if (!chosen) return !available.length ? "I could not find a maintenance request for this scope." : "Which maintenance request do you mean? " + available.slice(0,6).map(fact => residentSafeLabel(recordOf(fact.value).title || fact.object?.label, "Maintenance request")).join("; ") + ".";
  const value = recordOf(chosen.value);
  const professional = recordOf(value.assigned_professional);
  const title = residentSafeLabel(value.title || chosen.object?.label, "Maintenance request");
  const status = cleanLabel(value.status, "unknown").replace(/_/g," ");
  const name = typeof professional.display_name === "string" ? professional.display_name.trim() : "";
  const role = typeof professional.role === "string" ? professional.role.replace(/_/g," ") : "";
  const identity = name ? (professional.role === "maintenance_operator" ? "Assigned maintenance operator: " + residentSafeLabel(name,"Unnamed operator") + (professional.specialization ? " (" + residentSafeLabel(professional.specialization,"Maintenance") + ")" : "") + ". Attendance has not been independently confirmed." : "Responsible Facility contact: " + residentSafeLabel(name,"Unnamed contact") + (role ? " (" + role + ")" : "") + ". The attending technician has not been confirmed.") : value.assigned_to ? "A Facility contact is assigned, but their identity could not be verified." : "No Facility contact is assigned.";
  const state = String(value.appointment_status || "");
  const start = new Date(String(value.scheduled_at || ""));
  const end = new Date(String(value.scheduled_end_at || ""));
  const valid = Number.isFinite(start.getTime()) && Number.isFinite(end.getTime()) && end > start;
  const formatter = new Intl.DateTimeFormat("en-GB", {timeZone:"Africa/Lagos",day:"numeric",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
  const window = valid ? formatter.format(start) + " – " + formatter.format(end) + " (Africa/Lagos)" : "";
  let appointment = "No verified visit window is recorded.";
  if (/^(completed|resolved|verified|closed|cancelled|canceled)$/i.test(status)) appointment = "There is no active visit for this completed or closed work cycle.";
  else if (state === "rescheduling_requested") appointment = "Rescheduling has been requested; the previous window is no longer a confirmed upcoming visit.";
  else if (state === "cancelled") appointment = "The appointment was cancelled.";
  else if (valid && state === "confirmed") appointment = "Confirmed visit: " + window + ".";
  else if (valid && state === "proposed") appointment = "Proposed visit: " + window + ". Awaiting resident confirmation.";
  if (/\b(?:what happens next|next step|do next)\b/i.test(message)) {
    let next = "Facility should review the request and confirm the next action.";
    if (/^(cancelled|canceled|rejected|closed|verified)$/i.test(status)) next = "This work cycle is closed. No active visit is expected.";
    else if (/^(completed|resolved)$/i.test(status)) next = "Review the completed work and report whether the issue is resolved.";
    else if (state === "proposed" && valid) next = "Review and confirm the proposed visit window or request another time.";
    else if (state === "confirmed" && valid) next = "Prepare for the confirmed visit; attendance has not been verified.";
    else if (state === "rescheduling_requested") next = "Facility needs to propose a replacement visit window.";
    else if (status === "assigned" || value.assigned_to) next = "Facility needs to " + (professional.role === "maintenance_operator" ? "arrange a visit with the assigned operator" : "confirm the attending technician and arrange a visit") + ".";
    else if (status === "open" || status === "pending") next = "Facility needs to review the request, assign an appropriate contact and arrange a visit if required.";
    return title + ": " + status + ". " + appointment + " Next step: " + next;
  }
  // Concise wording is only for a single appointment question. Compound
  // questions must retain all requested fields, including identity and status.
  const asksOtherFields = /\b(?:who|status|priority|category|assigned|assignee|responsible|handling)\b/i.test(message);
  if (/^(?:when\b|what about (?:the|my) appointment\b)/i.test(message.trim()) && !asksOtherFields) {
    return "For " + title + ": " + appointment + (state === "confirmed" && valid ? " Attendance has not been independently confirmed." : "");
  }
  return title + ": " + status + ". " + identity + " " + appointment;
}

export function buildOpenMaintenanceRequestsAnswer(facts: IntelligenceFact[]) {
  const seen = new Set<string>();
  const open = facts.filter((fact) => {
    if (fact.fact_type !== "maintenance_request" || fact.truth_state !== "confirmed") return false;
    const status = cleanLabel(recordOf(fact.value).status, "unknown").trim();
    if (/^(closed|resolved|completed|verified|cancelled|canceled|rejected|unknown)$/i.test(status)) return false;
    const id = fact.object?.canonical_id || fact.source_id;
    if (id && seen.has(id)) return false;
    if (id) seen.add(id);
    return true;
  });
  const labels = maintenanceRequestRows(open.slice(0, 6)).map((row) => `${row.title} (${row.status.replace(/_/g, " ")})`);
  const answer = open.length ? `${open.length === 1 ? "The unresolved maintenance request is" : `${open.length} maintenance requests are unresolved:`} ${labels.join("; ")}${open.length > labels.length ? "; see Maintenance for the rest" : ""}.` : "I found no unresolved maintenance requests in the available records.";
  return { answer, facts: open.slice(0, 6) };
}

export function buildMaintenanceRequestsAnswer(facts: IntelligenceFact[]) {
  if (facts.some(fact => fact.fact_type === "maintenance_request" && fact.truth_state === "unavailable")) return "I could not retrieve the complete maintenance records right now.";
  const seen = new Set<string>();
  const rows = maintenanceRequestRows(facts.filter(fact => { const id = fact.object?.canonical_id || fact.source_id; if (!id) return true; if (seen.has(id)) return false; seen.add(id); return true; }));
  if (!rows.length) return "I do not see any maintenance requests for this scope.";
  const unresolved = rows.filter((row) => !/^(closed|resolved|completed|verified|cancelled|canceled|rejected|unknown)$/i.test(row.status.trim())).length;
  return `${rows.length} maintenance request${rows.length === 1 ? "" : "s"} are on record${unresolved ? `, ${unresolved} still unresolved` : ""}.`;
}

function visitorAccessRows(facts: IntelligenceFact[]) {
  return facts
    .filter((fact) => fact.fact_type === "visitor_access")
    .map((fact) => {
      const value = recordOf(fact.value);
      return {
        visitor: residentSafeLabel(value.visitor_name || fact.object?.label, "Visitor"),
        status: cleanLabel(value.status, "unknown"),
        purpose: cleanLabel(value.purpose, "Not specified"),
        date: safeDateLabel(fact.occurred_at, "Time unavailable", "date_time"),
      };
    });
}

export function buildVisitorAccessAnswer(facts: IntelligenceFact[]) {
  const rows = visitorAccessRows(facts);
  if (!rows.length) return "I do not see any visitor access records for this scope.";
  const pending = rows.filter((row) => row.status === "pending" || row.status === "active").length;
  return `${rows.length} visitor access record${rows.length === 1 ? "" : "s"} are on file${pending ? `, ${pending} pending` : ""}. Gate codes are available only on eligible owner-accessible passes, not in this list.`;
}

export function tableBlockForContract(contract: IntelligenceRequestContract, facts: IntelligenceFact[], predicates: PresentationFactPredicates, message = ""): ConversationTableBlock | null {
  const snapshot = {
    snapshot_mode: contract.evidence_requirements.current_state || contract.intent === "device_availability_inventory" || contract.intent === "home_operational_summary" ? "current_state_snapshot" : "historical",
    snapshot_generated_at: new Date().toISOString(),
    evidence_cutoff_at: contract.temporal_scope.to || new Date().toISOString(),
    timezone: "UTC",
    scope: contract.scope_mode,
    target: contract.target.label || contract.target.canonical_id || null,
  };
  if (contract.intent === "device_availability_inventory") {
    if (requestedSwitchState(message) !== null || wantsConsumerDeviceSnapshot(contract, message)) return null;
    const rows = deviceAvailabilityRows(facts)
      .filter((row) => /\bonline\b/i.test(message) && !/\boffline\b/i.test(message) ? row.status === "online" : contract.scope_mode === "room_scope" || row.status !== "online")
      .slice(0, 20);
    if (!rows.length) return null;
    return {
      type: "table",
      title: contract.scope_mode === "room_scope" && contract.target.label ? `${contract.target.label} devices` : "Device availability",
      compact: true,
      snapshot,
      columns: [
        { key: "name", label: "Device" },
        { key: "room", label: "Room" },
        { key: "status", label: "Status" },
        { key: "last_observed_at", label: "Last seen" },
        { key: "explanation", label: "Evidence" },
      ],
      rows,
    };
  }
  if (contract.intent === "recent_changes" || contract.intent === "activity_history") {
    const rows = groupRecentChangeRows(recentChangeRows(facts, contract, predicates)).slice(0, 12);
    if (!rows.length) return null;
    return {
      type: "table",
      title: contract.scope_mode === "exact_target"
        ? "Selected target activity"
        : contract.scope_mode === "room_scope" && contract.target.label
          ? `Recent ${contract.target.label} changes`
          : "Recent home changes",
      compact: true,
      snapshot,
      columns: [
        { key: "device_name", label: "Device" },
        { key: "room_name", label: "Room" },
        { key: "channel_label", label: "Channel" },
        { key: "action", label: "Action" },
        { key: "result", label: "Result" },
        { key: "occurred_at", label: "Time" },
      ],
      rows,
    };
  }
  if (contract.intent === "home_operational_summary") {
    const rows = deviceAvailabilityRows(facts).filter((row) => row.status !== "online").slice(0, 8);
    if (!rows.length) return null;
    return {
      type: "table",
      title: contract.scope_mode === "room_scope" && contract.target.label ? `${contract.target.label} attention items` : "Home attention items",
      compact: true,
      snapshot,
      columns: [
        { key: "name", label: "Item" },
        { key: "room", label: "Room" },
        { key: "status", label: "Status" },
        { key: "explanation", label: "Why it matters" },
      ],
      rows,
    };
  }
  if (contract.intent === "wallet_operation" && contract.answer_builder === "wallet_history") {
    const rows = walletTransactionRows(facts).slice(0, 20);
    if (!rows.length) return null;
    return {
      type: "table",
      title: "Wallet history",
      compact: true,
      snapshot,
      columns: [
        { key: "date", label: "Date" },
        { key: "description", label: "Description" },
        { key: "type", label: "Type" },
        { key: "amount", label: "Amount" },
        { key: "status", label: "Status" },
      ],
      rows,
    };
  }
  if (contract.intent === "wallet_operation" && contract.answer_builder === "utility_spending") {
    const rows = utilitySpendingRows(facts);
    if (!rows.length) return null;
    return {
      type: "table",
      title: "Utility spending",
      compact: true,
      snapshot,
      columns: [
        { key: "category", label: "Utility" },
        { key: "amount", label: "Amount" },
        { key: "status", label: "Evidence" },
      ],
      rows,
    };
  }
  return null;
}
