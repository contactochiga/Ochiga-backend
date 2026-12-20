export type FacilityReportPeriod = "today" | "this week" | "last 7 days";

// Intentionally only the known multi-domain report and general operational
// summary. Do not reduce another explicit domain or export to these counts.
export function facilityOperationalReportIntent(value: string): FacilityReportPeriod | null {
  const text = value.trim().replace(/\s+/g, " ");
  const match = text.match(/^(?:oyi[,:]?\s+)?(?:please\s+)?(?:(?:can|could|would) you\s+)?(?:show(?: me)?|give me|summari[sz]e) (?:an? |the )?(?:(?:read[- ]only |operational |facility |estate ))*(?:summary|report)(?: (?:of|on) maintenance(?:,)? (?:and )?security(?:(?:,)? and utilities)?)?(?: (?:for|in|across) (?:this|the|our|my) (?:estate|facility))? (today|this week|last (?:7|seven) days)[.?!]*$/i);
  if (!match) return null;
  const period = match[1].toLowerCase();
  return period.startsWith("last ") ? "last 7 days" : period as FacilityReportPeriod;
}
