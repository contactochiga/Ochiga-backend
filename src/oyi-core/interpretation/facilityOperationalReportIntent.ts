export type FacilityReportPeriod = "today" | "this week" | "last 7 days";
type FacilityReportDomain = "operations" | "maintenance";
type FacilityReportRequest = { period: FacilityReportPeriod; domain: FacilityReportDomain; includeStatus?: boolean };

const command = /^(?:oyi[,:]?\s+)?(?:please\s+)?(?:(?:can|could|would) you\s+)?(?:show(?: me)?|give me|summari[sz]e) (?:an? |the )?/i;
const estatePrefix = / (?:for|in|across) (?:this|the|our|my) (?:estate|facility)(?= (?:for )?(?:today|this week|last (?:7|seven) days)$)/i;
const estateSuffix = / (?:for|in|across) (?:this|the|our|my) (?:estate|facility)$/i;

export function parseFacilityReportRequest(value: string): FacilityReportRequest | null {
  const text = value.trim().replace(/\s+/g, " ").replace(/[.?!]+$/, "");
  if (!command.test(text)) return null;
  // Strip at most one active-estate phrase, never another named estate.
  const rawRequest = text.replace(command, "");
  const statusSuffix = /,? with (?:the )?status(?:es)? of (?:the )?requests$/i;
  const includeStatus = statusSuffix.test(rawRequest);
  const requested = rawRequest.replace(statusSuffix, "");
  const withoutEstate = estateSuffix.test(requested) ? requested.replace(estateSuffix, "") : requested.replace(estatePrefix, "");
  const maintenance = withoutEstate.match(/^(?:read[- ]only )?(?:(weekly) maintenance (?:summary|report)|(?:maintenance (?:summary|report)|(?:summary|report) (?:of|on) maintenance) (?:for )?(today|this week|last (?:7|seven) days))$/i);
  const operations = withoutEstate.match(/^(?:(?:read[- ]only |operational |facility |estate ))*(?:summary|report)(?: (?:of|on) maintenance(?:,)? (?:and )?security(?:(?:,)? and utilities)?)? (?:for )?(today|this week|last (?:7|seven) days)$/i);
  const raw = (maintenance?.[2] ?? (maintenance?.[1] ? "this week" : operations?.[1]))?.toLowerCase();
  if (!raw || (includeStatus && !maintenance)) return null;
  return { period: raw.startsWith("last ") ? "last 7 days" : raw as FacilityReportPeriod, domain: maintenance ? "maintenance" : "operations", ...(includeStatus ? {includeStatus:true} : {}) };
}

export function facilityOperationalReportIntent(value: string): FacilityReportPeriod | null {
  return parseFacilityReportRequest(value)?.period ?? null;
}
