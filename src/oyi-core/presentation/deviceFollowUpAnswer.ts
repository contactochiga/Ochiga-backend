// Pure presentation of authorised hydrated switch evidence. Never infer physical effects.
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
export function buildDeviceFollowUpAnswer(input: {label: string; objectType: string; truth: string; freshness: string | null; facts: unknown; virtual: boolean}): string {
  const facts = record(input.facts);
  const state = record(facts.state);
  const normalized = record(state.normalized_state);
  const switches = record(record(facts.channels).switch_states);
  const selected = record(facts.selected_channel);
  const channelKeys = Array.isArray(record(facts.channels).channel_keys) ? record(facts.channels).channel_keys as unknown[] : [];
  const values = [normalized.switch, normalized.switch_1, switches.switch, switches.switch_1].filter(v => typeof v === "boolean");
  const ambiguous = channelKeys.filter(k => /^switch(?:_\d+)?$/i.test(String(k))).length > 1 || [...Object.keys(normalized), ...Object.keys(switches)].some(k => /^switch_([2-9]|[1-9]\d+)$/.test(k));
  const observed = input.objectType === "device_channel" ? selected.state : !ambiguous && values.length && values.every(v => v === values[0]) ? values[0] : null;
  if (input.virtual || input.truth !== "confirmed" || input.freshness !== "fresh" || typeof observed !== "boolean")
    return "I know you mean " + input.label + ", but I cannot confirm its current switch state from fresh evidence.";
  return input.label + " is currently switched " + (observed ? "on" : "off") + " according to the latest switch observation. Physical appliance operation is not independently verified.";
}
