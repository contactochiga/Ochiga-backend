import { projectMaintenanceCommunication } from "../../../services/maintenanceCommunicationActions";
import { safeMaintenanceAvatar } from "../../presentation/maintenanceResponseCard";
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

export function isUnresolvedMaintenanceStatus(value: unknown) {
  return Boolean(text(value)) && !/^(closed|resolved|completed|verified|cancelled|canceled|rejected|unknown)$/i.test(text(value));
}

// Legacy context-derived accessors — retained for any presentation code that
// still reads maintenance records off the hydrated operational object (e.g.
// a linked-issue summary on a device/room object). Direct evidence below is
// the source for the maintenance.requests.read capability itself.
export function maintenanceRecordsFromContext(
  object: OperationalObject,
  input: CanonicalConversationRequest,
) {
  const relationships = { ...recordOf(object.relationships), ...recordOf(input.relationships) };
  const source = Array.isArray(relationships.maintenance_requests)
    ? relationships.maintenance_requests
    : Array.isArray(relationships.maintenance)
      ? relationships.maintenance
      : [];
  return source.map(recordOf);
}

export function unresolvedMaintenanceRecordsForContext(
  object: OperationalObject,
  input: CanonicalConversationRequest,
) {
  return maintenanceRecordsFromContext(object, input).filter((item) => isUnresolvedMaintenanceStatus(item.status));
}

// Wave 6 Slice 1B -- oisContext is the server-verified, membership-checked
// scope; it must win over a client-supplied input.estate_id/home_id.
function currentScope(input: CanonicalConversationRequest, oisContext: OisContext | null | undefined) {
  return {
    estate_id: oisContext?.estate_id || null,
    home_id: oisContext?.home_id || null,
  };
}

function unavailableMaintenanceFact(input: {
  scope: ReturnType<typeof currentScope>;
  reason: string;
  contract: IntelligenceRequestContract;
}): IntelligenceFact {
  const now = new Date().toISOString();
  return {
    fact_id: `maintenance-request-unavailable:${input.contract.conversation_request_id}`,
    domain: "maintenance",
    fact_type: "maintenance_request",
    scope: { estate_id: input.scope.estate_id, home_id: input.scope.home_id, room_id: null },
    object: { object_type: "maintenance", canonical_id: input.scope.home_id || input.scope.estate_id || "unknown-scope", label: "Maintenance requests" },
    statement: "Maintenance request evidence is unavailable right now.",
    value: { reason: input.reason },
    previous_value: null,
    occurred_at: null,
    observed_at: now,
    source_type: "database",
    source_id: null,
    truth_state: "unavailable",
    confidence: 0,
    freshness: "unavailable",
    privacy_class: "resident_home_private",
    permissions: ["maintenance.read"],
    evidence: [{ type: "maintenance_requests", status: "unavailable", reason: input.reason }],
  };
}

function maintenanceFromRow(row: Record<string, unknown>, scope: ReturnType<typeof currentScope>): IntelligenceFact {
  const title = text(row.title) || "Maintenance request";
  const status = text(row.status) || "unknown";
  const priority = text(row.priority) || null;
  return {
    fact_id: `maintenance-request:${row.id}`,
    domain: "maintenance",
    fact_type: "maintenance_request",
    scope: { estate_id: scope.estate_id, home_id: text(row.home_id) || scope.home_id, room_id: text(row.room_id) || null },
    object: { object_type: "maintenance_request", canonical_id: String(row.id), label: title },
    statement: `${title}: ${status}${priority ? ` (${priority} priority)` : ""}.`,
    value: {
      title,
      description: text(row.description) || null,
      category: text(row.category) || null,
      priority,
      status,
      assigned_to: Boolean(row.assigned_to),
      communication: row.communication || null,
      assigned_professional: row.assigned_professional || null,
      assigned_professional_evidence_unavailable: row.assigned_professional_evidence_unavailable === true,
      appointment_status: text(row.appointment_status) || null,
      scheduled_at: row.scheduled_at || null,
      scheduled_end_at: row.scheduled_end_at || null,
      created_at: row.created_at || null,
      updated_at: row.updated_at || null,
      accepted_at: row.accepted_at || null,
      completed_at: row.completed_at || null,
      verified_at: row.verified_at || null,
      closed_at: row.closed_at || null,
      cancelled_at: row.cancelled_at || null,
    },
    previous_value: null,
    occurred_at: text(row.created_at) || null,
    observed_at: new Date().toISOString(),
    source_type: "database",
    source_id: String(row.id),
    truth_state: "confirmed",
    confidence: 0.9,
    freshness: text(row.updated_at || row.created_at) || "historical",
    privacy_class: "resident_home_private",
    permissions: ["maintenance.read"],
    evidence: [{ type: "maintenance_requests", id: row.id, status }],
  };
}

// Direct evidence loader — queries maintenance_requests directly, scoped
// server-side (home_id for the consumer surface, estate_id for facility
// staff), modelled on wallet/walletEvidence.ts's loadWalletTransactionFacts.
// Never reads client-supplied `input.relationships` for this capability.
export const maintenanceFactColumns = "id,estate_id,home_id,room_id,title,description,category,priority,status,assigned_to,resident_id,created_at,updated_at,scheduled_at,scheduled_end_at,appointment_status,accepted_at,completed_at,verified_at,closed_at,cancelled_at";

export async function loadMaintenanceRequestFacts(
  input: CanonicalConversationRequest,
  oisContext: OisContext | null | undefined,
  contract: IntelligenceRequestContract,
): Promise<IntelligenceFact[]> {
  const scope = currentScope(input, oisContext);
  const isFacilitySurface = input.surface === "facility" && actorHasFacilityReadScope(oisContext?.role);
  if (!oisContext?.actor_id || !scope.estate_id || (!isFacilitySurface && !scope.home_id)) return [unavailableMaintenanceFact({ scope, reason: "maintenance_scope_unverified", contract })];
  const diagnosticBase = {
    capability_key: "maintenance.requests.read",
    surface: input.surface,
    estate_id: scope.estate_id,
    home_id: scope.home_id,
    temporal_mode: contract.temporal_scope.mode,
  };
  try {
    // Production uses resident_id for ownership; no legacy user_id column.
    // Ownership is enforced below and need not be projected into evidence.
    let query = supabaseAdmin
      .from("maintenance_requests")
      .select(maintenanceFactColumns)
      .order("created_at", { ascending: false })
      .limit(50);
    query = query.eq("estate_id", scope.estate_id);
    if (!isFacilitySurface) query = query.eq("home_id", scope.home_id).eq("resident_id", oisContext.actor_id);
    if (contract.target.object_type === "maintenance_request" && contract.target.canonical_id) query = query.eq("id", contract.target.canonical_id);
    const { data, error } = await query;
    if (error) throw error;
    const rows = Array.isArray(data) ? data : [];
    const facts = await projectMaintenanceFacts(rows,scope,oisContext.actor_id,input.surface);
    logger.info("oyi_maintenance_request_evidence_loaded", {
      ...diagnosticBase,
      query_row_count: rows.length,
      fact_count: facts.length,
      result_type: facts.length ? "answered" : "empty",
    });
    return facts;
  } catch (error) {
    logger.warn("conversation_maintenance_request_load_failed", {
      ...diagnosticBase,
      query_row_count: 0,
      fact_count: 1,
      result_type: "unavailable",
      error,
    });
    return [unavailableMaintenanceFact({ scope, reason: "maintenance_request_query_failed", contract })];
  }
}

/** Shared verified projector for both chat evidence and exact card hydration. */
export async function projectMaintenanceFacts(rows:(Parameters<typeof projectMaintenanceCommunication>[0][number]&Record<string,unknown>)[],scope:ReturnType<typeof currentScope>,actorId:string,surface:unknown):Promise<IntelligenceFact[]> {
    // Old Consumer rows may contain a display label instead of a user UUID.
    // One such row must not invalidate the lookup for every other assignment.
    const assigneeKey = (value: unknown) => {
      const stored = text(value);
      // A legacy display label is not an identity on either surface.
      return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(stored) ? stored.toLowerCase() : "";
    };
    const assigneeIds = [...new Set(rows.map((row: any) => assigneeKey(row.assigned_to)).filter(Boolean))];
    const verified = new Map<string, Record<string, unknown>>();
    let professionalEvidenceUnavailable = false;
    try {
      if (assigneeIds.length) {
      const { data: memberships, error: membershipError } = await supabaseAdmin.from("estate_memberships").select("user_id,role,maintenance_specialization").eq("estate_id", scope.estate_id).eq("status", "active").in("user_id", assigneeIds);
      if (membershipError) throw membershipError;
      const eligible = (memberships || []).filter((member: any) => ["owner","admin","manager","estate_admin","facility_manager","maintenance_operator"].includes(String(member.role)));
      if (eligible.length) {
        const { data: users, error: userError } = await supabaseAdmin.from("users").select("id,full_name,avatar_url,profile_image_url").eq("account_status", "active").in("id", eligible.map((member: any) => member.user_id));
        if (userError) throw userError;
        for (const user of users || []) {
          const membership = eligible.find((member: any) => member.user_id === user.id);
          if (membership) verified.set(assigneeKey(user.id), { id:String(user.id), display_name: text(user.full_name) || null, role: membership.role, specialization: membership.maintenance_specialization || null, avatar_url:safeMaintenanceAvatar(user.avatar_url||user.profile_image_url) });
        }
      }
    }
    } catch (error) {
      professionalEvidenceUnavailable = true;
      verified.clear();
      logger.warn("conversation_maintenance_professional_evidence_load_failed", { estate_id: scope.estate_id, error });
    }
    const communication = await projectMaintenanceCommunication(rows,actorId,scope.estate_id!,surface).catch(()=>new Map());
    return rows.map((row: any) => {
      const key = assigneeKey(row.assigned_to);
      return maintenanceFromRow({
        ...row,
        assigned_professional: verified.get(key) || null,
        communication: communication.get(String(row.id)) || null,
        assigned_professional_evidence_unavailable: Boolean(text(row.assigned_to)) && (!key || professionalEvidenceUnavailable),
      }, scope);
    });
}
