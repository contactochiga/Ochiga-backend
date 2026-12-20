import type { CapabilityContext, CapabilityModule } from "../contracts/capability";
import type { DomainResult } from "../contracts/domainResult";
import type { CanonicalConversationRequestContext } from "../contracts/conversation";
import type { OyiAction } from "../contracts/action";
import type { OyiDomainActionAdapter, DomainActionAdapterExecution } from "../actions/ActionService";
import { supabaseAdmin } from "../../supabase/supabaseClient";
import { hasPermission } from "../../core/foundation/permissions";
import { platformRoleForMembershipRole } from "../../services/estateMembershipRoles";
import { actorHasFacilityReadScope } from "../../intelligence-core/permissionEngine";
import { updateEventRule } from "../../services/facilityAutomationEventRuleService";
import { emitAuditEvent } from "../../core/foundation/audit";
import { actionService, workflowService } from "../workflows/defaultWorkflowActionServices";
import { resultPresentation } from "./ReadCapabilityModules";

export const facilityEventRulePauseKey = "facility.automations.event_rule.pause.confirmed";
const ruleTable = "facility_automation_event_rules";
const pauseOperation = "automation.pause";

export function facilityEventRulePauseName(text: string): string | null {
  // Quoting the exact event rule name excludes pronouns, conditions and compound requests.
  const name = text.trim().match(/^(?:please\s+)?pause\s+(?:the\s+)?(?:facility\s+)?event(?:-triggered)? (?:rule|automation) "([^"\r\n]{1,200})"[.!]?$/i)?.[1];
  return name && name.trim() === name ? name : null;
}

type Scope = { estateId: string; actorId: string; role: string };
async function verifiedScope(context: CanonicalConversationRequestContext): Promise<Scope | null> {
  const { actor, input, oisContext } = context;
  const estateId = oisContext?.estate_id;
  if (!actor || !estateId || oisContext?.actor_id !== actor.id || actor.estate_id !== estateId ||
      input.surface !== "facility" || oisContext.surface !== "facility" ||
      (input.estate_id && input.estate_id !== estateId) || actor.home_id || oisContext.home_id || input.home_id ||
      !actorHasFacilityReadScope(actor.role) || !actorHasFacilityReadScope(oisContext.role) || !hasPermission(actor, "devices.control")) return null;
  const { data, error } = await supabaseAdmin.from("estate_memberships")
    .select("role").eq("estate_id", estateId).eq("user_id", actor.id).eq("status", "active").maybeSingle();
  if (error || !data) return null;
  const role = platformRoleForMembershipRole(String(data.role));
  if (!["estate_admin", "facility_manager", "maintenance_operator", "security_operator"].includes(role) ||
      !hasPermission({ role }, "devices.control")) return null;
  return { estateId, actorId: actor.id, role };
}
function response(status: DomainResult["status"], answer: string): DomainResult {
  return { status, answer, presentation_policy: resultPresentation("text") };
}
const projection = "id,estate_id,name,enabled,updated_at";
async function draft(context: CapabilityContext): Promise<DomainResult> {
  const exactName = facilityEventRulePauseName(context.input.message);
  if (!exactName) return response("unsupported", "Name the exact Facility event rule in quotes.");
  const scope = await verifiedScope(context);
  if (!scope || !context.input.thread_id) return response("permission_restricted", "I could not verify your current Facility permission and conversation.");
  const { data, error } = await supabaseAdmin.from(ruleTable).select(projection).eq("estate_id", scope.estateId)
    // PostgREST may otherwise compare case/accent loosely; confirm exact equality below.
    .eq("name", exactName).limit(2);
  if (error || !Array.isArray(data)) return response("unavailable", "I could not check event rules for this estate.");
  if (data.length > 1) return response("answered", "More than one event rule has that name. Select the exact rule in Facility Automation.");
  const row = data[0];
  if (!row || row.name !== exactName || row.estate_id !== scope.estateId || !row.id) return response("empty", "No Facility event rule has that exact name in this estate.");
  if (row.enabled === false) return response("answered", "That event rule is already paused.");
  if (row.enabled !== true || !Number.isFinite(Date.parse(row.updated_at))) return response("unavailable", "I could not verify the event rule revision.");
  const target = { object_type: "automation", canonical_id: row.id, label: exactName, estate_id: scope.estateId, home_id: null };
  const workflow = await workflowService.create({ ...context.resolvedTurn, capability_key: facilityEventRulePauseKey, target }, "awaiting_approval",
    { surface: "facility", target, expires_at: new Date(Date.now()+10*60_000).toISOString() });
  const action = await actionService.create({workflow, actorId: scope.actorId, target, requestedOperation: pauseOperation,
    requestedState: { enabled: false, expected_updated_at: row.updated_at, rule_kind: "facility_event" }});
  if (action.workflow_id !== workflow.workflow_id) return response("unavailable", "An equivalent pause is already waiting for confirmation.");
  await workflowService.attachAction(workflow, action.action_id);
  const summary = `Pause the Facility event rule “${exactName}”? New events will no longer trigger this rule. Existing approvals or already-dispatched actions are not cancelled.`;
  return { status: "awaiting_confirmation", answer: summary,
    actions: [{ action_type: "approval", label: "Pause event rule", workflow_id: workflow.workflow_id, action_id: action.action_id },
      { action_type: "cancel", label: "Cancel", workflow_id: workflow.workflow_id, action_id: action.action_id }],
    presentation_policy: { ...resultPresentation("text"), primary: "approval", allowed_supporting_blocks: ["text", "approval"], allowed_action_types: ["approval", "cancel"] },
    metadata: { workflow_id: workflow.workflow_id, action_id: action.action_id, confirmations: [{ type: "governed_action_confirmation",
      workflow_id: workflow.workflow_id, action_id: action.action_id, capability_key: facilityEventRulePauseKey, target_id: row.id,
      target_type: "automation", label: exactName, title: "Pause event rule", summary, command: pauseOperation,
      confirm_label: "Pause event rule", cancel_label: "Cancel", expires_at: workflow.expires_at }] },
  };
}

export class FacilityEventRulePauseAdapter implements OyiDomainActionAdapter {
  domain = "automations";
  constructor(private context: CanonicalConversationRequestContext) {}
  async execute(action: OyiAction): Promise<DomainActionAdapterExecution> {
    const scope = await verifiedScope(this.context);
    const state = action.requested_state as Record<string, unknown>;
    if (!scope || action.actor_id !== scope.actorId || action.target.estate_id !== scope.estateId || action.target.home_id ||
        action.thread_id !== this.context.input.thread_id || action.capability_key !== facilityEventRulePauseKey ||
        action.target.object_type !== "automation" || action.requested_operation !== pauseOperation || !action.approved_at ||
        action.status !== "sent" || state?.enabled !== false || state.rule_kind !== "facility_event" ||
        typeof state.expected_updated_at !== "string" || !Number.isFinite(Date.parse(state.expected_updated_at))) return {
      status: "provider_rejected", safe_error: { message: "The reviewed pause no longer matches your authenticated Facility scope." },
    };
    const updated = await updateEventRule(action.target.canonical_id, scope.estateId, { enabled: false }, state.expected_updated_at);
    if (!updated) return { status: "provider_rejected", safe_error: { message: "The rule changed after review. Request a fresh confirmation." } };
    return { status: "provider_accepted", result: { rule_id: updated.id, updated_at: updated.updated_at } };
  }
  async verify(action: OyiAction, execution: DomainActionAdapterExecution): Promise<DomainActionAdapterExecution> {
    const scope = await verifiedScope(this.context);
    if (!scope || action.actor_id !== scope.actorId || action.target.estate_id !== scope.estateId ||
        execution.result?.rule_id !== action.target.canonical_id || typeof execution.result?.updated_at !== "string") return { status: "unobservable" };
    const { data, error } = await supabaseAdmin.from(ruleTable).select(projection)
      .eq("estate_id", scope.estateId).eq("id", action.target.canonical_id).maybeSingle();
    if (error || !data || data.id !== action.target.canonical_id || data.estate_id !== scope.estateId ||
        data.enabled !== false || data.updated_at !== execution.result.updated_at) return { status: "unobservable", result: execution.result };
    await emitAuditEvent({ action: "automation.event_rule.paused", resourceType: "automation_rule", resourceId: data.id,
      actorId: scope.actorId, actorRole: scope.role, estateId: scope.estateId, status: "success",
      metadata: { action_id: action.action_id, workflow_id: action.workflow_id, revision: data.updated_at } });
    return { status: "confirmed", result: { rule_id: data.id, enabled: false }, evidence: [{ type: "facility_event_rule_pause_verified", enabled: false }] };
  }
}

export function buildFacilityEventRulePauseCapability(): CapabilityModule {
  return {
    key: facilityEventRulePauseKey, domain: "automations", rolloutStatus: "enabled", operations: [pauseOperation], supported_surfaces: ["facility"],
    scope_requirements: [{ scope: "estate", required: true }], permission_requirements: ["devices.control"],
    risk_class: "consequential_action", confirmation_policy: "explicit_confirmation",
    presentation_policy: { primary: "approval", expose_evidence: "summary", allow_internal_ids: false },
    supports: frame => frame.domain === "automations" && frame.operation === pauseOperation && Boolean(facilityEventRulePauseName(frame.rawText)),
    resolve: async () => ({ supported: true, reason: null }), collectEvidence: async () => [], createDraft: draft,
  };
}
