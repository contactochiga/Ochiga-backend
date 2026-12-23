import { isVisitorObjectType, isExplicitVisitorList, parseVisitorReadTarget } from "./visitorReadTarget";
import { supabaseAdmin } from "../../../supabase/supabaseClient";
import { logger } from "../../../observability/logger";
import type { OisContext } from "../../../types/oisContext";
import { actorHasFacilityReadScope } from "../../../intelligence-core/permissionEngine";
import type {
  CanonicalConversationRequest,
  IntelligenceFact,
  OperationalObject,
} from "../../contracts/canonicalConversation";
import type { IntelligenceRequestContract } from "../../interpretation/conversationIntentRouting";

function text(value: unknown) {
  return String(value ?? "").trim();
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

// Legacy context-derived accessor — retained for any presentation code that
// still reads visitor records off the hydrated operational object. Direct
// evidence below is the source for the visitors.pending.read capability.
export function visitorRecordsFromContext(
  object: OperationalObject,
  input: CanonicalConversationRequest,
) {
  const relationships = { ...recordOf(object.relationships), ...recordOf(input.relationships) };
  const source = Array.isArray(relationships.visitors)
    ? relationships.visitors
    : Array.isArray(relationships.visitor_access)
      ? relationships.visitor_access
      : Array.isArray(relationships.access_passes)
        ? relationships.access_passes
        : [];
  return source.map(recordOf);
}

export function visitorAccessStatus(value: unknown) {
  const raw = text(value).toLowerCase();
  if (["active","pending","approved","entered","exited","denied","expired"].includes(raw)) return raw;
  if (/revoked|cancelled/i.test(raw)) return "denied";
  if (/arrived|checked_in/i.test(raw)) return "entered";
  if (/waiting|requested/i.test(raw)) return "pending";
  return raw || "unknown";
}

export function requestsPendingVisitorAccess(message: string | null | undefined): boolean {
  const prompt = text(message);
  return /\bpending\s+(?:(?:visitor|guest)\s+)?(?:visitors?|guests?|access(?:\s+(?:requests?|passes?))?|visitor\s+requests?)\b/i.test(prompt) ||
    /\b(?:visitors?|guests?|visitor\s+(?:requests?|passes?))\b.{0,35}\b(?:still pending|are pending|awaiting approval|waiting for approval)\b/i.test(prompt);
}

const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function redactAccessCredentialForConversation(value: unknown) {
  const raw = text(value);
  if (!raw) return null;
  return "[redacted access credential]";
}

// Wave 6 Slice 1B -- oisContext is the server-verified, membership-checked
// scope (and, after Slice 1, cannot itself carry a home the actor doesn't
// legitimately have); it must win over a client-supplied input.estate_id/
// home_id rather than lose to it.
function currentScope(input: CanonicalConversationRequest, oisContext: OisContext | null | undefined) {
  return {
    estate_id: oisContext?.estate_id || null,
    home_id: oisContext?.home_id || null,
  };
}

function unavailableVisitorFact(input: {
  scope: ReturnType<typeof currentScope>;
  reason: string;
  contract: IntelligenceRequestContract;
}): IntelligenceFact {
  const now = new Date().toISOString();
  return {
    fact_id: `visitor-access-unavailable:${input.contract.conversation_request_id}`,
    domain: "visitors",
    fact_type: "visitor_access",
    scope: { estate_id: input.scope.estate_id, home_id: input.scope.home_id, room_id: null },
    object: { object_type: "visitor_access", canonical_id: input.scope.home_id || input.scope.estate_id || "unknown-scope", label: "Visitor access" },
    statement: "Visitor access evidence is unavailable right now.",
    value: { reason: input.reason },
    previous_value: null,
    occurred_at: null,
    observed_at: now,
    source_type: "database",
    source_id: null,
    truth_state: "unavailable",
    confidence: 0,
    freshness: "unavailable",
    privacy_class: "security_sensitive",
    permissions: ["visitors.read"],
    evidence: [{ type: "visitor_access", status: "unavailable", reason: input.reason }],
  };
}

function visitorFromRow(row: Record<string, unknown>, scope: ReturnType<typeof currentScope>): IntelligenceFact {
  const name = text(row.visitor_name) || "Visitor";
  const rawStatus = visitorAccessStatus(row.status);
  const status = ["active","pending","approved"].includes(rawStatus)&&!(Date.parse(String(row.expires_at||""))>Date.now())?"expired":rawStatus;
  return {
    fact_id: `visitor-access:${row.id}`,
    domain: "visitors",
    fact_type: "visitor_access",
    scope: { estate_id: scope.estate_id, home_id: text(row.home_id) || scope.home_id, room_id: null },
    object: { object_type: "visitor_access", canonical_id: String(row.id), label: name },
    statement: `${name}: ${status}${row.purpose ? ` (${text(row.purpose)})` : ""}.`,
    value: {
      visitor_name: name,
      purpose: text(row.purpose) || null,
      status,
      recorded_status: rawStatus,
      // Never carry the raw access code into conversation evidence —
      // redacted at the source, matching redactAccessCredentialForConversation.
      access_code: null,
      expires_at: row.expires_at || null,
      created_at: row.created_at || null,
    },
    previous_value: null,
    occurred_at: text(row.created_at) || null,
    observed_at: new Date().toISOString(),
    source_type: "database",
    source_id: String(row.id),
    truth_state: "confirmed",
    confidence: 0.9,
    freshness: text(row.updated_at || row.created_at) || "historical",
    privacy_class: "security_sensitive",
    permissions: ["visitors.read"],
    evidence: [{ type: "visitor_access", id: row.id, status }],
  };
}

// Direct evidence loader — queries visitor_access directly, scoped
// server-side (home_id for the consumer surface, estate_id for facility
// staff), modelled on wallet/walletEvidence.ts's loadWalletTransactionFacts.
// Access codes are redacted before they ever become conversation evidence.
export async function loadVisitorAccessFacts(
  input: CanonicalConversationRequest,
  oisContext: OisContext | null | undefined,
  contract: IntelligenceRequestContract,
  options?: { pendingConsumerOnly?: boolean; targetType?:string|null; targetId?:string|null },
): Promise<IntelligenceFact[]> {
  const scope = currentScope(input, oisContext);
  // Wave 6 Slice 1B -- surface alone must never widen a home-scoped read to
  // an estate-wide one; the actor's real role must also carry Facility scope.
  const isFacilitySurface = input.surface === "facility" && actorHasFacilityReadScope(oisContext?.role);
  if (!oisContext?.actor_id||!scope.estate_id||(!isFacilitySurface&&!scope.home_id)) return [unavailableVisitorFact({scope,reason:"visitor_scope_unavailable",contract})];
  const diagnosticBase = {
    capability_key: "visitors.pending.read",
    surface: input.surface,
    estate_id: scope.estate_id,
    home_id: scope.home_id,
    temporal_mode: contract.temporal_scope.mode,
  };
  const pending = options?.pendingConsumerOnly === true && input.surface === "consumer";
  const actorId = oisContext?.actor_id || "";
  if (!isFacilitySurface && (!oisContext?.home_id || !oisContext.estate_id || !uuidPattern.test(actorId))) {
    return [unavailableVisitorFact({ scope, reason: "visitor_pending_scope_unavailable", contract })];
  }
  try {
    const request=parseVisitorReadTarget(input.message);
    const exactId=!isExplicitVisitorList(input.message)&&isVisitorObjectType(options?.targetType)&&uuidPattern.test(String(options?.targetId||""))&&request?.kind!=="named"&&request?.kind!=="latest"?options!.targetId:null;
    let query = supabaseAdmin
      .from("visitor_access")
      // visitor_access has no updated_at contract. Its authoritative
      // freshness marker is created_at; selecting an imagined column turns
      // every otherwise-authorised visitor read into an unavailable result.
      .select("id,estate_id,home_id,visitor_name,purpose,status,expires_at,created_at")
      .order("created_at", { ascending: false }).order("id",{ascending:false})
      .limit(request?.kind==="latest"?2:50);
    query = isFacilitySurface ? query.eq("estate_id", scope.estate_id) : query.eq("estate_id",scope.estate_id).eq("home_id", scope.home_id).or(`created_by.eq.${actorId},resident_id.eq.${actorId}`);
    if(exactId)query=query.eq("id",exactId);
    if(request?.kind==="named"){
      // PostgREST ilike uses '*' as wildcard alias; avoid pattern semantics.
      // For a literal wildcard-looking name use case-sensitive equality.
      const name=request.name;
      query=/[%_*\\]/.test(name)?query.eq("visitor_name",name):query.ilike("visitor_name",name);
    }
    if (pending) {
      // Created passes use active; both active and pending await approval.
      // A missing/expired credential is not valid and cannot count as pending.
      query=query.in("status",["active","pending"]).gt("expires_at",new Date().toISOString());
    }
    const { data, error } = await query;
    if (error) throw error;
    let rows = Array.isArray(data) ? data : [];
    if(exactId)rows=rows.filter(row=>row.id===exactId);
    if(request?.kind==="named")rows=rows.filter(row=>text(row.visitor_name).toLocaleLowerCase()===request.name.toLocaleLowerCase());
    const facts = rows.map((row: any) => visitorFromRow(row, scope));
    logger.info("oyi_visitor_access_evidence_loaded", {
      ...diagnosticBase,
      query_row_count: rows.length,
      fact_count: facts.length,
      result_type: facts.length ? "answered" : "empty",
    });
    return facts;
  } catch (error) {
    logger.warn("conversation_visitor_access_load_failed", {
      ...diagnosticBase,
      query_row_count: 0,
      fact_count: 1,
      result_type: "unavailable",
      error,
    });
    return [unavailableVisitorFact({ scope, reason: "visitor_access_query_failed", contract })];
  }
}
