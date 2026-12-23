const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
/** Old canonical assistant turns did not save display_mode. Restore only read-only
 * presentation explicitly authorized by their persisted policy; never infer actions. */
export function restoreCanonicalDisplayMode(role: unknown, metadata: unknown, cards: unknown): Record<string, unknown> {
  const meta = record(metadata);
  if (role !== "assistant" || meta.canonical_response_authoritative !== true || typeof meta.display_mode === "string" || !Array.isArray(cards)) return meta;
  const policy = record(meta.presentation_policy);
  const allowed = Array.isArray(policy.allowed_supporting_blocks) ? policy.allowed_supporting_blocks : [];
  if (policy.primary === "detail" && ["maintenance_request","visitor_pass"].some(type=>allowed.includes(type)&&cards.some(card=>record(card).type===type&&record(card).version===1))) return {...meta, display_mode:"detail"};
  if (policy.primary === "table" && allowed.includes("table") && cards.some(card => ["table", "record_list"].includes(String(record(card).type)))) return {...meta, display_mode:"report"};
  return meta;
}
