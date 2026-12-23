// src/services/visitorAccessTransition.ts
//
// Wave 6 Slice 11 -- shared compare-and-set primitive for every writer that
// mutates visitor_access.status. Closes the race documented in
// docs/WAVE6_CURRENT_STATE_FRESHNESS_AUDIT.md Section 3.4:
// approveVisitor/denyVisitor (and their automation equivalents) previously
// performed an unconditional `.update({status}).eq("id", id)` with no
// status precondition, so two concurrent decisions on the same row could
// both pass authorization and both write -- whichever committed last
// silently won with no detection.
//
// Reuses the exact CAS shape already proven in
// facilityAutomationService.ts::executeApprovalRow (pending_approval ->
// executing): one conditional UPDATE, then branch on whether a row came
// back. A genuine DB error is never conflated with "someone else already
// moved this row" -- that exact conflation was the exact bug the
// automation-approval CAS guard was built to close, and is the same
// failure mode this closes here.
import { supabaseAdmin } from "../supabase/supabaseClient";

export type VisitorTransitionOutcome =
  | { code: "applied"; row: any }
  | { code: "already_in_target"; row: any }
  | { code: "conflict"; currentStatus: string }
  | { code: "not_found" }
  | { code: "db_error"; message: string };

// A credential must have a known, strictly future expiry and a pre-entry status.
export function visitorCredentialValid(row: {status?:unknown;expires_at?:unknown}|null|undefined, now = Date.now()): boolean {
  return !!row && ["active","pending","approved"].includes(String(row.status)) &&
    typeof row.expires_at === "string" && Date.parse(row.expires_at) > now;
}

// Existing legitimate lifecycle: active/pending -> approved/denied/expired,
// approved -> entered/denied/expired, entered -> exited. Terminal passes
// cannot be reactivated. Same-state requests are idempotent only.
export function visitorTransitionAllowed(from: string, to: string): boolean {
  const next: Record<string,string[]> = {
    active:["approved","denied","expired"], pending:["approved","denied","expired"],
    approved:["entered","denied","expired"], entered:["exited"],
    denied:[], expired:[], exited:[]
  };
  return Object.prototype.hasOwnProperty.call(next,from) && (from===to || next[from].includes(to));
}

function missingUpdatedAtColumn(error: any) {
  const message = String(error?.message || error?.details || error?.hint || "").toLowerCase();
  return /updated_at/.test(message) && /column|schema cache|could not find/.test(message);
}

// fromAny: the set of prior statuses this transition is legitimately
// allowed to fire from (matches actual existing precondition vocabulary --
// see call sites for the exact set each transition preserves). A single-
// element array expresses a plain optimistic-concurrency snapshot guard
// (the generic Facility status-setter's use case) rather than a named
// lifecycle transition.
export type VisitorTransitionSnapshot = { estate_id: string; home_id: string; visitor_name: string; status: string; expires_at: string | null };

export async function transitionVisitorAccessStatus(
  id: string,
  fromAny: string[],
  to: string,
  extraPatch: Record<string, unknown> = {},
  snapshot?: VisitorTransitionSnapshot
): Promise<VisitorTransitionOutcome> {
  // Filter supplied snapshots centrally so no caller can bypass lifecycle
  // rules through an arbitrary target or terminal-state reactivation.
  const permitted = fromAny.filter(from => from !== to && visitorTransitionAllowed(from,to));
  if (!permitted.length) return {code:"conflict",currentStatus:"transition_not_allowed"};
  const patch = { ...extraPatch, status: to, updated_at: new Date().toISOString() };
  // Guard at write time, not just at the preliminary lookup. Exits and
  // revocations must remain possible even when the credential expired.
  const requiresValidity = to === "approved" || to === "entered";
  const update = (values: Record<string, unknown>) => {
    let query = supabaseAdmin.from("visitor_access").update(values as any).eq("id", id).in("status", permitted);
    if (snapshot) query = query.eq("estate_id", snapshot.estate_id).eq("home_id", snapshot.home_id).eq("visitor_name", snapshot.visitor_name).eq("status", snapshot.status);
    if (snapshot) query = snapshot.expires_at===null ? query.is("expires_at",null) : query.eq("expires_at",snapshot.expires_at);
    if (requiresValidity) query = query.gt("expires_at", new Date().toISOString());
    return query.select("*").maybeSingle();
  };
  let { data: claimed, error } = await update(patch);

  if (error && missingUpdatedAtColumn(error)) {
    const { updated_at, ...withoutUpdatedAt } = patch;
    ({ data: claimed, error } = await update(withoutUpdatedAt));
  }

  if (error) return { code: "db_error", message: error.message };
  if (claimed) return { code: "applied", row: claimed };

  // Lost the CAS (or the row was never in fromAny to begin with) --
  // re-read to distinguish "already at the target state" (idempotent, not
  // an error) from a genuine conflicting stale write, and never report
  // success for either without having actually won the update.
  const { data: current, error: readError } = await supabaseAdmin.from("visitor_access").select("*").eq("id", id).maybeSingle();
  if (readError) return { code: "db_error", message: readError.message };
  if (!current) return { code: "not_found" };
  if (snapshot && (current.estate_id !== snapshot.estate_id || current.home_id !== snapshot.home_id || current.visitor_name !== snapshot.visitor_name || current.expires_at !== snapshot.expires_at)) return { code: "conflict", currentStatus: String(current.status) };
  if (snapshot && String(current.status) !== snapshot.status) return { code: "conflict", currentStatus: String(current.status) };
  if (to === "approved" && !visitorCredentialValid(current)) return { code: "conflict", currentStatus: String(current.status) };
  if (String(current.status) === to) return { code: "already_in_target", row: current };
  return { code: "conflict", currentStatus: String(current.status) };
}

export const VISITOR_CONVERSATIONAL_MAX_HOURS=12;
export type VisitorExtensionSnapshot=VisitorTransitionSnapshot & {created_at:string};
export function visitorExtendedExpiry(snapshot:VisitorExtensionSnapshot,hours:number,now=Date.now()):string|null{
 const created=Date.parse(snapshot.created_at),old=Date.parse(snapshot.expires_at||"");
 if(!visitorCredentialValid(snapshot,now)||!Number.isFinite(created)||created>now||old<=created||!Number.isInteger(hours)||hours<1||hours>VISITOR_CONVERSATIONAL_MAX_HOURS)return null;
 const next=old+hours*3600000;
 return next<=created+VISITOR_CONVERSATIONAL_MAX_HOURS*3600000?new Date(next).toISOString():null;
}
// Server-only scoped CAS. Never renew a terminal or already expired credential.
export async function extendVisitorAccessExpiry(id:string,snapshot:VisitorExtensionSnapshot,hours:number):Promise<VisitorTransitionOutcome>{
 const next=visitorExtendedExpiry(snapshot,hours);
 if(!next)return {code:"conflict",currentStatus:"extension_not_allowed"};
 const update=(patch:Record<string,unknown>)=>supabaseAdmin.from("visitor_access").update(patch as any).eq("id",id).eq("estate_id",snapshot.estate_id).eq("home_id",snapshot.home_id).eq("visitor_name",snapshot.visitor_name).eq("status",snapshot.status).eq("created_at",snapshot.created_at).eq("expires_at",snapshot.expires_at).gt("expires_at",new Date().toISOString()).select("*").maybeSingle();
 let {data,error}=await update({expires_at:next,updated_at:new Date().toISOString()});
 if(error&&missingUpdatedAtColumn(error))({data,error}=await update({expires_at:next}));
 if(error)return {code:"db_error",message:error.message};
 if(!data)return {code:"conflict",currentStatus:"reviewed_snapshot_changed"};
 return {code:"applied",row:data};
}
