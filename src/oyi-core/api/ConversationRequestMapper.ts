import { normalizeSettingsWorkspace } from "../context/settingsWorkspace";
import type { AuthUser } from "../../middleware/auth";
import type { OisContext } from "../../types/oisContext";
import type { CanonicalConversationRequest } from "../contracts/canonicalConversation";

export function mapOyiRouteBodyToConversationRequest(body: any, oisContext: OisContext | null | undefined, mode: "chat" | "runtime"): CanonicalConversationRequest {
  const context = mode === "runtime"
    ? { ...(body?.request?.context || {}), ...(body?.context || {}), ...(oisContext || {}) }
    : { ...(body?.context || {}), ...(oisContext || {}) };
  const settingsWorkspace = normalizeSettingsWorkspace(oisContext?.surface, context as Record<string, any>);
  const conversationContext = { ...((context as any).conversation_context || {}) };
  delete conversationContext.settings_workspace;
  if (settingsWorkspace) conversationContext.settings_workspace = settingsWorkspace;
  (context as any).conversation_context = conversationContext;
  const activeWorkflow = (context as any)?.active_workflow || (context as any)?.pending_workflow || {};
  return {
    ...(body || {}),
    message: String(mode === "runtime" ? body?.request?.query || body?.message || body?.prompt || "" : body?.message || body?.prompt || "").trim(),
    surface: oisContext?.surface as any,
    estate_id: oisContext?.estate_id || null,
    home_id: oisContext?.home_id || null,
    module: oisContext?.module || body?.module || null,
    thread_id: body?.thread_id || body?.request?.thread_id || null,
    workflow_id: body?.workflow_id || body?.request?.workflow_id || activeWorkflow?.workflow_id || (context as any)?.workflow_id || null,
    context,
    target: body?.target || body?.request?.target || oisContext?.target || null,
  };
}

export function actorTraceMetadata(actor: AuthUser | null) {
  return { actor_id: actor?.id || null, actor_role: actor?.role || null };
}
