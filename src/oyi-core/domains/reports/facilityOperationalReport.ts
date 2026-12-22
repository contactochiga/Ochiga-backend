import { supabaseAdmin } from "../../../supabase/supabaseClient";
import { permissionAliases } from "../../capabilities/readPermissionPolicy";
import { hasPermission } from "../../../core/foundation/permissions";
import { actorHasFacilityReadScope } from "../../../intelligence-core/permissionEngine";
import type { CapabilityContext } from "../../contracts/capability";
import type { IntelligenceFact } from "../../contracts/canonicalConversation";
import { parseFacilityReportRequest, type FacilityReportPeriod } from "../../interpretation/facilityOperationalReportIntent";

const DAY = 86_400_000;
const DEFAULT_TIMEZONE = "Africa/Lagos"; // Existing Oyi scheduler default; identified as such in the answer.
const sources = [
  { kind: "maintenance", table: "maintenance_requests", timestamp: "created_at", label: "Maintenance requests created" },
  { kind: "security", table: "facility_incidents", timestamp: "opened_at", label: "Security incidents opened" },
] as const;
type Source = typeof sources[number];

function localDateKey(instant: number, format: Intl.DateTimeFormat) {
  const parts = format.formatToParts(instant);
  const n = (key: string) => Number(parts.find(part => part.type === key)?.value);
  return Date.UTC(n("year"), n("month") - 1, n("day"));
}

export function facilityReportWindow(period: FacilityReportPeriod, now: Date, zone: string) {
  const format = new Intl.DateTimeFormat("en-GB", { timeZone: zone, year: "numeric", month: "numeric", day: "numeric" });
  const localToday = localDateKey(now.getTime(), format);
  const day = new Date(localToday).getUTCDay();
  const rewind = period === "this week" ? (day + 6) % 7 : period === "last 7 days" ? 6 : 0;
  const targetDay = localToday - rewind * DAY;
  // Find the first instant of that calendar date in the verified timezone.
  // A day with a timezone offset change need not last exactly 24 hours.
  let left = targetDay - 36 * 3_600_000;
  let right = targetDay + 36 * 3_600_000;
  while (right - left > 1) {
    const midpoint = Math.floor((left + right) / 2);
    if (localDateKey(midpoint, format) >= targetDay) right = midpoint;
    else left = midpoint;
  }
  return { from: new Date(right).toISOString(), to: now.toISOString() };
}

function estateFor({ actor, input, oisContext }: CapabilityContext): string | null {
  if (!actor || input.surface !== "facility" || oisContext?.surface !== "facility" || oisContext.actor_id !== actor.id ||
      !oisContext.estate_id || actor.estate_id !== oisContext.estate_id || (input.estate_id && input.estate_id !== oisContext.estate_id) ||
      actor.home_id || oisContext.home_id || input.home_id ||
      !actorHasFacilityReadScope(actor.role) || !actorHasFacilityReadScope(oisContext.role) ||
      !hasPermission(actor, "support.read")) return null;
  return oisContext.estate_id;
}
type ReportWindow = ReturnType<typeof facilityReportWindow> & { zone: string; timezoneFallback: boolean; period: FacilityReportPeriod };

type StatusCount = { status: string; count: number };
function sourceFact(source: Source, estateId: string | null, window: ReportWindow | null, count: number | null, statusCounts?: StatusCount[] | null): IntelligenceFact {
  return {
    fact_id: `facility-report:${source.kind}`, domain: "reports", fact_type: "facility_period_count",
    scope: { estate_id: estateId, home_id: null, room_id: null },
    object: { object_type: "report", canonical_id: source.kind, label: source.label },
    statement: `${source.label}: ${count ?? "unavailable"}.`,
    value: { source: source.kind, count, window, ...(statusCounts !== undefined ? {statusCounts} : {}) },
    previous_value: null, occurred_at: null, observed_at: new Date().toISOString(),
    source_type: "database", source_id: null, truth_state: count === null ? "unavailable" : "confirmed",
    confidence: count === null ? 0 : 0.95, freshness: "fresh",
    privacy_class: "building_operational", permissions: ["support.read"], evidence: [{ type: source.table }],
  };
}

export async function loadFacilityOperationalReport(context: CapabilityContext, now = new Date()): Promise<IntelligenceFact[]> {
  const request = parseFacilityReportRequest(context.resolvedTurn.semantic_frame.normalizedText);
  const selectedSources = request?.domain === "maintenance" ? sources.filter(source => source.kind === "maintenance") : sources;
  const estateId = estateFor(context);
  if (!request || !estateId || (request.domain === "maintenance" && !permissionAliases("maintenance.read").some(permission => hasPermission(context.actor, permission)))) return selectedSources.map(source => sourceFact(source, estateId, null, null));
  const { period } = request;
  let zone = DEFAULT_TIMEZONE;
  let timezoneFallback = true;
  try {
    const { data, error } = await supabaseAdmin.from("estates").select("timezone").eq("id", estateId).maybeSingle();
    if (error) throw error;
    const configured = typeof data?.timezone === "string" ? data.timezone.trim() : "";
    if (configured) {
      new Intl.DateTimeFormat("en-GB", { timeZone: configured }).format(now);
      zone = configured;
      timezoneFallback = false;
    }
  } catch {
    // An unavailable/invalid zone cannot silently be treated as configured.
  }
  const window = { ...facilityReportWindow(period, now, zone), zone, timezoneFallback, period };
  return Promise.all(selectedSources.map(async source => {
    try {
      if (request.includeStatus && source.kind === "maintenance") {
        // Status only, same verified scope and period. Never treat a truncated result as a complete breakdown.
        const { error, count, data } = await supabaseAdmin.from(source.table).select("status", { count: "exact" }).eq("estate_id", estateId)
          .gte(source.timestamp, window.from).lt(source.timestamp, window.to).range(0, 999);
        if (error || typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) return sourceFact(source, estateId, window, null, null);
        if (!Array.isArray(data) || data.length !== count) return sourceFact(source, estateId, window, count, null);
        const grouped = new Map<string, number>();
        const known = new Set(["new","open","assigned","accepted","scheduled","in_progress","waiting_for_resident","waiting_for_parts","blocked","overdue","completed","resolved","verified","closed","cancelled","canceled","rejected"]);
        for (const row of data) { const value = String(row.status || "").toLowerCase(); const status = known.has(value) ? value.replace(/_/g," ") : "unknown"; grouped.set(status, (grouped.get(status)||0)+1); }
        return sourceFact(source, estateId, window, count, Array.from(grouped, ([status,count])=>({status,count})).sort((a,b)=>a.status.localeCompare(b.status)));
      }
      const { error, count } = await supabaseAdmin.from(source.table)
        .select("id", { count: "exact", head: true }).eq("estate_id", estateId)
        .gte(source.timestamp, window.from).lt(source.timestamp, window.to);
      if (error || typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) return sourceFact(source, estateId, window, null);
      return sourceFact(source, estateId, window, count);
    } catch {
      return sourceFact(source, estateId, window, null, request.includeStatus && source.kind === "maintenance" ? null : undefined);
    }
  }));
}

export function buildFacilityOperationalReportAnswer(facts: IntelligenceFact[]) {
  const observations = facts.map(fact => fact.value as { source: Source["kind"]; count: number | null; window: ReportWindow | null; statusCounts?: StatusCount[] | null });
  const window = observations.find(row => row.window)?.window;
  const format = window && new Intl.DateTimeFormat("en-GB", { timeZone: window.zone, dateStyle: "medium", timeStyle: "short" });
  const from = window && format ? format.format(Date.parse(window.from)) : null;
  const to = window && format ? format.format(Date.parse(window.to)) : null;
  const timing = window ? `Facility report for ${window.period}: ${from} to ${to} (${window.zone}${window.timezoneFallback ? ", default timezone; no verified estate timezone available" : ""}). ` : "";
  const maintenanceOnly = observations.length === 1 && observations[0]?.source === "maintenance";
  const expectedSources = maintenanceOnly ? sources.filter(source => source.kind === "maintenance") : sources;
  const parts = expectedSources.map(source => {
    const count = observations.find(row => row.source === source.kind)?.count;
    return count == null ? `${source.label}: source unavailable.` : `${source.label}: ${count}.`;
  });
  const breakdown = observations.find(row => row.source === "maintenance")?.statusCounts;
  const statusNote = breakdown === null ? " The status breakdown is unavailable." : Array.isArray(breakdown) ? (breakdown.length ? " Current status of requests created in this period: " + breakdown.map(row => `${row.status}: ${row.count}`).join("; ") + "." : " No requests were created in this period.") : "";
  const rows = expectedSources.map(source => ({ metric: source.label, count: observations.find(row => row.source === source.kind)?.count ?? "Unavailable" }));
  const metrics = {type:"table" as const,title:"Operational report",columns:[{key:"metric",label:"Metric"},{key:"count",label:"Count"}],rows,total_count:rows.length};
  const statusTable = Array.isArray(breakdown) && breakdown.length ? {type:"table" as const,title:"Current status of requests created in this period",columns:[{key:"status",label:"Status"},{key:"count",label:"Count"}],rows:breakdown,total_count:breakdown.length} : null;
  return {
    status: expectedSources.every(source => observations.some(row => row.source === source.kind && row.count !== null)) && breakdown !== null ? "answered" as const : "unavailable" as const,
    answer: timing + parts.join(" ") + statusNote + (maintenanceOnly ? "" : " Utility activity is not included. This is not a full estate report."),
    blocks: window ? [metrics,...(statusTable?[statusTable]:[])] : [],
  };
}
