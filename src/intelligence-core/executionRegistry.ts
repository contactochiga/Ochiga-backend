import type { AuthUser } from "../middleware/auth";
import { supabaseAdmin } from "../supabase/supabaseClient";
import { publishSourceIntelligenceEvent } from "./sourceEventPublisher";
import { transitionVisitorAccessStatus } from "../services/visitorAccessTransition";

export type RegisteredExecutionAction = {
  id: "visitor.approve" | "visitor.revoke" | "visitor.expire" | "maintenance.assign" | "maintenance.complete" | "maintenance.cancel" | "maintenance.verify" | "maintenance.reopen" | "device.on" | "device.off" | "device.toggle" | "notification.notify" | "community.approve" | "community.reject" | "community.post_announcement" | "maintenance.create" | "security.create_incident" | "service.assign" | "service.complete" | "wallet.approve" | "wallet.cancel";
  domain: string;
  confirmation_required: true;
  available: boolean;
  reason?: string;
};

export const EXECUTION_REGISTRY: RegisteredExecutionAction[] = [
  { id: "visitor.approve", domain: "visitors", confirmation_required: true, available: true },
  { id: "visitor.revoke", domain: "visitors", confirmation_required: true, available: true },
  { id: "visitor.expire", domain: "visitors", confirmation_required: true, available: true },
  { id: "maintenance.assign", domain: "maintenance", confirmation_required: true, available: true },
  { id: "maintenance.complete", domain: "maintenance", confirmation_required: true, available: true },
  { id: "maintenance.cancel", domain: "maintenance", confirmation_required: true, available: true },
  { id: "maintenance.verify", domain: "maintenance", confirmation_required: true, available: true },
  { id: "maintenance.reopen", domain: "maintenance", confirmation_required: true, available: true },
  { id: "device.on", domain: "devices", confirmation_required: true, available: true },
  { id: "device.off", domain: "devices", confirmation_required: true, available: true },
  { id: "device.toggle", domain: "devices", confirmation_required: true, available: true },
  // Cross-Domain Operational Automation -- the one new domain action this
  // pass wires. NotificationService.sendToRole/sendToUser/sendToHome/
  // sendToEstate (src/services/NotificationService.ts) is a real, already
  // generic, already-used-everywhere primitive -- not new notification
  // logic, only a new registered entry point onto it.
  { id: "notification.notify", domain: "notifications", confirmation_required: true, available: true },
  // Cross-Domain Fabric Closure -- the three new adapters this pass wires.
  // Each extracts a real, facility-staff/automation-scoped core function
  // (createFacilityMaintenanceOrder, postCommunityAnnouncement,
  // createFacilityIncident) distinct from the resident/staff-facing
  // req/res-coupled controller endpoint it sits alongside, exactly the
  // "real, scoped follow-up" the previous unavailable reasons here
  // described rather than promised.
  { id: "maintenance.create", domain: "maintenance", confirmation_required: true, available: true },
  { id: "community.post_announcement", domain: "community", confirmation_required: true, available: true },
  { id: "security.create_incident", domain: "security", confirmation_required: true, available: true },
  { id: "community.approve", domain: "community", confirmation_required: true, available: false, reason: "Use the existing community moderation workflow." },
  { id: "community.reject", domain: "community", confirmation_required: true, available: false, reason: "Use the existing community moderation workflow." },
  { id: "service.assign", domain: "services", confirmation_required: true, available: false, reason: "Use the existing service workflow." },
  { id: "service.complete", domain: "services", confirmation_required: true, available: false, reason: "Use the existing service workflow." },
  { id: "wallet.approve", domain: "wallet", confirmation_required: true, available: false, reason: "Wallet approval remains restricted to the existing payment workflow." },
  { id: "wallet.cancel", domain: "wallet", confirmation_required: true, available: false, reason: "Wallet cancellation remains restricted to the existing payment workflow." },
];

export function getRegisteredExecutionAction(id: string) {
  return EXECUTION_REGISTRY.find((action) => action.id === id) || null;
}

function safeFailure(reason: string) {
  return { ok: false, status: "failed", reason };
}

function operationalRole(actor: AuthUser) {
  // "operator" here is the legacy UserRole alias (src/core/foundation/
  // permissions.ts LEGACY_ROLE_ALIASES) for maintenance_operator — the
  // real, current PlatformRole string ("maintenance_operator") was
  // missing from this list, which meant a genuine maintenance_operator
  // actor (e.g. Facility's own maintenance staff, per its dedicated
  // PATCH /facility/maintenance/:id route requiring support.assign)
  // could never pass this check despite having a real operational
  // role. Found via Shared Automation Runtime PR 2 verification.
  return ["super_admin", "ochiga_admin", "estate_admin", "facility_manager", "maintenance_operator", "security_operator", "admin", "manager", "security", "operator"].includes(String(actor.role || "").toLowerCase());
}

function inActorScope(actor: AuthUser, row: any) {
  if (actor.estate_id && row?.estate_id && String(actor.estate_id) !== String(row.estate_id)) return false;
  if (actor.home_id && row?.home_id && String(actor.home_id) !== String(row.home_id) && !operationalRole(actor)) return false;
  return true;
}

export async function executeRegisteredAction(input: { action_id: string; actor: AuthUser; entity_id?: string | null; command?: Record<string, unknown> | null; assignee?: string | null; source?: string; confirmed?: boolean }) {
  const action = getRegisteredExecutionAction(input.action_id);
  if (!action) return safeFailure("action_not_registered");
  if (!input.confirmed) return { ok: false, status: "confirmation_required", reason: "explicit_confirmation_required" };
  // notification.notify and the three "create a new entity" actions below
  // have no single existing target row to reference -- they either address
  // a role/user/home/estate, or create the entity_id that will exist only
  // after execution.
  const ENTITY_LESS_ACTIONS = ["notification.notify", "maintenance.create", "community.post_announcement", "security.create_incident"];
  if (!input.entity_id && !ENTITY_LESS_ACTIONS.includes(action.id)) return safeFailure("entity_required");
  if (["visitor.approve", "visitor.revoke", "visitor.expire"].includes(action.id)) {
    const { data: visitor, error } = await supabaseAdmin.from("visitor_access").select("*").eq("id", input.entity_id).maybeSingle();
    if (error || !visitor) return safeFailure("visitor_lookup_failed");
    if (!inActorScope(input.actor, visitor)) return { ok: false, status: "denied", reason: "scope_mismatch" };
    if (!operationalRole(input.actor) && ![visitor.created_by, visitor.resident_id].map(String).includes(String(input.actor.id))) return { ok: false, status: "denied", reason: "visitor_operation_not_permitted" };
    const status = action.id === "visitor.approve" ? "approved" : action.id === "visitor.expire" ? "expired" : "denied";
    // Wave 6 Slice 11 -- same fromAny sets facilityAutomationService.ts's
    // validatePrecondition already checks (non-atomically, before this
    // function's own separate unconditional write) for these exact three
    // actions: approve tolerates "active"/"pending"; expire/revoke require
    // "active". CAS makes that precondition atomic with the write instead
    // of a separate earlier read that a race could invalidate.
    const fromAny = action.id === "visitor.approve" ? ["active", "pending"] : ["active"];
    const outcome = await transitionVisitorAccessStatus(visitor.id, fromAny, status);
    if (outcome.code === "db_error") return { ok: false, status: "failed", reason: "visitor_access_update_failed" };
    if (outcome.code === "not_found") return safeFailure("visitor_lookup_failed");
    if (outcome.code === "conflict") return { ok: false, status: "conflict", reason: `conflicting_state: visitor is already ${outcome.currentStatus}` };
    const updated = outcome.row;
    // Side effects only for a real transition -- a repeat of an
    // already-applied decision is reported as executed (idempotent) but
    // must not re-publish a duplicate event.
    if (outcome.code === "applied") {
      void publishSourceIntelligenceEvent({ source: operationalRole(input.actor) ? "facility" : "consumer", surface: operationalRole(input.actor) ? "facility" : "consumer", event_type: `visitor_access.${status}`, category: "visitor", estate_id: updated.estate_id, home_id: updated.home_id, actor_id: input.actor.id, entity_type: "visitor_access", entity_id: updated.id, entity_label: updated.visitor_name || "Visitor", severity: status === "denied" ? "attention" : "info", title: `Visitor access ${status}`, summary: `${updated.visitor_name || "Visitor"} access is ${status}.`, payload: { status }, automation_origin: input.source === "automation" }, { source_table: "visitor_access", source_event_id: `${updated.id}:visitor_access.${status}` });
    }
    return { ok: true, status: "executed", result: updated };
  }
  if (action.id==="maintenance.verify"||action.id==="maintenance.reopen") {
    if(input.source==="automation")return {ok:false,status:"denied",reason:"resident_confirmation_required"};
    const {hasPermission}=await import("../core/foundation");
    if(!input.actor.estate_id||!input.actor.home_id||!hasPermission(input.actor,"support.read"))return {ok:false,status:"denied",reason:"maintenance_operation_not_permitted"};
    const expected=input.command?.expected_updated_at;
    if(typeof expected!=="string"||!expected)return {ok:false,status:"validation_required",reason:"maintenance_snapshot_required"};
    const {executeResidentMaintenanceReview}=await import("../controllers/maintenance.controller");
    try {
      const result=await executeResidentMaintenanceReview({userId:input.actor.id,estateId:String(input.actor.estate_id),homeId:String(input.actor.home_id),requestId:String(input.entity_id),decision:action.id==="maintenance.verify"?"resolved":"unresolved",feedback:input.command?.feedback,rating:input.command?.rating,expectedUpdatedAt:expected});
      if(result.httpStatus!==200)return {ok:false,status:result.httpStatus===409?"conflict":result.httpStatus===404?"denied":"failed",reason:result.body.error||"maintenance_review_failed"};
      return {ok:true,status:"executed",result:result.body};
    }catch{return safeFailure("maintenance_review_failed");}
  }
  if (["maintenance.complete", "maintenance.cancel", "maintenance.assign"].includes(action.id)) {
    const estateId=String(input.actor.estate_id||"");
    if(!estateId)return {ok:false,status:"denied",reason:"estate_context_required"};
    const {data:request,error}=await supabaseAdmin.from("maintenance_requests").select("*").eq("id",input.entity_id).eq("estate_id",estateId).maybeSingle();
    if(error||!request)return safeFailure("maintenance_lookup_failed");
    if(!inActorScope(input.actor,request))return {ok:false,status:"denied",reason:"scope_mismatch"};
    const {hasPermission}=await import("../core/foundation");
    const {hasActiveMaintenanceAuthority}=await import("../services/maintenanceAuthority");
    let staff=false;
    try { staff=hasPermission(input.actor,"support.assign")&&await hasActiveMaintenanceAuthority(estateId,input.actor.id); }
    catch { return safeFailure("maintenance_authority_unavailable"); }
    if(!staff){
      if(action.id!=="maintenance.cancel"||String(request.resident_id||"")!==String(input.actor.id)||!request.home_id||!hasPermission(input.actor,"support.read"))return {ok:false,status:"denied",reason:"maintenance_operation_not_permitted"};
      const home=await supabaseAdmin.from("home_memberships").select("id").eq("home_id",request.home_id).eq("user_id",input.actor.id).eq("status","active").maybeSingle();
      if(home.error||!home.data)return {ok:false,status:"denied",reason:"maintenance_operation_not_permitted"};
    }
    const status=action.id==="maintenance.assign"?"assigned":action.id==="maintenance.complete"?"completed":"cancelled";
    const assignee=String(input.assignee||(input.command as any)?.assignee||"").trim();
    const {verifiedMaintenanceAssignee}=await import("../controllers/maintenance.controller");
    if(action.id==="maintenance.assign"){
      if(!assignee)return {ok:false,status:"validation_required",reason:"assignee_required"};
      if(!await verifiedMaintenanceAssignee(estateId,assignee))return {ok:false,status:"validation_required",reason:"verified_assignee_required"};
    }
    if(request.status===status&&(status!=="assigned"||request.assigned_to===assignee))return {ok:true,status:"executed",result:request};
    if(["completed","resolved","verified","closed","cancelled","canceled"].includes(request.status))return {ok:false,status:"conflict",reason:"maintenance_terminal"};
    const now=new Date().toISOString();
    const patch:Record<string,unknown>={status,updated_at:now};
    if(status==="assigned"){patch.assigned_to=assignee;if(request.assigned_to!==assignee&&request.scheduled_at){patch.scheduled_at=null;patch.scheduled_end_at=null;patch.appointment_status="cancelled";}}
    if(status==="completed"){patch.completed_at=now;if(request.scheduled_at){patch.scheduled_at=null;patch.scheduled_end_at=null;patch.appointment_status="cancelled";}}
    if(status==="cancelled"){patch.cancelled_at=now;if(request.scheduled_at){patch.scheduled_at=null;patch.scheduled_end_at=null;patch.appointment_status="cancelled";}}
    const q=supabaseAdmin.from("maintenance_requests").update(patch).eq("id",request.id).eq("estate_id",estateId).eq("status",request.status);
    const {data:updated,error:updateError}=await (request.updated_at?q.eq("updated_at",request.updated_at):q.is("updated_at",null)).select("*").maybeSingle();
    if(updateError)return safeFailure("maintenance_update_failed");
    if(!updated)return {ok:false,status:"conflict",reason:"maintenance_changed"};
    const eventType="maintenance."+status;
    const {error:timelineError}=await supabaseAdmin.from("maintenance_request_timeline").insert({maintenance_request_id:request.id,estate_id:estateId,actor_id:input.actor.id,action:eventType.replace(".","_"),from_status:request.status,to_status:status,metadata:{assigned_to:updated.assigned_to||null,appointment_status:updated.appointment_status||null,retired_visit:status==="completed"&&request.scheduled_at?{scheduled_at:request.scheduled_at,scheduled_end_at:request.scheduled_end_at,appointment_status:request.appointment_status,reason:"work_completed"}:null}} as any);
    void publishSourceIntelligenceEvent({source:staff?"facility":"consumer",surface:staff?"facility":"consumer",event_type:eventType,category:"maintenance",estate_id:estateId,home_id:updated.home_id,actor_id:input.actor.id,entity_type:"maintenance_request",entity_id:updated.id,entity_label:updated.title||"Maintenance request",severity:"info",title:"Maintenance updated",summary:"Maintenance request is "+status+".",payload:{status,assigned_to:updated.assigned_to||null,appointment_status:updated.appointment_status||null},automation_origin:input.source==="automation",occurred_at:now},{source_table:"maintenance_requests",source_event_id:updated.id+":"+eventType+":"+now});
    return {ok:true,status:"executed",result:updated,timeline_recorded:!timelineError};
  }
  if (action.id === "maintenance.create") {
    if (!operationalRole(input.actor)) return { ok: false, status: "denied", reason: "maintenance_operation_not_permitted" };
    const estateId = input.actor.estate_id ? String(input.actor.estate_id) : null;
    if (!estateId) return safeFailure("estate_context_required");
    const {hasPermission}=await import("../core/foundation");
    const {hasActiveMaintenanceAuthority}=await import("../services/maintenanceAuthority");
    try {
      if(!hasPermission(input.actor,"support.assign")||!await hasActiveMaintenanceAuthority(estateId,input.actor.id))return {ok:false,status:"denied",reason:"maintenance_operation_not_permitted"};
    } catch { return safeFailure("maintenance_authority_unavailable"); }
    const command = (input.command || {}) as { title?: string; description?: string; priority?: string; category?: string; home_id?: string | null };
    const title = String(command.title || "").trim();
    if (!title) return safeFailure("maintenance_title_required");
    const homeId=command.home_id||input.actor.home_id||null;
    if(homeId){
      const {data:home,error}=await supabaseAdmin.from("homes").select("id").eq("id",homeId).eq("estate_id",estateId).maybeSingle();
      if(error)return safeFailure("maintenance_home_lookup_failed");
      if(!home)return {ok:false,status:"denied",reason:"scope_mismatch"};
    }
    const { createFacilityMaintenanceOrder } = await import("../controllers/maintenance.controller");
    const request = await createFacilityMaintenanceOrder({ estateId, homeId, title, description: command.description || null, priority: command.priority || "medium", category: command.category || null, actorId: input.actor.id, automationOrigin: input.source === "automation" });
    return { ok: true, status: "executed", result: request };
  }
  if (action.id === "community.post_announcement") {
    if (!operationalRole(input.actor)) return { ok: false, status: "denied", reason: "community_operation_not_permitted" };
    const estateId = input.actor.estate_id ? String(input.actor.estate_id) : null;
    if (!estateId) return safeFailure("estate_context_required");
    const command = (input.command || {}) as { title?: string; body?: string };
    const title = String(command.title || "").trim();
    if (!title) return safeFailure("announcement_title_required");
    const { postCommunityAnnouncement } = await import("../controllers/communityController");
    const post = await postCommunityAnnouncement({ estateId, actorId: input.actor.id, title, body: String(command.body || ""), notifyEstate: true, automationOrigin: input.source === "automation" });
    return { ok: true, status: "executed", result: post };
  }
  if (action.id === "security.create_incident") {
    if (!operationalRole(input.actor)) return { ok: false, status: "denied", reason: "security_operation_not_permitted" };
    const estateId = input.actor.estate_id ? String(input.actor.estate_id) : null;
    if (!estateId) return safeFailure("estate_context_required");
    const command = (input.command || {}) as { title?: string; description?: string; severity?: string; incident_type?: string; home_id?: string | null };
    const title = String(command.title || "").trim();
    if (!title) return safeFailure("incident_title_required");
    const { createFacilityIncident } = await import("../services/platformGapService");
    const incident = await createFacilityIncident({ estateId, homeId: command.home_id || input.actor.home_id || null, title, description: command.description || null, severity: command.severity || "medium", incidentType: command.incident_type || "operational", actorId: input.actor.id, automationOrigin: input.source === "automation" });
    return { ok: true, status: "executed", result: incident };
  }
  if (action.id === "notification.notify") {
    const command = (input.command || {}) as { target?: string; target_value?: string; title?: string; message?: string; notification_type?: string };
    const target = String(command.target || "").toLowerCase();
    const title = String(command.title || "").trim();
    const message = String(command.message || "").trim();
    if (!title || !message) return safeFailure("notification_title_and_message_required");
    const estateId = input.actor.estate_id ? String(input.actor.estate_id) : null;
    if (!estateId) return safeFailure("estate_context_required");
    if (!operationalRole(input.actor)) return { ok: false, status: "denied", reason: "notification_operation_not_permitted" };
    const NOTIFICATION_TYPES = ["visitor", "maintenance", "device", "room", "home", "estate", "community", "message", "security", "intelligence", "wallet", "system"];
    const notificationType = (NOTIFICATION_TYPES.includes(String(command.notification_type)) ? command.notification_type : "system") as any;
    const { NotificationService } = await import("../services/NotificationService");
    let sendError: any = null;
    if (target === "role") {
      const role = String(command.target_value || "").trim().toLowerCase();
      if (!role) return safeFailure("notification_role_required");
      ({ error: sendError } = await NotificationService.sendToRole(estateId, role, { title, message, type: notificationType }));
    } else if (target === "estate") {
      ({ error: sendError } = await NotificationService.sendToEstate(estateId, { title, message, type: notificationType }));
    } else if (target === "user") {
      const userId = String(command.target_value || "").trim();
      if (!userId) return safeFailure("notification_user_required");
      const { data: membership } = await supabaseAdmin.from("estate_memberships").select("user_id").eq("estate_id", estateId).eq("user_id", userId).eq("status", "active").maybeSingle();
      if (!membership) return { ok: false, status: "denied", reason: "scope_mismatch" };
      ({ error: sendError } = await NotificationService.sendToUser(userId, { title, message, type: notificationType }));
    } else if (target === "home") {
      const homeId = String(command.target_value || "").trim();
      if (!homeId) return safeFailure("notification_home_required");
      const { data: home } = await supabaseAdmin.from("homes").select("id, estate_id").eq("id", homeId).maybeSingle();
      if (!home || String(home.estate_id) !== estateId) return { ok: false, status: "denied", reason: "scope_mismatch" };
      ({ error: sendError } = await NotificationService.sendToHome(homeId, { title, message, type: notificationType }));
    } else {
      return safeFailure("notification_target_invalid");
    }
    if (sendError) return safeFailure("notification_send_failed");
    void publishSourceIntelligenceEvent({ source: "facility", surface: "facility", event_type: "notification.sent", category: "notification", estate_id: estateId, home_id: target === "home" ? String(command.target_value) : null, actor_id: input.actor.id, entity_type: "notification", entity_id: null, entity_label: title, severity: "info", title, summary: message, payload: { target, target_value: command.target_value || null }, automation_origin: input.source === "automation" }, { source_table: "notifications", source_event_id: `notify:${input.actor.id}:${estateId}:${target}:${command.target_value || ""}` });
    return { ok: true, status: "executed", result: { target, target_value: command.target_value || null, title, message } };
  }
  if (!action.available) return { ok: false, status: "validation_required", reason: action.reason || "action_not_available" };
  if (!input.command) return safeFailure("command_required");
  try {
    // Wave 5 Slice 1 -- canonical capability authority for Facility
    // Automation's only physical-device actions (device.on/off/toggle,
    // the sole ids that fall through to this block -- every other
    // registered action id is handled by an earlier branch above, or is
    // available: false and already rejected by the check above).
    //
    // Automation policy (resolveAutomationPolicy) answers "may this
    // automation mode run"; human approval (actorMayActOnAction) answers
    // "did a human approve this proposed operation"; neither is capability
    // authority ("is this physical capability allowed right now"). An
    // approved, confirmed automation must still be denied if
    // devices.power.control is disabled before this line executes.
    //
    // Resolve the real device first -- the same resolveVisibleDevice call
    // executeDeviceCommandForActor's own resolveCommandTarget makes again
    // internally below, so this introduces no new restriction: today's
    // device.* actions already only succeed when that same resolution
    // succeeds. Scope for the authority decision is derived from this
    // real, resolved device (never trusted from the action payload),
    // matching the exact pattern every prior Wave 4B slice already
    // established. The existing actor already passed into
    // executeRegisteredAction() is reused as-is -- no synthetic actor is
    // introduced or resolved here; that actor's own provenance
    // (systemActor()/role: facility_manager for the dormant auto_allowed
    // path) is deliberately left to Wave 5 Slice 2.
    const { resolveVisibleDevice } = await import("../services/deviceRuntimeService");
    const device = await resolveVisibleDevice(input.actor, String(input.entity_id));
    if (!device) return safeFailure("device_not_found");
    const { authorizeDeviceCommand } = await import("../oyi-core/actions/DeviceCommandAuthority");
    const authority = authorizeDeviceCommand({
      actor: input.actor,
      commandSource: "facility",
      estateId: (device as any).estate_id || input.actor.estate_id || null,
      homeId: (device as any).home_id || input.actor.home_id || null,
      roomId: (device as any).room_id || null,
    });
    if (!authority.allowed) return { ok: false, status: "denied", reason: authority.reason || "capability_denied" };
    // Load the legacy command boundary only for a confirmed, now-authorized device action.
    const { executeDeviceCommandForActor } = await import("../controllers/deviceCommandController");
    const result = await executeDeviceCommandForActor({ actor: input.actor, deviceId: String(input.entity_id), command: input.command as Record<string, any>, source: (input.source || "app") as any });
    return { ok: Boolean(result?.ok), status: result?.status || "failed", result };
  } catch (error: any) {
    return safeFailure("execution_failed");
  }
}
