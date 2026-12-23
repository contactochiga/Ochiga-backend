// Visitor outcome evidence is the existing canonical visitor_access row and
// its scope-matched, uniquely keyed event history. Production has no
// visitor_analytics relation. A terminal status can prove a staff-recorded
// entry, not a physical gate actuation; only event timestamps supply times.
import { logger } from "../observability/logger";
import { operationalMetrics } from "../observability/metrics";
import { supabaseAdmin } from "../supabase/supabaseClient";
import { persistOutcomeEvaluations } from "../oyi-core/domains/intelligence/outcomeFeedbackPersistence";

export type VisitorOutcomeResult = "achieved" | "not_achieved" | "unverified";

export type VisitorOutcomeLineage = {
  visitorAccessId: string;
  decisionId?: string | null;
  goalId?: string | null;
  canonicalSignalKey?: string | null;
};

export type VisitorOutcomeEvaluationInput = { lineage: VisitorOutcomeLineage };

export type VisitorOutcomeEvaluation = {
  result: VisitorOutcomeResult;
  observedStatus: string | null;
  arrivedAt: string | null;
  exitedAt: string | null;
  evidenceSource: "visitor_event_history" | "visitor_access_status" | "not_found";
  lineage: VisitorOutcomeLineage;
  causalNote: string;
  notes: string;
  persisted: boolean;
  feedbackId: string | null;
};

// Reuses Slice 5's real partial unique index exactly as
// cameraOutcomeEvaluator.ts does -- see that file's own comment for the
// full rationale. Zero new migration.
export const OBJECT_TYPE = "visitor_outcome";
export const FEEDBACK_TYPE = "outcome_evaluation";

const CAUSAL_NOTE =
  "This evaluation establishes only whether the visitor_access record's own authoritative lifecycle currently shows entry occurred. " +
  "It does not establish that any Decision/Goal action caused the approval or the visitor's own choice to arrive.";

const TERMINAL_WITHOUT_ENTRY = new Set(["denied", "expired"]);

// Section 23/27 -- see cameraOutcomeEvaluator.ts's own objectIdFor
// comment for the full rationale: the evidence key is folded directly
// into object_id so Slice 5's real unique index (no separate evidence
// column) preserves genuine history (approved -> entered -> exited are
// three distinct facts, each its own row) instead of collapsing every
// evaluation of the same visitor_access_id into the first one recorded.
function objectIdFor(lineage: VisitorOutcomeLineage, evidenceKey: string): string {
  const lineageKey = lineage.decisionId || lineage.goalId || "no-lineage";
  return `visitor:${lineage.visitorAccessId}:target:entered:${lineageKey}:${evidenceKey}`;
}

function evidenceKeyFor(arrivedAt: string | null, status: string | null): string {
  return arrivedAt ? `arrived_at:${arrivedAt}` : `status:${status || "unknown"}`;
}

function text(value: unknown): string | null {
  const s = String(value ?? "").trim();
  return s ? s : null;
}

export async function evaluateVisitorOutcomes(inputs: VisitorOutcomeEvaluationInput[]): Promise<VisitorOutcomeEvaluation[]> {
  if (!inputs.length) return [];

  const visitorAccessIds = Array.from(new Set(inputs.map((i) => i.lineage.visitorAccessId)));

  const { data: accessRows, error: accessError } = await supabaseAdmin
    .from("visitor_access")
    .select("id,status,estate_id,home_id")
    .in("id", visitorAccessIds);
  if (accessError) logger.warn("oyi_visitor_outcome_access_load_failed", { error: accessError, ids: visitorAccessIds });
  const accessByid = new Map((accessRows || []).map((r: any) => [String(r.id), r]));

  const {data: events,error: eventError}=await supabaseAdmin.from("ochiga_intelligence_events").select("estate_id,home_id,event_type,source_event_id,occurred_at").eq("source_table","visitor_access").in("source_event_id",visitorAccessIds.flatMap(id=>[`${id}:visitor_access.used`,`${id}:visitor_access.entered`,`${id}:visitor_access.exited`]));
  if(eventError)logger.warn("oyi_visitor_outcome_event_load_failed",{error:eventError,ids:visitorAccessIds});
  const analyticsById=new Map<string,{arrived_at:string|null;exited_at:string|null}>();
  if(!eventError)for(const access of accessByid.values()){
    if(!access.estate_id||!access.home_id)continue;
    const matches=(events||[]).filter(e=>e.estate_id===access.estate_id&&e.home_id===access.home_id&&e.source_event_id===`${access.id}:${e.event_type}`&&Number.isFinite(Date.parse(e.occurred_at)));
    const entry=matches.filter(e=>["visitor_access.used","visitor_access.entered"].includes(e.event_type)).sort((a,b)=>Date.parse(a.occurred_at)-Date.parse(b.occurred_at))[0];
    const exit=matches.find(e=>e.event_type==="visitor_access.exited");
    analyticsById.set(String(access.id),{arrived_at:entry?.occurred_at||null,exited_at:entry&&exit&&Date.parse(exit.occurred_at)>=Date.parse(entry.occurred_at)?exit.occurred_at:null});
  }
  const evaluated: Array<{ evaluation: VisitorOutcomeEvaluation; evidenceKey: string; objectId: string }> = [];

  for (const input of inputs) {
    const access = accessByid.get(input.lineage.visitorAccessId) || null;
    const analytics = analyticsById.get(input.lineage.visitorAccessId) || null;
    const status = access ? text(access.status) : null;
    const arrivedAt = analytics ? text(analytics.arrived_at) : null;
    const exitedAt = analytics ? text(analytics.exited_at) : null;

    let result: VisitorOutcomeResult;
    let evidenceSource: VisitorOutcomeEvaluation["evidenceSource"];
    let notes: string;

    if (!access) {
      result = "unverified";
      evidenceSource = "not_found";
      notes = "No visitor_access row resolves for this id -- outcome not currently provable, never guessed.";
    } else if (arrivedAt) {
      result = "achieved";
      evidenceSource = "visitor_event_history";
      notes = exitedAt
        ? `Entry recorded at ${arrivedAt} (canonical visitor entry event); the visitor has since exited at ${exitedAt}, which does not undo the historical fact that entry occurred.`
        : `Entry recorded at ${arrivedAt} (canonical visitor entry event) -- target satisfied.`;
    } else if (status === "entered" || status === "exited") {
      // Defensive fallback: the CAS status transition succeeded but the
      // analytics upsert row could not be found -- still real evidence
      // of entry, just from the weaker of the two sources.
      result = "achieved";
      evidenceSource = "visitor_access_status";
      notes = `visitor_access.status is "${status}" with no matching entry event found -- entry is still treated as achieved from status alone, a weaker but real evidence source.`;
    } else if (status && TERMINAL_WITHOUT_ENTRY.has(status)) {
      result = "not_achieved";
      evidenceSource = "visitor_access_status";
      notes = `visitor_access.status is "${status}" with no entry evidence recorded -- the visitor never entered before this pursuit ended.`;
    } else {
      result = "unverified";
      evidenceSource = status ? "visitor_access_status" : "not_found";
      notes = status
        ? `visitor_access.status is "${status}" (authorization/pending only) -- entry has not yet occurred but remains possible.`
        : "No status could be resolved for this visitor_access id -- outcome not currently provable.";
    }

    const evidenceKey = evidenceKeyFor(arrivedAt, status);
    evaluated.push({
      evidenceKey,
      objectId: objectIdFor(input.lineage, evidenceKey),
      evaluation: {
        result,
        observedStatus: status,
        arrivedAt,
        exitedAt,
        evidenceSource,
        lineage: input.lineage,
        causalNote: CAUSAL_NOTE,
        notes,
        persisted: false,
        feedbackId: null,
      },
    });
  }

  await persistOutcomeEvaluations(evaluated, OBJECT_TYPE, FEEDBACK_TYPE, "oyi_visitor_outcome", (evaluation) => ({
    domain: "visitor",
    observed_status: evaluation.observedStatus,
    arrived_at: evaluation.arrivedAt,
    exited_at: evaluation.exitedAt,
    evidence_source: evaluation.evidenceSource,
  }));

  const results: VisitorOutcomeEvaluation[] = [];
  for (const entry of evaluated) {
    operationalMetrics.increment("oyi_visitor_outcome_evaluation_total", { result: entry.evaluation.result, provenance: entry.evaluation.evidenceSource });
    results.push(entry.evaluation);
  }
  return results;
}

export async function evaluateVisitorOutcome(input: VisitorOutcomeEvaluationInput): Promise<VisitorOutcomeEvaluation> {
  const [result] = await evaluateVisitorOutcomes([input]);
  return result;
}
