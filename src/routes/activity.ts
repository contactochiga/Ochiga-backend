import express from "express";
import { requireAuth } from "../middleware/auth";
import { resolveRequestContext } from "../middleware/contextResolver";
import { supabaseAdmin } from "../supabase/supabaseClient";
import { withNotificationRouting } from "../services/notifications/notificationRoutingService";
import { summarizeDeviceRuntime } from "../services/deviceRuntimeSessionsService";
import { canConsumerViewDevice } from "../services/deviceProjectionService";
import { isTechnicalDeviceHiddenFromResidents } from "../services/deviceInventoryVisibility";

type ActivityCategory =
  | "device"
  | "visitor"
  | "message"
  | "community"
  | "maintenance"
  | "wallet"
  | "service"
  | "security"
  | "invite"
  | "scene"
  | "automation"
  | "system"
  | "profile"
  | "watch";

type ActivitySeverity = "info" | "success" | "attention" | "warning" | "critical";

type ActivityAction = {
  kind: string;
  route: string;
  href: string;
  entity_id: string | null;
  label: string;
};

type ActivityEvent = {
  id: string;
  source: string;
  type: string;
  title: string;
  summary: string;
  description: string;
  occurred_at: string;
  severity: ActivitySeverity;
  category: ActivityCategory;
  actor: Record<string, any> | null;
  target: Record<string, any> | null;
  estate_id: string | null;
  home_id: string | null;
  user_id: string | null;
  label?: string;
  thumbnail_url?: string | null;
  action?: ActivityAction | null;
  metadata: Record<string, any>;
};

type SourceResult = { rows: any[]; available: boolean; reason: string | null };

const router = express.Router();
const DAY_MS = 24 * 60 * 60 * 1000;

function iso(value: any) {
  const date = value ? new Date(value) : new Date();
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

function cleanText(value: any, fallback: string) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  return text || fallback;
}

function firstString(...values: any[]) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}

function objectValue(value: any): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function categoryFrom(value: any): ActivityCategory {
  const text = String(value || "").toLowerCase();
  if (/watch/.test(text)) return "watch";
  if (/invite|invitation|membership|access updated|home member/.test(text)) return "invite";
  if (/profile|verification|avatar/.test(text)) return "profile";
  if (/automation/.test(text)) return "automation";
  if (/scene/.test(text)) return "scene";
  if (/message|thread|chat|inbox|dm/.test(text)) return "message";
  if (/visitor|gate|guest/.test(text)) return "visitor";
  if (/device|light|switch|climate|ac|sensor|camera|door|sync|tuya|edge/.test(text)) return "device";
  if (/maintenance|support|repair|ticket/.test(text)) return "maintenance";
  if (/service_charge|service request|service payment|utility service/.test(text)) return "service";
  if (/wallet|payment|billing|fund|transaction|dues/.test(text)) return "wallet";
  if (/community|notice|announcement|comment|post|reaction/.test(text)) return "community";
  if (/security|alert|incident|alarm|motion|lockdown|emergency/.test(text)) return "security";
  return "system";
}

function severityFrom(value: any): ActivitySeverity {
  const text = String(value || "").toLowerCase();
  if (/critical|failed|denied|error|leak|alarm|lockdown|emergency|rejected/.test(text)) return "critical";
  if (/warning|overdue|expired|offline|unavailable|cancelled/.test(text)) return "warning";
  if (/pending|attention|waiting|open|new|requested|created|invited/.test(text)) return "attention";
  if (/success|executed|resolved|read|active|approved|accepted|completed|paid|online|synced/.test(text)) return "success";
  return "info";
}

function action(route: string, label: string, kind: string, entityId?: string | null): ActivityAction {
  return { kind, route, href: route, entity_id: entityId || null, label };
}

function baseEvent(input: Omit<ActivityEvent, "description" | "metadata"> & { metadata?: Record<string, any>; summary?: string }) : ActivityEvent {
  const summary = cleanText(input.summary, "Home activity");
  return {
    ...input,
    summary,
    description: summary,
    estate_id: input.estate_id || null,
    home_id: input.home_id || null,
    user_id: input.user_id || null,
    actor: input.actor || null,
    target: input.target || null,
    action: input.action || null,
    metadata: objectValue(input.metadata),
  };
}

function notificationAction(row: any, category: ActivityCategory) {
  const routing = withNotificationRouting(row).routing;
  const target = routing.target;
  if (target) {
    const id = target.target_id || null;
    const routeByTarget: Record<string, string> = {
      visitor: id ? `/visitors?visitorId=${encodeURIComponent(id)}` : "/visitors",
      maintenance: id ? `/maintenance?requestId=${encodeURIComponent(id)}` : "/maintenance",
      device: id ? `/devices?deviceId=${encodeURIComponent(id)}` : "/devices",
      wallet: id ? `/wallet?transactionId=${encodeURIComponent(id)}` : "/wallet",
      service: id ? `/services?serviceId=${encodeURIComponent(id)}` : "/services",
      community: id ? `/community?postId=${encodeURIComponent(id)}` : "/community",
      message: id ? `/messages?threadId=${encodeURIComponent(id)}` : "/messages",
      incident: id ? `/security?incidentId=${encodeURIComponent(id)}` : "/security",
      camera: "/security",
      infrastructure: "/security",
    };
    const route = routeByTarget[target.target_type];
    if (route) return action(route, "Open source", target.target_type, id);
  }
  const payload = objectValue(row?.payload);
  const typeText = `${row?.type || ""} ${row?.title || ""} ${row?.message || ""} ${payload?.kind || ""}`.toLowerCase();
  const entityId = firstString(row?.entity_id, payload?.entity_id, payload?.id);

  const inviteId = firstString(payload.invite_id, payload.inviteId, payload.invitation_id, entityId && /invite|invitation/.test(typeText) ? entityId : "");
  const postId = firstString(payload.post_id, payload.postId, payload.community_post_id, entityId && /community|post|announcement|notice/.test(typeText) ? entityId : "");
  const commentId = firstString(payload.comment_id, payload.commentId);
  const threadId = firstString(payload.thread_id, payload.threadId, payload.conversation_id, payload.message_thread_id, entityId && /message|thread|chat|inbox/.test(typeText) ? entityId : "");
  const visitorId = firstString(payload.visitor_id, payload.visitorId, payload.guest_id, entityId && /visitor|guest|gate|access/.test(typeText) ? entityId : "");
  const maintenanceId = firstString(payload.request_id, payload.requestId, payload.maintenance_id, payload.maintenanceId, payload.ticket_id, payload.ticketId, entityId && /maintenance|repair|support/.test(typeText) ? entityId : "");
  const transactionId = firstString(payload.transaction_id, payload.transactionId, payload.wallet_transaction_id, entityId && /wallet|payment|transaction/.test(typeText) ? entityId : "");
  const serviceId = firstString(payload.service_id, payload.serviceId, entityId && /service/.test(typeText) ? entityId : "");
  const deviceId = firstString(payload.device_id, payload.deviceId, entityId && /device|light|switch|climate|sensor/.test(typeText) ? entityId : "");
  const roomId = firstString(payload.room_id, payload.roomId, payload.space_id, payload.spaceId, entityId && /room|space/.test(typeText) ? entityId : "");
  const sceneId = firstString(payload.scene_id, payload.sceneId, entityId && /scene/.test(typeText) ? entityId : "");
  const automationId = firstString(payload.automation_id, payload.automationId, entityId && /automation/.test(typeText) ? entityId : "");
  const incidentId = firstString(payload.incident_id, payload.incidentId, payload.security_incident_id, entityId && /security|incident|alert|emergency/.test(typeText) ? entityId : "");

  if (inviteId) return action(`/invites?inviteId=${encodeURIComponent(inviteId)}`, "Open invite", "invite", inviteId);
  if (postId) return action(`/community?postId=${encodeURIComponent(postId)}${commentId ? `&commentId=${encodeURIComponent(commentId)}` : ""}`, commentId ? "Open thread" : "Open post", commentId ? "community_comment" : "community_post", postId);
  if (threadId) return action(`/messages?threadId=${encodeURIComponent(threadId)}`, "Open thread", "message", threadId);
  if (visitorId) return action(`/visitors?visitorId=${encodeURIComponent(visitorId)}`, "Open visitor", "visitor", visitorId);
  if (maintenanceId) return action(`/maintenance?requestId=${encodeURIComponent(maintenanceId)}`, "Open request", "maintenance", maintenanceId);
  if (transactionId) return action(`/wallet?transactionId=${encodeURIComponent(transactionId)}`, "Open transaction", "wallet", transactionId);
  if (serviceId) return action(`/services?serviceId=${encodeURIComponent(serviceId)}`, "Open service", "service", serviceId);
  if (deviceId && !/heartbeat|sync completed|telemetry|turned on|turned off|command.executed/.test(typeText)) return action(`/devices?deviceId=${encodeURIComponent(deviceId)}`, "Open device", "device", deviceId);
  if (roomId) return action(`/spaces?roomId=${encodeURIComponent(roomId)}`, "Open space", "space", roomId);
  if (sceneId && !/executed/.test(typeText)) return action(`/scenes?sceneId=${encodeURIComponent(sceneId)}`, "Open scene", "scene", sceneId);
  if (automationId) return action(`/scenes?tab=automations&automationId=${encodeURIComponent(automationId)}`, "Open automation", "automation", automationId);
  if (incidentId || category === "security") return action(`/security${incidentId ? `?incidentId=${encodeURIComponent(incidentId)}` : ""}`, "Open security", "security", incidentId || null);
  return null;
}

async function safeSelect(table: string, build: (q: any) => any): Promise<SourceResult> {
  try {
    const query = build(supabaseAdmin.from(table));
    const { data, error } = await query;
    if (error) return { rows: [], available: false, reason: error.message };
    return { rows: data || [], available: true, reason: null };
  } catch (err: any) {
    return { rows: [], available: false, reason: err?.message || "source_unavailable" };
  }
}

function notificationEvent(row: any): ActivityEvent {
  const payload = objectValue(row?.payload);
  const category = categoryFrom(`${row?.type || ""} ${row?.title || ""} ${row?.message || ""} ${payload?.kind || ""}`);
  return baseEvent({
    id: `notification:${row.id}`,
    source: "notifications",
    type: cleanText(row?.type, "notification"),
    category,
    severity: severityFrom(`${row?.type || ""} ${row?.status || ""} ${row?.title || ""}`),
    title: cleanText(row?.title, "Home update"),
    summary: cleanText(row?.message, "Oyi activity"),
    occurred_at: iso(row?.created_at),
    estate_id: firstString(row?.estate_id, payload.estate_id) || null,
    home_id: firstString(row?.home_id, payload.home_id) || null,
    user_id: firstString(row?.user_id) || null,
    actor: null,
    target: firstString(row?.entity_id, payload.entity_id) ? { id: firstString(row?.entity_id, payload.entity_id) } : null,
    label: cleanText(row?.type, category),
    thumbnail_url: typeof payload.thumbnail_url === "string" ? payload.thumbnail_url : null,
    action: notificationAction(row, category),
    metadata: { payload, routing: withNotificationRouting(row).routing },
  });
}

function visitorEvent(row: any, source = "visitor_access"): ActivityEvent {
  const name = cleanText(row?.visitor_name || row?.name || row?.full_name || row?.guest_name, "Visitor");
  const status = cleanText(row?.status, "updated").replace(/_/g, " ");
  return baseEvent({
    id: `${source}:${row.id}`,
    source,
    type: `visitor.${cleanText(row?.status, "updated")}`,
    category: "visitor",
    severity: severityFrom(status),
    title: `${name} ${status}`,
    summary: cleanText(row?.purpose || row?.visit_reason, "Visitor access activity"),
    occurred_at: iso(row?.updated_at || row?.created_at),
    estate_id: firstString(row?.estate_id) || null,
    home_id: firstString(row?.home_id) || null,
    user_id: firstString(row?.resident_id, row?.created_by, row?.user_id) || null,
    actor: { name },
    target: row?.id ? { id: String(row.id), type: "visitor" } : null,
    label: "People",
    thumbnail_url: null,
    action: row?.id ? action(`/visitors?visitorId=${encodeURIComponent(String(row.id))}`, "Open visitor", "visitor", String(row.id)) : null,
  });
}

function maintenanceEvent(row: any): ActivityEvent {
  const status = cleanText(row?.status, "open").replace(/_/g, " ");
  return baseEvent({
    id: `maintenance:${row.id}`,
    source: "maintenance_requests",
    type: `maintenance.${cleanText(row?.status, "updated")}`,
    category: "maintenance",
    severity: severityFrom(`${row?.priority || ""} ${status}`),
    title: cleanText(row?.title, "Maintenance request"),
    summary: cleanText(row?.description || status, "Service update"),
    occurred_at: iso(row?.updated_at || row?.created_at),
    estate_id: firstString(row?.estate_id) || null,
    home_id: firstString(row?.home_id) || null,
    user_id: firstString(row?.user_id, row?.resident_id, row?.created_by) || null,
    actor: null,
    target: row?.id ? { id: String(row.id), type: "maintenance" } : null,
    label: "Service",
    action: row?.id ? action(`/maintenance?requestId=${encodeURIComponent(String(row.id))}`, "Open request", "maintenance", String(row.id)) : null,
  });
}

function commandLedgerEvent(row: any): ActivityEvent {
  const status = cleanText(row?.execution_status, "recorded");
  return baseEvent({
    id: `command:${row.id}`,
    source: "ai_execution_ledger",
    type: `system.command.${status}`,
    category: "system",
    severity: severityFrom(status),
    title: cleanText(row?.result_summary || row?.tool_id, "Oyi command"),
    summary: cleanText(row?.prompt_excerpt, cleanText(status, "Command update")),
    occurred_at: iso(row?.executed_at || row?.requested_at),
    estate_id: firstString(row?.estate_id) || null,
    home_id: firstString(row?.home_id) || null,
    user_id: firstString(row?.actor_user_id) || null,
    actor: firstString(row?.actor_user_id) ? { id: String(row.actor_user_id) } : null,
    target: row?.tool_id ? { type: "command", id: String(row.tool_id) } : null,
    label: "Oyi",
  });
}

function walletEvent(row: any): ActivityEvent {
  const meta = objectValue(row?.metadata);
  const type = cleanText(row?.type || row?.direction, "wallet").replace(/_/g, " ");
  const status = cleanText(row?.status, "recorded");
  const amount = Number(row?.amount || 0);
  const serviceTitle = cleanText(meta?.receipt?.title || meta?.service_title, "");
  const isService = String(meta?.source || "").toLowerCase() === "services_api" || Boolean(meta?.service_key || serviceTitle);
  return baseEvent({
    id: `${isService ? "service_payment" : "wallet"}:${row.id}`,
    source: isService ? "service_payments" : "wallet_transactions",
    type: isService ? `service.payment.${status}` : `wallet.${status}`,
    category: isService ? "service" : "wallet",
    severity: severityFrom(status),
    title: isService ? `${serviceTitle || "Service payment"} ${status}` : `${type} ${status}`,
    summary: amount ? `NGN ${amount.toLocaleString("en-NG")}` : isService ? "Service payment activity" : "Wallet activity",
    occurred_at: iso(row?.created_at),
    estate_id: firstString(meta?.estate_id) || null,
    home_id: firstString(meta?.home_id) || null,
    user_id: firstString(row?.user_id, meta?.userId, meta?.user_id) || null,
    actor: null,
    target: row?.id ? { id: String(row.id), type: isService ? "service_payment" : "wallet_transaction" } : null,
    label: isService ? "Services" : "Wallet",
    action: row?.id
      ? action(isService ? `/services?paymentId=${encodeURIComponent(String(row.id))}` : `/wallet?transactionId=${encodeURIComponent(String(row.id))}`, isService ? "Open service" : "Open transaction", isService ? "service" : "wallet", String(row.id))
      : null,
    metadata: { reference: row?.reference || null, service_key: meta?.service_key || null },
  });
}

function communityEvent(row: any): ActivityEvent {
  const categoryText = `${row?.category || ""} ${row?.type || ""} ${row?.title || ""} ${row?.status || ""}`;
  const media = Array.isArray(row?.media) ? row.media : [];
  const firstMedia = media.find((item: any) => typeof item?.url === "string" && item.url);
  const isComment = Boolean(row?.post_id || row?.comment_id || row?.body && !row?.title && row?.post_id !== undefined);
  const postId = firstString(row?.post_id, row?.community_post_id, row?.id && !isComment ? row.id : "");
  const commentId = isComment ? firstString(row?.id, row?.comment_id) : "";
  return baseEvent({
    id: `${isComment ? "community_comment" : "community"}:${row.id}`,
    source: isComment ? "community_comments" : "community_posts",
    type: isComment ? "community.comment" : "community.post",
    category: "community",
    severity: severityFrom(categoryText),
    title: isComment ? "New community comment" : cleanText(row?.title, "Community update"),
    summary: cleanText(row?.body || row?.content || row?.summary, "Estate community update"),
    occurred_at: iso(row?.updated_at || row?.created_at),
    estate_id: firstString(row?.estate_id) || null,
    home_id: firstString(row?.home_id) || null,
    user_id: firstString(row?.author_id, row?.user_id, row?.created_by) || null,
    actor: firstString(row?.author_name, row?.resident_name) ? { name: firstString(row?.author_name, row?.resident_name) } : null,
    target: postId ? { id: postId, type: "community_post", comment_id: commentId || null } : null,
    label: cleanText(row?.category, isComment ? "Comment" : "Community"),
    thumbnail_url: firstMedia?.url || null,
    action: postId ? action(`/community?postId=${encodeURIComponent(postId)}${commentId ? `&commentId=${encodeURIComponent(commentId)}` : ""}`, isComment ? "Open thread" : "Open post", isComment ? "community_comment" : "community_post", postId) : null,
  });
}

function messageEvent(row: any): ActivityEvent {
  const senderId = firstString(row?.sender_id);
  return baseEvent({
    id: `message:${row.id}`,
    source: "dm_messages",
    type: "message.created",
    category: "message",
    severity: "attention",
    title: senderId === firstString(row?.current_user_id) ? "Message sent" : "New message",
    summary: cleanText(row?.body, "Message update"),
    occurred_at: iso(row?.created_at),
    estate_id: firstString(row?.estate_id) || null,
    home_id: firstString(row?.home_id) || null,
    user_id: senderId || null,
    actor: senderId ? { id: senderId } : null,
    target: row?.thread_id ? { id: String(row.thread_id), type: "message_thread" } : null,
    label: "Messages",
    action: row?.thread_id ? action(`/messages?threadId=${encodeURIComponent(String(row.thread_id))}`, "Open thread", "message", String(row.thread_id)) : null,
  });
}

function inviteEvent(row: any): ActivityEvent {
  const status = cleanText(row?.status, "pending");
  return baseEvent({
    id: `invite:${row.id}`,
    source: "invites",
    type: `invite.${status}`,
    category: "invite",
    severity: severityFrom(status),
    title: status === "pending" ? "Home invite received" : `Invite ${status}`,
    summary: cleanText(row?.role, "Home access invitation"),
    occurred_at: iso(row?.claimed_at || row?.updated_at || row?.created_at),
    estate_id: firstString(row?.estate_id) || null,
    home_id: firstString(row?.home_id) || null,
    user_id: firstString(row?.claimed_by) || null,
    actor: null,
    target: row?.id ? { id: String(row.id), type: "invite" } : null,
    label: "Access",
    action: row?.id && status === "pending" ? action(`/invites?inviteId=${encodeURIComponent(String(row.id))}`, "Open invite", "invite", String(row.id)) : null,
  });
}

function membershipEvent(row: any, source: "home_memberships" | "estate_memberships"): ActivityEvent {
  const status = cleanText(row?.status, "updated");
  const label = source === "home_memberships" ? "Home access" : "Estate access";
  return baseEvent({
    id: `${source}:${row.id || `${row.user_id}:${row.home_id || row.estate_id}`}:${row.updated_at || row.created_at || ""}`,
    source,
    type: `${source === "home_memberships" ? "home" : "estate"}.access.${status}`,
    category: "invite",
    severity: severityFrom(status),
    title: `${label} ${status}`,
    summary: cleanText(row?.role, "Access updated"),
    occurred_at: iso(row?.updated_at || row?.created_at),
    estate_id: firstString(row?.estate_id) || null,
    home_id: firstString(row?.home_id) || null,
    user_id: firstString(row?.user_id) || null,
    actor: null,
    target: row?.home_id ? { id: String(row.home_id), type: "home" } : row?.estate_id ? { id: String(row.estate_id), type: "estate" } : null,
    label: "Access",
  });
}

function sceneEvent(row: any, kind: "scene" | "automation"): ActivityEvent {
  const enabled = row?.enabled === false ? "paused" : "active";
  return baseEvent({
    id: `${kind}:${row.id}:${row.updated_at || row.created_at || ""}`,
    source: kind === "scene" ? "consumer_scenes" : "consumer_automations",
    type: `${kind}.${enabled}`,
    category: kind,
    severity: severityFrom(enabled),
    title: cleanText(row?.name, kind === "scene" ? "Scene" : "Automation"),
    summary: cleanText(row?.description || row?.mood || enabled, kind === "scene" ? "Scene update" : "Automation update"),
    occurred_at: iso(row?.updated_at || row?.created_at),
    estate_id: firstString(row?.estate_id) || null,
    home_id: firstString(row?.home_id) || null,
    user_id: firstString(row?.created_by) || null,
    actor: firstString(row?.created_by) ? { id: String(row.created_by) } : null,
    target: row?.id ? { id: String(row.id), type: kind } : null,
    label: kind === "scene" ? "Scenes" : "Automations",
    action: row?.id ? action(kind === "scene" ? `/scenes?sceneId=${encodeURIComponent(String(row.id))}` : `/scenes?tab=automations&automationId=${encodeURIComponent(String(row.id))}`, kind === "scene" ? "Open scene" : "Open automation", kind, String(row.id)) : null,
  });
}

function incidentEvent(row: any, source = "incidents"): ActivityEvent {
  return baseEvent({
    id: `${source}:${row.id}`,
    source,
    type: `security.${cleanText(row?.status, "incident")}`,
    category: "security",
    severity: severityFrom(`${row?.severity || ""} ${row?.status || ""}`),
    title: cleanText(row?.title || row?.incident_type || row?.type, "Security event"),
    summary: cleanText(row?.description || row?.status, "Incident update"),
    occurred_at: iso(row?.updated_at || row?.created_at),
    estate_id: firstString(row?.estate_id) || null,
    home_id: firstString(row?.home_id) || null,
    user_id: firstString(row?.reported_by, row?.created_by, row?.assigned_to) || null,
    actor: null,
    target: row?.id ? { id: String(row.id), type: "incident" } : null,
    label: "Security",
    action: row?.id ? action(`/security?incidentId=${encodeURIComponent(String(row.id))}`, "Open security", "security", String(row.id)) : action("/security", "Open security", "security", null),
  });
}

function auditEvent(row: any): ActivityEvent | null {
  const actionText = cleanText(row?.action, "audit.recorded");
  const resourceType = cleanText(row?.resource_type, "system");
  const category = categoryFrom(`${actionText} ${resourceType}`);
  if (!["device", "scene", "automation", "invite", "profile", "watch", "system"].includes(category)) return null;
  const resourceId = firstString(row?.resource_id);
  const isInformationalDevice = category === "device" && /command\.executed|status|heartbeat/.test(actionText.toLowerCase());
  const route = category === "device" && resourceId && !isInformationalDevice ? `/devices?deviceId=${encodeURIComponent(resourceId)}`
    : category === "scene" && resourceId ? `/scenes?sceneId=${encodeURIComponent(resourceId)}`
    : category === "automation" && resourceId ? `/scenes?tab=automations&automationId=${encodeURIComponent(resourceId)}`
    : category === "profile" ? "/profile"
    : "";
  return baseEvent({
    id: `audit:${row.id}`,
    source: "audit_events",
    type: actionText,
    category,
    severity: severityFrom(`${row?.status || ""} ${actionText}`),
    title: cleanText(row?.metadata?.title || actionText.replace(/[._]/g, " "), "Activity recorded"),
    summary: cleanText(row?.metadata?.summary || row?.status, "System activity"),
    occurred_at: iso(row?.created_at || row?.timestamp),
    estate_id: firstString(row?.estate_id) || null,
    home_id: firstString(row?.home_id) || null,
    user_id: firstString(row?.actor_id) || null,
    actor: firstString(row?.actor_id) ? { id: String(row.actor_id), role: row?.actor_role || null } : null,
    target: resourceId ? { id: resourceId, type: resourceType } : null,
    label: category === "system" ? "System" : cleanText(resourceType, category),
    action: route ? action(route, category === "profile" ? "Open profile" : "Open", category, resourceId || null) : null,
    metadata: objectValue(row?.metadata),
  });
}

function deviceStateEvent(row: any, device: any): ActivityEvent {
  const status = objectValue(row?.status);
  const command = objectValue(status.last_command || status);
  const controlSource = firstString(status.control_source, status.source, status.event_source, status.origin, command.source);
  const value =
    typeof command.switch === "boolean" ? command.switch :
    typeof command.power === "boolean" ? command.power :
    typeof command.on === "boolean" ? command.on :
    undefined;
  const stateText = typeof value === "boolean" ? (value ? "turned on" : "turned off") : "updated";
  const name = cleanText(device?.name, "Device");
  return baseEvent({
    id: `device_state:${row.device_id}:${row.last_seen || row.updated_at || row.created_at || ""}`,
    source: "device_states",
    type: "device.status.updated",
    category: "device",
    severity: severityFrom(status.online === false ? "warning" : "info"),
    title: status.online === false ? `${name} is offline` : `${name} ${stateText}`,
    summary: cleanText(device?.room_name || device?.category || device?.type, "Device state changed"),
    occurred_at: iso(row?.last_seen || row?.updated_at || row?.created_at),
    estate_id: firstString(device?.estate_id) || null,
    home_id: firstString(device?.home_id) || null,
    user_id: null,
    actor: null,
    target: row?.device_id ? { id: String(row.device_id), type: "device", name: firstString(device?.name) || null } : null,
    label: cleanText(device?.category || device?.type, "Device"),
    metadata: {
      device_id: row?.device_id ? String(row.device_id) : null,
      device_name: firstString(device?.name) || null,
      home_id: firstString(device?.home_id) || null,
      room_id: firstString(device?.room_id) || null,
      source: controlSource || null,
      event_type: "device.status.updated",
      new_state: status,
    },
  });
}

const DEVICE_TRANSITION_LABELS: Record<string, [string, ActivitySeverity]> = {
  "device.online": ["is back online", "success"],
  "device.offline": ["is offline", "warning"],
  "device.power.on": ["turned on", "info"],
  "device.power.off": ["turned off", "info"],
  "device.physical_switch.detected": ["changed state", "info"],
  "device.command.executed": ["responded to a command", "success"],
  "device.command.failed": ["did not respond", "critical"],
  "device.health.degraded": ["needs attention", "warning"],
  "device.provider.authorization_required": ["requires reconnection", "warning"],
};

export function deviceTransitionEvent(row: any, device: any): ActivityEvent | null {
  const eventType = firstString(row?.event_type);
  const presentation = Object.prototype.hasOwnProperty.call(DEVICE_TRANSITION_LABELS, eventType) ? DEVICE_TRANSITION_LABELS[eventType] : null;
  if (!presentation || !device || !row?.id || String(row.device_id) !== String(device.id)) return null;
  if (!row.home_id || String(row.home_id) !== String(device.home_id)) return null;
  if (String(row.estate_id || "") !== String(device.estate_id || "")) return null;
  if (!row.occurred_at || !Number.isFinite(Date.parse(row.occurred_at))) return null;
  const previous = objectValue(row.previous_state);
  const next = objectValue(row.new_state);
  // An explicit unchanged connectivity observation is not a transition.
  if ((eventType === "device.online" || eventType === "device.offline") && typeof previous.online === "boolean" && previous.online === next.online) return null;
  const name = firstString(device.name) || "Device";
  const id = String(device.id);
  const source = firstString(row.source);
  const metadata = objectValue(row.metadata);
  return baseEvent({
    id: `device_event:${row.id}`,
    source: "device_events",
    type: eventType,
    category: "device",
    severity: presentation[1],
    title: `${name} ${presentation[0]}`,
    summary: eventType === "device.physical_switch.detected" ? "Possible manual control" : cleanText(device.category || device.type, "Device activity"),
    occurred_at: iso(row.occurred_at),
    estate_id: firstString(device.estate_id) || null,
    home_id: firstString(device.home_id) || null,
    user_id: null,
    actor: null,
    target: { id, type: "device", name },
    label: cleanText(device.category || device.type, "Device"),
    action: action(`/devices?deviceId=${encodeURIComponent(id)}`, "Open device", "device", id),
    metadata: {
      device_id: id, device_name: name, room_id: firstString(device.room_id) || null,
      event_type: eventType, source, observed_source: source,
      confidence_level: firstString(row.confidence_level) || "unknown",
      provider_event_id: firstString(row.provider_event_id) || null,
      primary_state: metadata.primary_state,
      health_status: metadata.health_status,
    },
  });
}

function runtimeEvent(row: any, device: any): ActivityEvent {
  const name = cleanText(device?.name, "Device");
  const duration = Number(row?.duration_seconds || 0);
  const mins = Math.max(1, Math.round(duration / 60));
  const open = !row?.ended_at;
  return baseEvent({
    id: `device_runtime:${row.id}`,
    source: "device_runtime_sessions",
    type: open ? "device.runtime.active" : "device.runtime.completed",
    category: "device",
    severity: "info",
    title: open ? `${name} is still active` : `${name} was active for ${mins} min`,
    summary: open ? "Runtime session is currently open." : `Runtime session completed after ${mins} minute${mins === 1 ? "" : "s"}.`,
    occurred_at: iso(row?.ended_at || row?.started_at),
    estate_id: firstString(row?.estate_id) || null,
    home_id: firstString(row?.home_id) || null,
    user_id: null,
    actor: null,
    target: row?.device_id ? { id: String(row.device_id), type: "device", name: firstString(device?.name) || null } : null,
    label: "Runtime",
    action: row?.device_id ? action(`/devices?deviceId=${encodeURIComponent(String(row.device_id))}`, "Open device", "device", String(row.device_id)) : null,
    metadata: { device_id: row?.device_id ? String(row.device_id) : null, device_name: firstString(device?.name) || null, source: row?.source || null, duration_seconds: duration, started_at: row?.started_at || null, ended_at: row?.ended_at || null },
  });
}

function sourceMap(sources: Record<string, SourceResult>) {
  return Object.fromEntries(Object.entries(sources).map(([key, value]) => [key, { available: value.available, reason: value.reason }]));
}

export function reconcileHistoricalDeviceEvent(event: ActivityEvent, devices: Map<string, any>, homeId: string): ActivityEvent | null {
  if (event.category !== "device" || !["notifications", "audit_events"].includes(event.source)) return event;
  if (event.home_id && event.home_id !== homeId) return null;
  const metadata = objectValue(event.metadata);
  const payload = objectValue(metadata.payload);
  const routing = objectValue(objectValue(metadata.routing).target);
  const candidates = [metadata.device_id, payload.device_id, payload.deviceId, event.target?.id, event.action?.kind === "device" ? event.action.entity_id : null, routing.target_type === "device" ? routing.target_id : null].map(value => firstString(value)).filter(Boolean);
  const device = candidates.map(id => devices.get(id)).find(Boolean);
  const routine = /heartbeat|telemetry|provider[._ ]sync|status[._ ]updated/i.test(event.type);
  if (routine && ["info", "success"].includes(event.severity)) return null;
  if (!device || String(device.home_id) !== homeId || (event.estate_id && String(device.estate_id) !== event.estate_id)) {
    // Keep user-addressed alerts without inventing a device identity or destination.
    if (event.source === "notifications" && ["warning", "critical", "attention"].includes(event.severity)) return { ...event, action: null, target: null, metadata: {} };
    return null;
  }
  const id = String(device.id);
  const name = firstString(device.name) || "Device";
  const transition = Object.prototype.hasOwnProperty.call(DEVICE_TRANSITION_LABELS, event.type) ? DEVICE_TRANSITION_LABELS[event.type] : null;
  return {
    ...event,
    title: transition ? `${name} ${transition[0]}` : event.title,
    target: { id, type: "device", name },
    label: cleanText(device.category || device.type, "Device"),
    action: action(`/devices?deviceId=${encodeURIComponent(id)}`, "Open device", "device", id),
    metadata: { ...metadata, device_id: id, device_name: name },
  };
}

function uniqueEvents(events: ActivityEvent[]) {
  const seen = new Set<string>();
  const canonical = new Set(events.filter(event => event.source === "device_events").map(event => {
    const meta = objectValue(event.metadata);
    return firstString(meta.provider_event_id) ? JSON.stringify([event.target?.id, event.type, meta.provider_event_id]) : "";
  }).filter(Boolean));
  return events.filter((event) => {
    if (seen.has(event.id)) return false;
    seen.add(event.id);
    const meta = objectValue(event.metadata);
    const payload = objectValue(meta.payload);
    const providerId = firstString(meta.provider_event_id, payload.provider_event_id);
    if (event.source !== "device_events" && event.category === "device" && ["info", "success"].includes(event.severity) && providerId && canonical.has(JSON.stringify([event.target?.id, event.type, providerId]))) return false;
    return true;
  });
}

async function buildActivity(req: express.Request) {
  const user = req.user!;
  const userId = String(user.id);
  const userEmail = String(user.email || "").trim().toLowerCase();
  const estateId = req.oisContext?.estate_id ? String(req.oisContext.estate_id) : user.estate_id ? String(user.estate_id) : "";
  const homeId = req.oisContext?.home_id ? String(req.oisContext.home_id) : user.home_id ? String(user.home_id) : "";
  const sinceIso = new Date(Date.now() - 30 * DAY_MS).toISOString();

  const [notifications, legacyVisitors, visitorAccess, maintenance, commandLedger, wallets, incidents, facilityIncidents, community, devices, messageMemberships, invites, homeMemberships, estateMemberships, scenes, automations, audits] = await Promise.all([
    safeSelect("notifications", (q) => {
      let next = q.select("*").eq("user_id", userId).order("created_at", { ascending: false }).limit(60);
      if (estateId) next = next.or(`estate_id.is.null,estate_id.eq.${estateId}`);
      next = homeId ? next.or(`home_id.is.null,home_id.eq.${homeId}`) : next.is("home_id", null);
      return next;
    }),
    safeSelect("visitors", (q) => {
      let next = q.select("id,visitor_name,name,full_name,purpose,status,created_at,updated_at,estate_id,home_id,resident_id,created_by,user_id").or(`created_by.eq.${userId},resident_id.eq.${userId},user_id.eq.${userId}`).order("created_at", { ascending: false }).limit(20);
      if (estateId) next = next.eq("estate_id", estateId);
      if (homeId) next = next.eq("home_id", homeId);
      return next;
    }),
    safeSelect("visitor_access", (q) => {
      let next = q.select("*").or(`created_by.eq.${userId},resident_id.eq.${userId},user_id.eq.${userId}`).order("created_at", { ascending: false }).limit(30);
      if (estateId) next = next.eq("estate_id", estateId);
      if (homeId) next = next.eq("home_id", homeId);
      return next;
    }),
    safeSelect("maintenance_requests", (q) => {
      let next = q.select("*").or(`user_id.eq.${userId},resident_id.eq.${userId},created_by.eq.${userId}`).order("created_at", { ascending: false }).limit(30);
      if (estateId) next = next.eq("estate_id", estateId);
      if (homeId) next = next.eq("home_id", homeId);
      return next;
    }),
    safeSelect("ai_execution_ledger", (q) => {
      let next = q.select("*").eq("actor_user_id", userId).order("requested_at", { ascending: false }).limit(20);
      if (estateId) next = next.eq("estate_id", estateId);
      if (homeId) next = next.eq("home_id", homeId);
      return next;
    }),
    safeSelect("wallets", (q) => {
      let next = q.select("id,user_id,home_id,estate_id").eq("user_id", userId).limit(10);
      if (estateId) next = next.eq("estate_id", estateId);
      next = homeId ? next.eq("home_id", homeId) : next.is("home_id", null);
      return next;
    }),
    estateId ? safeSelect("incidents", (q) => q.select("*").eq("estate_id", estateId).order("created_at", { ascending: false }).limit(20)) : Promise.resolve({ rows: [], available: true, reason: null }),
    estateId ? safeSelect("facility_incidents", (q) => q.select("*").eq("estate_id", estateId).order("created_at", { ascending: false }).limit(20)) : Promise.resolve({ rows: [], available: true, reason: null }),
    estateId ? safeSelect("community_posts", (q) => q.select("*").eq("estate_id", estateId).neq("status", "deleted").order("created_at", { ascending: false }).limit(30)) : Promise.resolve({ rows: [], available: true, reason: null }),
    // Programme 4 Phase L — room_name is not a real column on devices (it's
    // derived elsewhere, e.g. deviceEvidence.ts joins room_id against a
    // separately-loaded rooms map). This select previously always errored
    // on the nonexistent column, so safeSelect caught it and the entire
    // devices section of the activity feed was silently empty for every
    // user. room_name references below already degrade safely via `||`
    // fallback to category/type, so no other change is needed.
    safeSelect("devices", (q) => {
      let next = q.select("*").limit(100);
      if (estateId) next = next.eq("estate_id", estateId);
      if (homeId) next = next.eq("home_id", homeId);
      return next;
    }),
    safeSelect("dm_thread_members", (q) => {
      let next = q.select("thread_id,last_read_at,home_id,estate_id").eq("user_id", userId).eq("is_active", true).limit(200);
      if (estateId) next = next.or(`estate_id.is.null,estate_id.eq.${estateId}`);
      next = homeId ? next.or(`home_id.is.null,home_id.eq.${homeId}`) : next.is("home_id", null);
      return next;
    }),
    userEmail ? safeSelect("invites", (q) => q.select("*").eq("invited_email", userEmail).order("created_at", { ascending: false }).limit(20)) : Promise.resolve({ rows: [], available: true, reason: null }),
    safeSelect("home_memberships", (q) => q.select("*").eq("user_id", userId).order("updated_at", { ascending: false, nullsFirst: false }).limit(20)),
    safeSelect("estate_memberships", (q) => q.select("*").eq("user_id", userId).order("updated_at", { ascending: false, nullsFirst: false }).limit(20)),
    safeSelect("consumer_scenes", (q) => {
      let next = q.select("*").order("updated_at", { ascending: false, nullsFirst: false }).limit(20);
      if (estateId) next = next.eq("estate_id", estateId);
      if (homeId) next = next.eq("home_id", homeId);
      return next;
    }),
    safeSelect("consumer_automations", (q) => {
      let next = q.select("*").order("updated_at", { ascending: false, nullsFirst: false }).limit(20);
      if (estateId) next = next.eq("estate_id", estateId);
      if (homeId) next = next.eq("home_id", homeId);
      return next;
    }),
    safeSelect("audit_events", (q) => {
      let next = q.select("*").gte("created_at", sinceIso).order("created_at", { ascending: false }).limit(50);
      if (estateId) next = next.eq("estate_id", estateId);
      return next;
    }),
  ]);

  const communityPostIds = community.rows.map((row) => String(row.id)).filter(Boolean);
  const communityComments = communityPostIds.length
    ? await safeSelect("community_comments", (q) => q.select("*").in("post_id", communityPostIds).order("created_at", { ascending: false }).limit(30))
    : { rows: [], available: community.available, reason: community.reason };

  const walletIds = wallets.rows.map((row: any) => String(row.id)).filter(Boolean);
  const walletTransactions = walletIds.length
    ? await safeSelect("wallet_transactions", (q) => q.select("*").in("wallet_id", walletIds).order("created_at", { ascending: false }).limit(40))
    : { rows: [], available: wallets.available, reason: wallets.reason };

  const threadIds = messageMemberships.rows.map((row: any) => String(row.thread_id)).filter(Boolean);
  const messages = threadIds.length
    ? await safeSelect("dm_messages", (q) => q.select("id,thread_id,body,sender_id,created_at,is_hidden,estate_id,home_id").in("thread_id", threadIds).eq("is_hidden", false).order("created_at", { ascending: false }).limit(30))
    : { rows: [], available: messageMemberships.available, reason: messageMemberships.reason };

  const visibleDevices = homeId ? devices.rows.filter((device: any) => canConsumerViewDevice(device, user, homeId) && !isTechnicalDeviceHiddenFromResidents(device)) : [];
  const deviceMap = new Map(visibleDevices.map((device: any) => [String(device.id), device]));
  const deviceIds = visibleDevices.map((device: any) => String(device.id)).filter(Boolean);
  const deviceStates = deviceIds.length
    ? await safeSelect("device_states", (q) => q.select("device_id,status,last_seen,updated_at,created_at").in("device_id", deviceIds).order("last_seen", { ascending: false }).limit(30))
    : { rows: [], available: devices.available, reason: devices.reason };
  const deviceTransitions = deviceIds.length
    ? await safeSelect("device_events", (q) => {
        let next = q.select("id,device_id,estate_id,home_id,room_id,event_type,previous_state,new_state,source,confidence_level,occurred_at,metadata,provider_event_id").in("device_id", deviceIds).eq("home_id", homeId).in("event_type", Object.keys(DEVICE_TRANSITION_LABELS)).gte("occurred_at", sinceIso).order("occurred_at", { ascending: false }).limit(80);
        if (estateId) next = next.eq("estate_id", estateId);
        return next;
      })
    : { rows: [], available: devices.available, reason: devices.reason };
  const runtimeSessions = deviceIds.length
    ? await safeSelect("device_runtime_sessions", (q) => q.select("*").in("device_id", deviceIds).gte("started_at", sinceIso).order("started_at", { ascending: false }).limit(30))
    : { rows: [], available: devices.available, reason: devices.reason };

  const auditEvents = (audits.rows.map(auditEvent).filter(Boolean) as ActivityEvent[]).filter((event) => {
    if (event.category !== "device") return true;
    if (event.home_id && event.home_id !== homeId) return false;
    // Keep failures and security-relevant records; suppress only explicit routine audit events.
    return !(/heartbeat|telemetry|provider[._ ]sync|status[._ ]updated/i.test(event.type) && event.severity === "info");
  });
  const events = uniqueEvents([
    ...notifications.rows.map(notificationEvent),
    ...visitorAccess.rows.map((row: any) => visitorEvent(row, "visitor_access")),
    ...legacyVisitors.rows.map((row: any) => visitorEvent(row, "visitors")),
    ...maintenance.rows.map(maintenanceEvent),
    ...messages.rows.map((row: any) => messageEvent({ ...row, current_user_id: userId })),
    ...commandLedger.rows.map(commandLedgerEvent),
    ...walletTransactions.rows.map(walletEvent),
    ...incidents.rows.map((row: any) => incidentEvent(row, "incidents")),
    ...facilityIncidents.rows.map((row: any) => incidentEvent(row, "facility_incidents")),
    ...community.rows.map(communityEvent),
    ...communityComments.rows.map(communityEvent),
    ...invites.rows.map(inviteEvent),
    ...homeMemberships.rows.map((row: any) => membershipEvent(row, "home_memberships")),
    ...estateMemberships.rows.map((row: any) => membershipEvent(row, "estate_memberships")),
    ...scenes.rows.map((row: any) => sceneEvent(row, "scene")),
    ...automations.rows.map((row: any) => sceneEvent(row, "automation")),
    ...deviceTransitions.rows.map((row: any) => deviceTransitionEvent(row, deviceMap.get(String(row.device_id)))).filter((event): event is ActivityEvent => event !== null),
    // Offline snapshots remain visible as a fallback only when transition history is unavailable.
    ...(!deviceTransitions.available ? deviceStates.rows.filter((row: any) => objectValue(row.status).online === false).map((row: any) => deviceStateEvent(row, deviceMap.get(String(row.device_id)) || {})) : []),
    ...runtimeSessions.rows.map((row: any) => runtimeEvent(row, deviceMap.get(String(row.device_id)) || {})),
    ...auditEvents,
  ].map(event => reconcileHistoricalDeviceEvent(event, deviceMap, homeId)).filter((event): event is ActivityEvent => event !== null))
    .sort((a, b) => new Date(b.occurred_at).getTime() - new Date(a.occurred_at).getTime())
    .slice(0, 80);

  const summary = {
    events: events.length,
    total_events: events.length,
    alerts: events.filter((event) => event.category === "security" || event.severity === "critical" || event.severity === "warning").length,
    visitors: events.filter((event) => event.category === "visitor").length,
    actions: events.filter((event) => Boolean(event.action)).length,
    unread: notifications.rows.filter((row: any) => !row?.read_at && !/read|seen|ack/.test(String(row?.status || "").toLowerCase())).length,
    critical: events.filter((event) => event.severity === "critical").length,
    attention: events.filter((event) => event.severity === "attention" || event.severity === "warning").length,
  };

  const sources = sourceMap({
    notifications,
    visitor_access: visitorAccess,
    visitors: legacyVisitors,
    maintenance_requests: maintenance,
    messages,
    dm_thread_members: messageMemberships,
    ai_execution_ledger: commandLedger,
    wallets,
    wallet_transactions: walletTransactions,
    incidents,
    facility_incidents: facilityIncidents,
    community_posts: community,
    community_comments: communityComments,
    invites,
    home_memberships: homeMemberships,
    estate_memberships: estateMemberships,
    consumer_scenes: scenes,
    consumer_automations: automations,
    devices,
    device_states: deviceStates,
    device_events: deviceTransitions,
    device_runtime_sessions: runtimeSessions,
    audit_events: audits,
  });

  return { summary, events, sources, generated_at: new Date().toISOString() };
}

router.get("/feed", requireAuth, resolveRequestContext, async (req, res) => {
  try {
    const data = await buildActivity(req);
    res.json({ items: data.events, summary: data.summary, generated_at: data.generated_at });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "Failed to load activity feed" });
  }
});

router.get("/summary", requireAuth, resolveRequestContext, async (req, res) => {
  try {
    const data = await buildActivity(req);
    res.json({ summary: data.summary, generated_at: data.generated_at });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "Failed to load activity summary" });
  }
});

router.get("/runtime-summary", requireAuth, resolveRequestContext, async (req, res) => {
  try {
    const user = req.user!;
    const homeId = req.oisContext?.home_id ? String(req.oisContext.home_id) : user.home_id ? String(user.home_id) : String(req.query.home_id || "");
    if (!homeId) return res.json({ range: String(req.query.range || "today"), total_seconds: 0, activations: 0, open_sessions: 0, sessions: [] });
    const runtime = await summarizeDeviceRuntime({ homeId, range: String(req.query.range || "today") });
    res.json(runtime);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "Failed to load runtime summary" });
  }
});

router.get("/awareness", requireAuth, resolveRequestContext, async (req, res) => {
  try {
    const data = await buildActivity(req);
    const events = data.events || [];
    const candidates = [
      ...events.filter((event) => event.category === "security" || event.severity === "critical").map((event) => ({ priority: 100, headline: "Security requires attention.", context: event.title, destination: event.action?.href || "/activity?filter=attention", source: event.source })),
      ...events.filter((event) => event.category === "visitor" && event.severity !== "info").map((event) => ({ priority: 90, headline: "Visitor update available.", context: event.title, destination: event.action?.href || "/visitors", source: event.source })),
      ...events.filter((event) => event.category === "maintenance" && ["attention", "warning", "critical"].includes(event.severity)).map((event) => ({ priority: 80, headline: "Maintenance requires attention.", context: event.title, destination: event.action?.href || "/maintenance", source: event.source })),
      ...events.filter((event) => event.category === "service" || event.category === "wallet").map((event) => ({ priority: 70, headline: "Service update available.", context: event.title, destination: event.action?.href || "/services", source: event.source })),
      ...events.filter((event) => event.category === "device" && ["warning", "critical"].includes(event.severity)).map((event) => ({ priority: 60, headline: "Device needs attention.", context: event.title, destination: event.action?.href || "/devices", source: event.source })),
      ...events.filter((event) => event.category === "community" && event.severity !== "info").map((event) => ({ priority: 50, headline: "Community update available.", context: event.title, destination: event.action?.href || "/community", source: event.source })),
    ].sort((a, b) => b.priority - a.priority).slice(0, 8);
    const items = candidates.length ? candidates : [{ priority: 10, headline: "Home is operating normally.", context: "No action required.", destination: "/activity", source: "activity" }];
    res.json({ items, generated_at: data.generated_at });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "Failed to load awareness" });
  }
});

router.get("/sources", requireAuth, resolveRequestContext, async (req, res) => {
  try {
    const data = await buildActivity(req);
    res.json({ sources: data.sources, generated_at: data.generated_at });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "Failed to load activity sources" });
  }
});

export default router;
