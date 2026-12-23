import { isVisitorObjectType, isExplicitVisitorList, parseVisitorReadTarget } from "../domains/visitors/visitorReadTarget";
import { hasVisitorHomeAuthority, ownsVisitorPass, visitorCard } from "../../services/visitorLifecycle";
import {readExactMaintenanceCard} from "../domains/maintenance/maintenanceCardHydration";
import { buildFacilityEventRulePauseCapability, FacilityEventRulePauseAdapter, facilityEventRulePauseKey, facilityEventRulePauseName } from "../capabilities/FacilityEventRulePauseCapability";
import { facilityAutomationInventoryIntent } from "../interpretation/facilityAutomationInventoryIntent";
import { facilityAutomationApprovalsIntent } from "../interpretation/facilityAutomationApprovalsIntent";
import { facilityOperationalReportIntent } from "../interpretation/facilityOperationalReportIntent";
import { buildFacilityOccupancyCapability } from "../capabilities/FacilityOccupancyCapability";
import { utilityTelemetryUnavailable } from "../interpretation/utilityTelemetryIntent";
import { factsFromEvidence } from "../capabilities/ReadCapabilityModules";
import { isMaintenanceNamedRead, isMaintenanceLifecycleFollowUp, maintenanceContextSubject, resolveMaintenanceContextSubject } from "../domains/maintenance/maintenanceTargetResolver";
import { visitorCreateKey, visitorApprovalKey, buildConsumerVisitorCreateCapability, buildConsumerVisitorApprovalCapability, ConsumerVisitorCreateAdapter, visitorCreateSummary, visitorApprovalSummary, visitorDecisionLabel, continueVisitorClarification } from "../capabilities/ConsumerVisitorCreateCapability";
import { buildDeviceFollowUpAnswer } from "../presentation/deviceFollowUpAnswer";
import { isConfirmationText } from "../interpretation/confirmationText";
import type { ConversationProgressEvent } from "../presentation/conversationProgress";
import { deviceApprovalExpression, deviceOutcomeExpression, governedOutcomeExpression } from "../presentation/conversationalExpression";
import { settingsWorkspaceGuidance } from "../context/settingsWorkspace";
import type { CanonicalConversationRequestContext, ConversationRunResult } from "../contracts/conversation";
import type { CanonicalTruth, ConversationBuilderKey } from "../contracts/canonicalConversation";
import type { DomainResult } from "../contracts/domainResult";
import type { ResolvedTurn } from "../contracts/resolvedTurn";
import { parseSemanticFrame } from "../interpretation/SemanticFrameParser";
import { consumerTimedPowerRequest, parseDailyNamedPower, parseDailyRoomLighting } from "../../services/consumerAutomationProposal";
import { applyConsumerStatusQuestion } from "../interpretation/consumerStatusQuestions";
import { supabaseAdmin } from "../../supabase/supabaseClient";
import type { CanonicalIntent, IntelligenceRequestContract, OperationClass, ScopeMode } from "../interpretation/conversationIntentRouting";
import { ConversationTracer } from "../observability/ConversationTracer";
import { incrementCanonicalConversationOutcome } from "../observability/ConversationMetrics";
import { capabilityRegistry } from "../capabilities/CapabilityRegistry";
import { recordConversationTrace } from "../observability/conversationTraceRecorder";
import { capabilityService } from "../capabilities/CapabilityService";
import { buildCapabilityAdvertisingResult } from "../capabilities/CapabilityAdvertisingPresentation";
import { capabilityDomainResultToConversationResponse } from "../capabilities/CapabilityResponseAdapter";
import { buildDeviceActionCapabilities, continueDeviceActionWorkflow } from "../capabilities/DeviceActionCapabilityModules";
import { buildPhaseBReadCapabilities, resultPresentation } from "../capabilities/ReadCapabilityModules";
import { buildFacilityAssetInventoryCapability } from "../capabilities/FacilityAssetInventoryCapability";
import { buildFacilityUnreadNotificationsCapability, isFacilityUnreadNotificationRead } from "../capabilities/FacilityUnreadNotificationsCapability";
import { buildCombinedUnreadCountsCapability } from "../capabilities/CombinedUnreadCountsCapability";
import { buildOfficeInternalReadCapabilities, buildPublicCorporateReadCapabilities, taskBatchContextSlot, officeSnapshot } from "../capabilities/OfficeCorporateCapabilityModules";
import { buildOfficeActionCapabilities } from "../capabilities/OfficeActionCapabilityModules";
import type { CapabilityContext, CapabilityModule } from "../contracts/capability";
import { persistCanonicalConversationTurn } from "../persistence/canonicalConversationPersistence";
import { resolveTurnAuthority } from "./TurnAuthorityResolver";
import { assertNoUnverifiedGenericSuccess } from "../presentation/FallbackFirewall";
import { logger } from "../../observability/logger";
import { actionService, workflowService } from "../workflows/defaultWorkflowActionServices";
import { appointmentCapabilityKey, buildMaintenanceAppointmentCapability, MaintenanceAppointmentAdapter, continueMaintenanceClarification } from "../capabilities/MaintenanceAppointmentCapability";
import { messageSendKey, buildMessageSendCapability, MessageSendAdapter } from "../capabilities/MessageSendCapability";
import { communityPublishKey, buildCommunityPublishCapability, CommunityPublishAdapter, communityPublishSummary, communityInteractionLabel } from "../capabilities/CommunityPublishCapability";
import { continueAutomationClarification, automationLifecycleCapabilityKey, buildConsumerAutomationLifecycleCapability, ConsumerAutomationLifecycleAdapter } from "../capabilities/ConsumerAutomationLifecycleCapability";
import { sceneLifecycleKey, buildConsumerSceneLifecycleCapability, ConsumerSceneLifecycleAdapter } from "../capabilities/ConsumerSceneLifecycleCapability";
import { notificationAckKey, buildNotificationAckCapability, NotificationAckAdapter } from "../capabilities/NotificationAckCapability";
import { DeviceConversationActionAdapter } from "../domains/devices/deviceActionAdapter";
import type { OyiWorkflow } from "../contracts/workflow";
import { assertClaimDoesNotPromoteUnavailable, type CanonicalClaimState, type CanonicalResponseClaim } from "../contracts/evidence";
import type { OyiEvidence } from "../contracts/evidence";
import type { IntelligenceFact } from "../contracts/canonicalConversation";
import { evidenceEnvelope } from "../evidence/EvidenceEnvelope";
import { parseFollowUpIntent, resolveFollowUpReference, resolveFilterFollowUp, prioritizeResultSet, hasFailedRun, parseDomainSwitchIntent, clarificationCandidatesFromRefs, type FollowUpIntent } from "../interpretation/followUpResolver";
import { consumerResultSetFresh, loadThreadResultSetContext, loadThreadResultSetsContext, narrowedResultSetContext, filteredResultSetContext, prioritizedResultSetContext, type ResultSetContext } from "../context/resultSetContext";
import { isOfficeResultSetDomain, officeFactFromRef, officeFollowUpAnswer } from "../context/officeResultSetReference";
import { hydrateCanonicalTarget } from "../runtime/canonicalTargetHydrationRegistry";
import { buildExplainAnswer, buildStatusCheckAnswer, buildFieldAnswer } from "../domains/explainAnswer";
import { objectStateLine } from "../presentation/objectFallbackPresentation";
import { buildUtilitySpendingComparisonAnswer } from "../domains/utilities/utilityConversationAnswers";
import {
  resolveOfficeConversationContinuity,
  populatedOfficeContextSlot,
  isOfficeRecordDomain,
  hasExplicitDomainSwitchSignal,
  buildOfficeActiveContext,
  buildOfficeDomainOnlyActiveContext,
} from "../context/officeConversationContext";
import {
  loadPendingOfficeActionProposal,
  loadConfirmedOfficeActionProposal,
  isOfficeConfirmationText,
  isOfficeCancellationText,
  proposalPublicView,
  parseTaskRevisionIntent,
  parseTaskMutationIntent,
  parseMeetingMutationIntent,
  parseSupportMutationIntent,
  parseAutomationMutationIntent,
  parsePortfolioMutationIntent,
  parsePartnershipMutationIntent,
  mergeTaskRevisionIntoProposal,
} from "../context/officeActionProposal";
import { buildLastVerifiedOfficeAction } from "../context/officeAutomationSuggestion";
import type { GovernedActionProposal } from "../../contracts/governedAction";
import {
  loadPendingCommunicationPointer,
  buildPendingCommunicationPointer,
} from "../context/communicationProposal";
import { loadDraftCommunication, buildDraftCommunicationPointer } from "../context/communicationDraft";
import { communicationRuntime } from "../../services/communicationRuntime/CommunicationRuntime";
import { listApprovedWhatsAppTemplates } from "../../services/communicationRuntime/adapters/WhatsAppAdapter";
import type { CommunicationRequest, CommunicationRecord, CommunicationRecipient } from "../../contracts/communication";
import {
  parseCommunicationSendIntent,
  resolveCommunicationRecipientTokenHint,
  isCommunicationHistoryQuery,
  isRepliedTodayQuery,
  parseCallStatusQuery,
  isCallsTodayQuery,
  parseChannelReuseIntent,
  parseCommunicationRevisionIntent,
  parseDraftRequestIntent,
  isDraftSendTrigger,
  shortenDraftBody,
  parsePersonLookupIntent,
  isPersonLookupToken,
  isPronounToken,
  parseReplyOrThreadQuery,
} from "../interpretation/communicationIntentParser";
import {
  loadPersonContext,
  buildPersonContext,
  loadPendingRecipientDisambiguation,
  buildPendingRecipientDisambiguation,
  matchDisambiguationReply,
  type PendingRecipientDisambiguation,
} from "../context/personContext";
import { resolveRecipientByQuery } from "../../services/recipientResolutionService";
import type { ResolvedRecipient } from "../../contracts/recipientResolution";
import { randomUUID } from "crypto";
import { goalRuntime } from "../../services/goalRuntime/GoalRuntime";
import { GOAL_DUE_STATUSES, GOAL_TERMINAL_STATUSES, type GoalRecord, type GoalPlanStep, type GoalTargetEntities } from "../../contracts/goal";
import {
  parseGoalCreationIntent,
  resolveGoalDeadline,
  parseGoalQueryIntent,
  parseGoalControlIntent,
  isGoalListQuery,
  isNoReplyGoalsQuery,
  type GoalCreationIntent,
  type StagedChannelStep,
} from "../interpretation/goalIntentParser";
import { loadPendingGoalPointer, buildPendingGoalPointer } from "../context/goalProposal";

let registered = false;
import { buildPlanStudioCapability, normalizePlanReviewContext } from "../capabilities/PlanStudioCapability";
import { buildAutomationSuggestionCapability } from "../capabilities/AutomationSuggestionCapability";

function boolFlag(name: string, fallback = true) {
  const value = process.env[name];
  if (value === undefined) return fallback;
  return !/^(0|false|off|disabled)$/i.test(String(value));
}

export function ensureRegistered() {
  if (registered) return;
  capabilityRegistry.register(buildPlanStudioCapability());
  capabilityRegistry.register(buildAutomationSuggestionCapability());
  capabilityRegistry.register(buildConsumerAutomationLifecycleCapability());
  capabilityRegistry.register(buildFacilityEventRulePauseCapability());
  capabilityRegistry.register(buildConsumerSceneLifecycleCapability());
  capabilityRegistry.register(buildConsumerVisitorCreateCapability());
  capabilityRegistry.register(buildConsumerVisitorApprovalCapability());
  capabilityRegistry.register(buildMemoryRecallCapability());
  capabilityRegistry.register(buildCommunityPublishCapability());
  for (const capability of buildPhaseBReadCapabilities()) capabilityRegistry.register(capability);
  capabilityRegistry.register(buildCombinedUnreadCountsCapability());
  capabilityRegistry.register(buildFacilityUnreadNotificationsCapability());
  capabilityRegistry.register(buildFacilityOccupancyCapability());
  capabilityRegistry.register(buildFacilityAssetInventoryCapability());
  for (const capability of buildDeviceActionCapabilities()) capabilityRegistry.register(capability);
  capabilityRegistry.register(buildMaintenanceAppointmentCapability());
  capabilityRegistry.register(buildNotificationAckCapability());
  capabilityRegistry.register(buildMessageSendCapability());

  for (const capability of buildOfficeInternalReadCapabilities()) capabilityRegistry.register(capability);
  for (const capability of buildOfficeActionCapabilities()) capabilityRegistry.register(capability);
  for (const capability of buildPublicCorporateReadCapabilities()) capabilityRegistry.register(capability);
  registered = true;
}

function scopeModeFor(turn: ResolvedTurn): ScopeMode {
  if (turn.target?.canonical_id) return "exact_target";
  if (turn.scope.room_id) return "room_scope";
  if (turn.scope.home_id) return "home_scope";
  if (turn.scope.building_id) return "building_scope";
  if (turn.scope.estate_id) return "estate_scope";
  return "global_scope";
}

function temporalScopeFor(turn: ResolvedTurn): IntelligenceRequestContract["temporal_scope"] {
  const mode = turn.temporal_scope?.mode;
  if (mode === "history") return { mode: "historical", from: turn.temporal_scope?.from || null, to: turn.temporal_scope?.to || null };
  if (mode === "today" || mode === "yesterday" || mode === "recent") {
    return { mode, from: turn.temporal_scope?.from || null, to: turn.temporal_scope?.to || null };
  }
  if (mode === "current_month") return { mode: "custom", from: turn.temporal_scope?.from || null, to: turn.temporal_scope?.to || null };
  if (mode === "range") return { mode: "custom", from: turn.temporal_scope?.from || null, to: turn.temporal_scope?.to || null };
  return { mode: "current", from: null, to: null };
}

function intentForCapability(capability: CapabilityModule, turn: ResolvedTurn): CanonicalIntent {
  if (capability.key === "global.capabilities.read") return "capability";
  if (capability.key === "devices.availability.read") return "device_availability_inventory";
  if (capability.key === "devices.activity.read") return "activity_history";
  if (capability.key === "devices.failures.read") return "failure_history";
  if (capability.key === "devices.diagnosis.read") return "diagnosis";
  if (capability.key === "devices.relationships.read") return "relationships";
  if (capability.domain === "wallet") return "wallet_operation";
  if (capability.key === "utilities.spending.read") return "wallet_operation";
  return turn.operation === "list" ? "information" : "current_state";
}

function operationClassForCapability(capability: CapabilityModule, turn: ResolvedTurn): OperationClass {
  if (capability.key === "global.capabilities.read") return "list";
  if (capability.key === "utilities.spending.read") return "report";
  return turn.operation === "list" ? "list" : "read";
}

function builderKeyForCapability(capability: CapabilityModule): ConversationBuilderKey {
  if (capability.key === "global.capabilities.read") return "domain_list";
  if (capability.key === "wallet.transactions.read") return "wallet_history";
  if (capability.key === "utilities.spending.read") return "utility_spending";
  if (capability.key === "devices.availability.read") return "offline_inventory";
  if (capability.key === "devices.activity.read") return "device_activity";
  if (capability.key === "devices.failures.read") return "device_failures";
  if (capability.key === "devices.diagnosis.read") return "device_diagnosis";
  if (capability.key === "devices.relationships.read") return "device_relationships";
  return "general_help";
}

function evidenceRequirementsForCapability(capability: CapabilityModule): IntelligenceRequestContract["evidence_requirements"] {
  const evidence = new Set((capability.evidence_requirements || []).map((requirement) => requirement.evidence_type));
  return {
    current_state: capability.domain === "devices" || evidence.has("device_availability") || evidence.has("utility_status"),
    recent_events: evidence.has("execution_history") || evidence.has("recent_activity"),
    execution_history: evidence.has("execution_history"),
    audit_history: evidence.has("audit"),
    relationships: evidence.has("relationship_context"),
    permissions: true,
    provider_state: capability.domain === "devices",
    financial_ledger: capability.domain === "wallet" || capability.domain === "utilities",
    access_records: capability.domain === "visitors" || capability.domain === "security",
  };
}

function fallbackAnswerForCapability(capability: CapabilityModule, reason: string) {
  if(capability.key==="utilities.usage.read")return utilityTelemetryUnavailable("utilities.usage");
  if(capability.key==="utilities.balance.read")return utilityTelemetryUnavailable("utilities.balance");
  if(capability.key==="utilities.meter.read")return utilityTelemetryUnavailable("utilities.meter");
  if (capability.key === "utilities.active.read") {
    return "I can’t confirm your active utility services from the available evidence right now. You can review connected services in Utilities.";
  }
  if (reason === "capability_disabled") return `That ${capability.domain} capability is not available from this surface right now.`;
  if (reason === "capability_declared") return `I understand this as a ${capability.domain} request, but that capability is not available in this release yet.`;
  return `I understand this as a ${capability.domain} request, but I can’t confirm it from an enabled capability yet.`;
}

// Wave 11 Consumer burn-down -- these anchored patterns required an EXACT
// string with no trailing punctuation ("yes" but not "Yes.", "cancel" but
// not "Cancel that."), so a device workflow's own confirm/cancel turn
// silently fell all the way through to the generic unsupported fallback
// for any natural phrasing. \W*$ tolerates trailing punctuation/
// whitespace without turning this into a substring match; the additional
// alternatives ("cancel that", "actually, don't/do not") are the same
// natural corrections a real conversation produces, not new keywords.


function isCancellationText(message: unknown) {
  return /^(?:cancel(?:\s+that)?|never\s?mind|actually,?\s+(?:do\s+not|don'?t)(?:\s+(?:send|do)\s+it)?|don'?t\s+do\s+(?:it|that)|do\s+not\s+do\s+(?:it|that)|stop)\W*$/i.test(String(message ?? "").trim());
}

function isContinueText(message: unknown) {
  return /^(continue|what were we doing|resume|show pending|show me the pending action)$/i.test(String(message ?? "").trim());
}

function explicitWorkflowReference(context: CanonicalConversationRequestContext) {
  const requestContext = context.input.context && typeof context.input.context === "object" ? context.input.context as Record<string, any> : {};
  const activeWorkflow = requestContext.active_workflow && typeof requestContext.active_workflow === "object" ? requestContext.active_workflow as Record<string, any> : {};
  const pendingWorkflow = requestContext.pending_workflow && typeof requestContext.pending_workflow === "object" ? requestContext.pending_workflow as Record<string, any> : {};
  return String(facilityDecisionReference(context)?.workflowId || context.input.workflow_id || requestContext.workflow_id || activeWorkflow.workflow_id || pendingWorkflow.workflow_id || "").trim() || null;
}

function facilityDecisionReference(context: CanonicalConversationRequestContext) {
  if (context.input.surface !== "facility") return null;
  const nested = (context.input.context as { conversation_context?: Record<string, unknown> } | null | undefined)?.conversation_context;
  const value = (context.input.conversation_context?.facility_decision ?? nested?.facility_decision) as Record<string, unknown> | undefined;
  if (!value || typeof value !== "object" || typeof value.workflow_id !== "string" || typeof value.action_id !== "string" ||
      !value.workflow_id || !value.action_id || (value.decision !== "confirm" && value.decision !== "cancel")) return null;
  return { workflowId: value.workflow_id, actionId: value.action_id, decision: value.decision };
}

function isDeviceActionFrame(frame: ReturnType<typeof parseSemanticFrame>) {
  return frame.domain === "devices" && (frame.operation === "device.power.on" || frame.operation === "device.power.off");
}

function safeErrorCode(error: unknown) {
  const value = error as any;
  return String(value?.code || value?.safe_error_code || value?.name || "internal_runtime_failure");
}

function safeErrorClass(error: unknown) {
  const value = error as any;
  return String(value?.name || value?.constructor?.name || "Error");
}

function deviceActionOrchestratorTrace(event: string, context: CanonicalConversationRequestContext, turn: ResolvedTurn | null, tracer: ConversationTracer, fields: Record<string, unknown> = {}) {
  logger.info(event, {
    request_id: turn?.request_id || tracer.requestId,
    correlation_id: turn?.correlation_id || tracer.correlationId,
    thread_id: context.input.thread_id || null,
    actor_id: context.actor?.id || null,
    surface: context.input.surface,
    semantic_operation: turn?.semantic_frame.operation || null,
    capability_key: "devices.power.control",
    ...fields,
  });
}

async function pendingWorkflowStatusResult(workflow: OyiWorkflow): Promise<DomainResult | null> {
  if (workflow.status !== "awaiting_approval" || !workflow.action_id) return null;
  const action = await actionService.get(workflow.action_id);
  if (!action || action.status !== "awaiting_confirmation") return null;
  const label = action.target.label || workflow.target?.label || "the selected device";
  const channel = action.target.channel_code ? ` ${action.target.channel_code.replace(/^switch_/i, "Channel ")}` : "";
  const maintenance = workflow.capability_key === appointmentCapabilityKey;
  const notification = workflow.capability_key === notificationAckKey;
  const message = workflow.capability_key === messageSendKey;
  const community = workflow.capability_key === communityPublishKey;
  const visitor = workflow.capability_key === visitorCreateKey || workflow.capability_key === visitorApprovalKey;
  const visitorApproval = workflow.capability_key === visitorApprovalKey;
  const scene = workflow.capability_key === sceneLifecycleKey;
  const automation = workflow.capability_key === automationLifecycleCapabilityKey || workflow.capability_key === facilityEventRulePauseKey;
  const desired = visitor ? (visitorApproval ? visitorDecisionLabel(action.requested_operation) : "create visitor pass") : scene ? action.requested_operation.replace("scene.", "") + " scene" : automation ? action.requested_operation.replace("automation.", "") + " automation" : message ? "send the reviewed message" : notification ? "mark as read" : maintenance ? (action.requested_operation==="maintenance.request.create"?"submit the new maintenance request":action.requested_operation==="maintenance.review.verify"?"confirm satisfactory completion":action.requested_operation==="maintenance.review.reopen"?"reopen the maintenance request":action.requested_operation.endsWith(".confirm") ? "confirm the appointment" : "request another appointment time") : action.requested_state === true ? "turn on" : action.requested_state === false ? "turn off" : "control";
  return {
    status: "awaiting_confirmation",
    answer: community ? communityPublishSummary(String((action.requested_state as any)?.body||""),action.requested_operation,label) : visitor ? (visitorApproval ? visitorApprovalSummary(label,action.requested_operation,action.requested_state as Record<string,any>)+" Confirm this change?" : "Create this visitor pass? " + visitorCreateSummary(label,String((action.requested_state as any)?.phone||""),Number((action.requested_state as any)?.hours))) : scene || automation || message || notification || maintenance ? `The pending action is: ${desired}${channel} on ${label}. Please confirm or cancel.` : deviceApprovalExpression(label, typeof action.requested_state === "boolean" ? action.requested_state : null, channel.trim()),
    actions: [
      { action_type: "approval", label: community ? communityInteractionLabel(action.requested_operation) : "Confirm", workflow_id: workflow.workflow_id, action_id: action.action_id },
      { action_type: "cancel", label: "Cancel", workflow_id: workflow.workflow_id, action_id: action.action_id },
    ],
    presentation_policy: { primary: "approval", allowed_supporting_blocks: ["text", "approval"], allowed_action_types: ["approval", "cancel"], suppress_awareness: true, suppress_context_chips: true, suppress_duplicate_status: true, snapshot_mode: "none", auto_navigation: false },
    metadata: {
      workflow_id: workflow.workflow_id,
      action_id: action.action_id,
      confirmations: [{
        type: (community || visitor || scene || automation || notification || message) ? "governed_action_confirmation" : maintenance ? "maintenance_appointment_confirmation" : "device_command_confirmation",
        ...(community ? {capability_key:communityPublishKey,title:communityInteractionLabel(action.requested_operation)+" community post",summary:communityPublishSummary(String((action.requested_state as any)?.body||""),action.requested_operation,label),confirm_label:communityInteractionLabel(action.requested_operation),cancel_label:"Cancel",expires_at:workflow.expires_at} : visitor ? {capability_key:workflow.capability_key,title:visitorApproval?visitorDecisionLabel(action.requested_operation):"Create visitor",summary:visitorApproval?visitorApprovalSummary(label,action.requested_operation,action.requested_state as Record<string,any>):visitorCreateSummary(label,String((action.requested_state as any)?.phone||""),Number((action.requested_state as any)?.hours)),confirm_label:visitorApproval?visitorDecisionLabel(action.requested_operation):"Create visitor",cancel_label:"Cancel",expires_at:workflow.expires_at} : scene ? {capability_key:sceneLifecycleKey,title:desired,summary:label + " · " + desired + (action.requested_operation==="scene.run"?" · This may operate real devices.":action.requested_operation==="scene.edit"?" · New name: "+String((action.requested_state as any)?.name||""):""),confirm_label:"Confirm",cancel_label:"Cancel",expires_at:workflow.expires_at} : automation ? {capability_key:workflow.capability_key,title:desired,summary:action.requested_operation==="automation.create" ? label + " · " + String((action.requested_state as any)?.trigger?.local_time || (action.requested_state as any)?.trigger?.local_datetime || "Scheduled") + " (" + String((action.requested_state as any)?.trigger?.timezone || "timezone unavailable") + ") · " + String(Array.isArray((action.requested_state as any)?.actions)?(action.requested_state as any).actions.length:0) + " device actions. Confirming activates future runs." : label + " · " + desired,confirm_label:action.requested_operation==="automation.create"?"Create & activate":"Confirm",cancel_label:"Cancel",expires_at:workflow.expires_at} : message ? {capability_key:messageSendKey,title:"Send message",summary:String((action.requested_state as any)?.body || ""),confirm_label:"Send message",cancel_label:"Cancel",expires_at:workflow.expires_at} : notification ? {capability_key:notificationAckKey,title:"Mark notification as read",summary:label,confirm_label:"Mark as read",cancel_label:"Cancel",expires_at:workflow.expires_at} : {}),
        workflow_id: workflow.workflow_id,
        action_id: action.action_id,
        target_id: action.target.canonical_id,
        target_type: action.target.object_type,
        label,
        channel_code: action.target.channel_code || null,
        command: action.requested_operation,
        desired_state: community || visitor ? null : action.requested_state,
        risk: community ? "community_publication" : visitor ? "visitor_access" : "device_control",
      }],
    },
  };
}

async function durableWorkflowContinuationResult(context: CanonicalConversationRequestContext, workflow: OyiWorkflow, capability: CapabilityModule, tracer: ConversationTracer): Promise<DomainResult | null> {
  const actionId = String(workflow.action_id || "");
  const maintenance = capability.key === appointmentCapabilityKey;
  const notification = capability.key === notificationAckKey;
  const message = capability.key === messageSendKey;
  const community = capability.key === communityPublishKey;
  const visitor = capability.key === visitorCreateKey || capability.key === visitorApprovalKey;
  const scene = capability.key === sceneLifecycleKey;
  const facilityPause = capability.key === facilityEventRulePauseKey;
  const automation = capability.key === automationLifecycleCapabilityKey || facilityPause;
  if ((community || visitor || scene || automation || maintenance || notification || message) && (workflow.actor_id !== context.actor?.id || workflow.surface !== context.input.surface || (facilityPause ? (workflow.target?.home_id ?? null) !== (context.oisContext?.home_id ?? null) : workflow.target?.home_id !== context.oisContext?.home_id) || workflow.target?.estate_id !== context.oisContext?.estate_id)) return {status:"permission_restricted",answer:"This pending action does not belong to your active scope.",presentation_policy:resultPresentation("text")};
  if ((community || visitor || scene || automation || maintenance || notification || message) && /^turn it (?:on|off)\W*$/i.test(String(context.input.message))) return null;
  const facilityDecision = facilityDecisionReference(context);
  if (facilityPause && (!facilityDecision || facilityDecision.workflowId !== workflow.workflow_id ||
      facilityDecision.actionId !== workflow.action_id || !context.input.thread_id ||
      workflow.thread_id !== context.input.thread_id || facilityDecision.decision !== context.input.message.trim().toLowerCase())) {
    return { status: "permission_restricted", answer: "Send the decision from this event rule’s review card in this Facility conversation.", presentation_policy: resultPresentation("text") };
  }
  // A receipt from a previous confirmed create is read-only recovery, not
  // permission to repeat creation. Even a late "cancel" cannot undo it.
  if (capability.key === visitorCreateKey && context.input.surface === "consumer" &&
      (isConfirmationText(context.input.message) || isContinueText(context.input.message) || isCancellationText(context.input.message)) &&
      actionId && workflow.thread_id === context.input.thread_id) {
    const previous=await actionService.get(actionId);
    const actor=context.actor, estate=context.oisContext?.estate_id, home=context.oisContext?.home_id;
    if(previous?.status==="confirmed" && previous.requested_operation==="visitor.create" &&
       previous.actor_id===actor?.id && previous.workflow_id===workflow.workflow_id &&
       previous.thread_id===workflow.thread_id && previous.capability_key===visitorCreateKey &&
       previous.target.canonical_id===workflow.target?.canonical_id &&
       previous.target.estate_id===estate && previous.target.home_id===home &&
       previous.result?.visitor_id===previous.target.canonical_id && actor?.id && estate && home) {
      if (!await hasVisitorHomeAuthority(actor,estate,home)) return {status:"permission_restricted",answer:"This visitor pass is no longer available in your active scope.",presentation_policy:resultPresentation("text")};
      const pass=await supabaseAdmin.from("visitor_access").select("id,estate_id,home_id,created_by,resident_id,visitor_name,status,expires_at").eq("id",previous.target.canonical_id).eq("estate_id",estate).eq("home_id",home).maybeSingle();
      const card=!pass.error&&ownsVisitorPass(pass.data,actor.id)?visitorCard(pass.data):null;
      if(!card)return {status:"unavailable",answer:"A prior creation was confirmed, but I could not retrieve the current pass. Check Visitors before retrying.",presentation_policy:resultPresentation("text")};
      let recovered:OyiWorkflow|null=null;
      try { recovered=await workflowService.reconcileConfirmedVisitorCreate(workflow,previous); } catch { /* No repeat execution; card remains truthful. */ }
      return {
        status:"answered",answer:isCancellationText(context.input.message)?"The pass was already created. I did not revoke it. Open the pass for current details.":"The visitor pass was already created and verified. Open the pass for current details.",
        blocks:[card],presentation_policy:{...resultPresentation("detail"),allowed_supporting_blocks:["text","visitor_pass"],snapshot_mode:"current_state_snapshot"},
        metadata:{workflow_id:workflow.workflow_id,workflow_status:recovered?.status||workflow.status,action_id:previous.action_id,action_status:"confirmed",action:{action_id:previous.action_id,status:"confirmed",requested_operation:previous.requested_operation,target:{label:previous.target.label}}}
      };
    }
  }
  if (isCancellationText(context.input.message)) {
    const action = actionId ? await actionService.get(actionId) : null;
    const cancelledAction = action && action.status === "awaiting_confirmation" ? await actionService.cancel(action, context.actor?.id || null) : null;
    const cancelled = await workflowService.cancel(workflow);
    return {
      status: "answered",
      answer: community ? "Cancelled. No community change was made." : visitor ? "Cancelled. No visitor access change was made." : scene ? "Cancelled. No scene was changed or run." : automation ? "Cancelled. No automation was changed." : message ? "Cancelled. No message was sent." : notification ? "Cancelled. No notification was changed." : maintenance ? "Cancelled the pending action. No maintenance change was sent." : "Cancelled. I did not send that device command.",
      presentation_policy: { primary: "text", allowed_supporting_blocks: ["text"], allowed_action_types: [], suppress_awareness: true, suppress_context_chips: true, suppress_duplicate_status: true, snapshot_mode: "none", auto_navigation: false },
      metadata: { workflow_id: cancelled.workflow_id, action_id: actionId || null, workflow_status: cancelled.status, ...(cancelledAction ? { action_status: cancelledAction.status, action: { action_id: cancelledAction.action_id, status: cancelledAction.status, requested_operation: cancelledAction.requested_operation, target: { label: cancelledAction.target.label } } } : {}) },
    };
  }
  if (!isConfirmationText(context.input.message)) return null;
  const action = actionId ? await actionService.get(actionId) : null;
  if (!action || action.status !== "awaiting_confirmation") {
    return {
      status: "unavailable",
      answer: "I do not have a live pending action that matches this confirmation.",
      presentation_policy: { primary: "text", allowed_supporting_blocks: ["text"], allowed_action_types: [], suppress_awareness: true, suppress_context_chips: true, suppress_duplicate_status: true, snapshot_mode: "none", auto_navigation: false },
      metadata: { workflow_id: workflow.workflow_id, action_id: actionId || null },
    };
  }
  if ((community || visitor || scene || automation || notification || message || maintenance) && (action.actor_id !== context.actor?.id || action.workflow_id !== workflow.workflow_id || action.capability_key !== capability.key || action.target.canonical_id !== workflow.target?.canonical_id || (facilityPause ? (action.target.home_id ?? null) !== (context.oisContext?.home_id ?? null) : action.target.home_id !== context.oisContext?.home_id) || action.target.estate_id !== context.oisContext?.estate_id || !workflow.expires_at || Date.parse(workflow.expires_at) <= Date.now())) return {status:"permission_restricted",answer:"This confirmation is no longer valid.",presentation_policy:resultPresentation("text")};
  if (facilityPause && (action.thread_id !== context.input.thread_id || action.action_id !== workflow.action_id ||
      !facilityDecision || action.action_id !== facilityDecision.actionId)) {
    return { status: "permission_restricted", answer: "This confirmation no longer matches the reviewed event rule.", presentation_policy: resultPresentation("text") };
  }
  const authority = capabilityService.canUse(capability.key, {
    actor: context.actor,
    oisContext: context.oisContext,
    surface: context.input.surface,
    scope: {
      estate_id: action.target.estate_id || workflow.target?.estate_id || context.oisContext?.estate_id || null,
      building_id: null,
      home_id: action.target.home_id || workflow.target?.home_id || context.oisContext?.home_id || null,
      room_id: action.target.room_id || workflow.target?.room_id || context.input.room_id || null,
    },
  });
  if (!authority.allowed) {
    return {
      status: "permission_restricted",
      answer: community ? "Your current permissions do not allow this community publication." : "I cannot execute that pending action because your current permission or surface no longer allows it.",
      presentation_policy: { primary: "text", allowed_supporting_blocks: ["text"], allowed_action_types: [], suppress_awareness: true, suppress_context_chips: true, suppress_duplicate_status: true, snapshot_mode: "none", auto_navigation: false },
      metadata: { workflow_id: workflow.workflow_id, action_id: action.action_id, reason: authority.reason },
    };
  }
  const approved = await actionService.approve(action, context.actor?.id || null);
  tracer.stage("execution_started");
  const executed = await actionService.executeWithAdapter(approved, community ? new CommunityPublishAdapter(context) : visitor ? new ConsumerVisitorCreateAdapter(context) : scene ? new ConsumerSceneLifecycleAdapter(context) : facilityPause ? new FacilityEventRulePauseAdapter(context) : automation ? new ConsumerAutomationLifecycleAdapter(context) : message ? new MessageSendAdapter(context) : notification ? new NotificationAckAdapter(context) : maintenance ? new MaintenanceAppointmentAdapter(context) : new DeviceConversationActionAdapter(context.actor as any, {
    estateId: authority.scope.estate_id,
    homeId: authority.scope.home_id,
    roomId: authority.scope.room_id,
  }));
  // The action already reached a terminal status by this point (confirmed/
  // unobservable/failed/etc) -- the workflow must still traverse its own
  // legal WorkflowStateMachine chain (awaiting_approval -> approved ->
  // executing -> verifying -> completed/failed) to reach a matching
  // terminal state. Transitioning straight from awaiting_approval to
  // completed/failed is not a legal transition and previously threw here,
  // uncaught, after the physical action had already succeeded -- see this
  // slice's report. workflowService.advanceToTerminal() is the shared,
  // canonical helper for this (also used by SpatialDeviceActionService.ts)
  // so the chain is defined in exactly one place.
  if (executed.status === "confirmed") tracer.stage("verification_completed");
  let terminalWorkflow: OyiWorkflow;
  try { terminalWorkflow = await workflowService.advanceToTerminal(workflow, executed); }
  catch(error) {
    if(capability.key!==visitorCreateKey||executed.status!=="confirmed"||executed.requested_operation!=="visitor.create")throw error;
    // The creation action already has a durable confirmed receipt. A database
    // timeout closing the conversational workflow must not make it run again.
    try { terminalWorkflow=await workflowService.reconcileConfirmedVisitorCreate(workflow,executed); }
    catch { terminalWorkflow=(await workflowService.get(workflow.workflow_id).catch(()=>null))||workflow; }
  }
  const target = executed.target.label || "the selected device";
  const expressionDomain = community ? "community" : visitor ? "visitor" : scene ? "scene" : automation ? "automation" : message ? "message" : notification ? "notification" : maintenance ? "maintenance" : null;
  const answer = expressionDomain ? governedOutcomeExpression(expressionDomain, executed.requested_operation, target, executed.status, executed.safe_error?.message) : deviceOutcomeExpression(target, executed.status, executed.safe_error?.message, Boolean(executed.provider_accepted_at));
  // A verified maintenance mutation may now show the same exact live card
  // as ordinary reads. Never use an action draft as evidence of a job.
  const hydrated=maintenance&&executed.status==="confirmed"&&context.actor?.id
    ? await readExactMaintenanceCard({requestId:executed.target.canonical_id,actorId:context.actor.id,context:context.oisContext,deniedPermissions:context.actor.household_denied_permissions})
    : null;
  const maintenanceCard=hydrated?.status===200&&"card" in hydrated.body?hydrated.body.card:null;
  let passCard:Record<string,unknown>|null=null;
  if(visitor&&executed.status==="confirmed"&&context.actor?.id&&context.oisContext?.estate_id&&context.oisContext?.home_id&&context.input.surface==="consumer"){
    try{
      const estate=context.oisContext.estate_id,home=context.oisContext.home_id,actor=context.actor;
      if(await hasVisitorHomeAuthority(actor,estate,home)){
        const pass=await supabaseAdmin.from("visitor_access").select("id,estate_id,home_id,created_by,resident_id,visitor_name,status,expires_at").eq("id",executed.target.canonical_id).eq("estate_id",estate).eq("home_id",home).maybeSingle();
        // The verified action receipt identifies the exact pass; the live
        // record independently confirms it still belongs to this actor.
        if(!pass.error&&ownsVisitorPass(pass.data,actor.id)&&executed.result?.visitor_id===pass.data?.id)passCard=visitorCard(pass.data);
      }
    }catch{/* verified action status remains; no unverified card */}
  }
  const detailCard=maintenanceCard||passCard;

  return {
    status: executed.status === "confirmed" || executed.status === "unobservable" ? "answered" : "unavailable",
    answer:passCard&&executed.requested_operation==="visitor.create"?`Visitor pass created and verified for ${target}. Open the pass for current details.`:answer,
    ...(detailCard ? {blocks:[detailCard]} : {}),
    presentation_policy: { primary: detailCard ? "detail" : "execution", allowed_supporting_blocks: maintenanceCard ? ["text","maintenance_request"] : passCard ? ["text","visitor_pass"] : ["text"], allowed_action_types: [], suppress_awareness: true, suppress_context_chips: true, suppress_duplicate_status: true, snapshot_mode: detailCard ? "current_state_snapshot" : "none", auto_navigation: false },
    metadata: { workflow_id: terminalWorkflow.workflow_id, workflow_status: terminalWorkflow.status, action_id: executed.action_id, action_status: executed.status, action: { action_id: executed.action_id, status: executed.status, requested_operation: executed.requested_operation, requested_state: typeof executed.requested_state === "boolean" ? executed.requested_state : null, target: { label: executed.target.label } } },
  };
}

function nonEnabledCapabilityResult(capability: CapabilityModule, reason: string): DomainResult {
  return {
    status: capability.rolloutStatus === "disabled" ? "unsupported" : "unavailable",
    answer: fallbackAnswerForCapability(capability, reason),
    actions: capability.key === "utilities.active.read"
      ? [{ label: "Open Utilities", route: "/utilities", action_type: "navigation", capability_key: capability.key }]
      : [],
    presentation_policy: { primary: "text", allowed_supporting_blocks: ["text"], allowed_action_types: ["navigation"], suppress_awareness: true, suppress_context_chips: true, suppress_duplicate_status: true, snapshot_mode: "none", auto_navigation: false },
    metadata: {
      capability_key: capability.key,
      rollout_status: capability.rolloutStatus,
      fallback_reason: reason,
      fallback_owner: "canonical_capability_fallback",
    },
  };
}

function claimStateForResultStatus(status: DomainResult["status"]): CanonicalClaimState {
  if (status === "unavailable") return "unavailable";
  if (status === "unsupported") return "unsupported";
  if (status === "permission_restricted") return "permission_restricted";
  if (status === "draft" || status === "awaiting_confirmation") return "inferred";
  // "answered" and "empty" are both confirmed claims about the world (a
  // populated list, or a positively-confirmed empty one) — this is exactly
  // the pairing assertClaimDoesNotPromoteUnavailable exists to police: it
  // must never be reached while the evidence backing it is unavailable or
  // permission-restricted.
  return "confirmed";
}

// Wires up contracts/evidence.ts's Phase A safety invariant — previously
// declared but never called — for every enabled read capability response.
// A violation here is a real capability bug (a handler reporting
// answered/empty while its own evidence says unavailable/restricted); it is
// caught and downgraded rather than thrown, because nothing upstream of the
// canonical runtime currently guarantees an async rejection here becomes a
// clean HTTP error instead of an unhandled rejection.
function enforceReadResultRespectsEvidence(input: {
  capability: CapabilityModule;
  result: DomainResult;
  evidence: OyiEvidence[];
  tracer: ConversationTracer;
}): DomainResult {
  const { capability, result, evidence, tracer } = input;
  if (!evidence.length) return result;
  const claim: CanonicalResponseClaim = {
    claim_id: `${capability.key}:${tracer.requestId}`,
    domain: capability.domain,
    statement: result.answer,
    state: claimStateForResultStatus(result.status),
    evidence_ids: evidence.map((item) => item.evidence_id),
    fact_ids: [],
    inference_ids: [],
    confidence: null,
    privacy_class: evidence[0]?.privacy_class || "household_private",
    generated_at: new Date().toISOString(),
    limitations: [],
  };
  try {
    assertClaimDoesNotPromoteUnavailable(claim, evidence);
    return result;
  } catch (error) {
    logger.error("oyi_capability_claim_evidence_violation", {
      request_id: tracer.requestId,
      correlation_id: tracer.correlationId,
      capability_key: capability.key,
      domain: capability.domain,
      result_status: result.status,
      evidence_count: evidence.length,
      error: error instanceof Error ? error.message : String(error),
    });
    return {
      status: "unavailable",
      answer: "I could not confirm that evidence-backed answer safely, so I am not reporting it as confirmed.",
      presentation_policy: { primary: "text", allowed_supporting_blocks: ["text"], allowed_action_types: [], suppress_awareness: true, suppress_context_chips: true, suppress_duplicate_status: true, snapshot_mode: "none", auto_navigation: false },
      metadata: { capability_key: capability.key, fallback_reason: "claim_evidence_violation", fallback_owner: "canonical_claim_guard" },
    };
  }
}

function requestContractForCapability(context: CanonicalConversationRequestContext, turn: ResolvedTurn, capability: CapabilityModule): IntelligenceRequestContract {
  const builderKey = builderKeyForCapability(capability);
  return {
    conversation_request_id: turn.request_id,
    thread_id: context.input.thread_id || null,
    surface: context.input.surface,
    operation_class: operationClassForCapability(capability, turn),
    intent: intentForCapability(capability, turn),
    scope_mode: scopeModeFor(turn),
    temporal_scope: temporalScopeFor(turn),
    target: {
      object_type: turn.target?.object_type || (capability.domain === "wallet" ? "wallet" : null),
      canonical_id: turn.target?.canonical_id || null,
      parent_id: turn.target?.parent_id || null,
      channel_code: turn.target?.channel_code || null,
      label: turn.target?.label || null,
    },
    mutation: {
      requested: false,
      confirmed: false,
      command: null,
      desired_state: null,
      risk_class: capability.risk_class || "read",
    },
    evidence_requirements: evidenceRequirementsForCapability(capability),
    answer_builder: builderKey,
    report_builder: capability.key === "utilities.spending.read" ? capability.key : null,
    truth_policy: "evidence_required",
    confidence: turn.semantic_frame.confidence || 0.86,
  };
}

// A terminal canonical response (unsupported, no-match, or a bounded
// business-surface fallback) still belongs to the conversation.  It has no
// registered capability owner, but it must use the same single canonical
// writer as a capability-owned response.  This deliberately records an
// honest general-help contract rather than inventing a fake registry key.
function requestContractForTerminalTurn(context: CanonicalConversationRequestContext, turn: ResolvedTurn): IntelligenceRequestContract {
  return {
    conversation_request_id: turn.request_id,
    thread_id: context.input.thread_id || null,
    surface: context.input.surface,
    operation_class: turn.semantic_frame.mutationIntent ? "clarify" : "read",
    intent: "general_help",
    scope_mode: scopeModeFor(turn),
    temporal_scope: temporalScopeFor(turn),
    target: {
      object_type: turn.target?.object_type || null,
      canonical_id: turn.target?.canonical_id || null,
      parent_id: turn.target?.parent_id || null,
      channel_code: turn.target?.channel_code || null,
      label: turn.target?.label || null,
    },
    mutation: {
      requested: turn.semantic_frame.mutationIntent,
      confirmed: false,
      command: null,
      desired_state: null,
      risk_class: turn.semantic_frame.mutationIntent ? "consequential_action" : "read",
    },
    evidence_requirements: {
      current_state: false,
      recent_events: false,
      execution_history: false,
      audit_history: false,
      relationships: false,
      permissions: true,
      provider_state: false,
      financial_ledger: false,
      access_records: false,
    },
    answer_builder: "general_help",
    report_builder: null,
    truth_policy: "terminal_response",
    confidence: turn.semantic_frame.confidence || 0.72,
  };
}

// Oyi Conversational Runtime Completion Programme, Phase 2. Recomputed
// from the FINAL context (already continuity-adjusted, whether the slot
// arrived live from Office's frontend this turn or was reinjected from
// persisted memory) rather than threaded through as a separate flag, so
// this stays correct regardless of which path produced the answer.
//   - populated slot matches the domain that actually answered -> fresh
//     memory, refreshing the expiry window (a normal grounded turn).
//   - that domain answered but explicit switch-away language was used
//     and nothing matches it -> null, clearing stale memory on purpose.
//   - anything else (a non-record business domain, or a record domain
//     with nothing populated and no switch signal) -> undefined, leaving
//     whatever's already persisted untouched (see persistCanonical
//     ConversationTurn's own undefined-vs-null handling).
function businessActiveContextForTurn(context: CanonicalConversationRequestContext, response: ConversationRunResult, capability: CapabilityModule): Record<string, unknown> | null | undefined {
  if (context.input.surface !== "office_internal") return undefined;
  // context.input.thread_id is the INCOMING request's thread id, which is
  // empty for the very first turn of a brand-new conversation -- the real
  // thread id only exists once persistCanonicalConversationTurn resolves
  // it (request thread id, or a fresh randomUUID()), a few lines below
  // this function's caller. Bailing out on that emptiness meant domain-
  // only continuity (buildOfficeDomainOnlyActiveContext) could never be
  // planted on a conversation's first office-record-domain answer -- e.g.
  // "Show overdue tasks." establishing office_tasks so "Move the first
  // two to Monday." can resolve on the very next turn -- found live via
  // direct reproduction, not assumed. response.thread_id is checked as a
  // fallback (some composers set it before persistence runs); the final,
  // authoritative id is stamped over whatever is returned here by
  // canonicalConversationPersistence.ts itself, which already knows the
  // truly-resolved thread id -- this function's own threadId is only used
  // for the object's own thread_id FIELD, never as a query key, and that
  // field is not validated against anything on load (see
  // usableOfficeActiveContext, which checks actor_id/surface/expiry/
  // active_domain only), so a placeholder here is corrected, not trusted.
  const threadId = text(context.input.thread_id) || text(response.thread_id);
  const populated = populatedOfficeContextSlot(context as CapabilityContext);
  if (populated && populated.domain === capability.domain) {
    return buildOfficeActiveContext({
      threadId,
      actorId: text(context.actor?.id),
      populated,
      capabilityKey: capability.key,
      intentLabel: BUSINESS_CAPABILITY_LABELS[capability.key] || capability.key,
      userMessage: context.input.message,
      resultStatus: response.truth?.truth_state || null,
      resultAnswer: response.answer || response.message || null,
    });
  }
  // Phase 4 -- a LIST/aggregate capability (office_tasks.query.read: "show
  // me my overdue tasks") never populates a single-record *_context slot,
  // so the branch above never fires for it -- meaning a following
  // keyword-less follow-up ("move the first two to Monday") had no way to
  // know it was still about office_tasks. Domain-only continuity (no slot
  // to reinject) closes that gap for any office record domain, gated on a
  // genuine answer (never on a degraded/unavailable/restricted turn,
  // which shouldn't plant continuity for the next unrelated message).
  const genuineAnswer = response.truth?.truth_state === "observed" || response.truth?.truth_state === "confirmed";
  if (!populated && isOfficeRecordDomain(capability.domain) && genuineAnswer) {
    return buildOfficeDomainOnlyActiveContext({
      threadId,
      actorId: text(context.actor?.id),
      domain: capability.domain,
      capabilityKey: capability.key,
      intentLabel: BUSINESS_CAPABILITY_LABELS[capability.key] || capability.key,
      userMessage: context.input.message,
      resultStatus: response.truth?.truth_state || null,
      resultAnswer: response.answer || response.message || null,
    });
  }
  if (isOfficeRecordDomain(capability.domain) && hasExplicitDomainSwitchSignal(context.input.message)) {
    return null;
  }
  return undefined;
}

// Wave 11 Consumer burn-down -- createWorkflowForTurn (WorkflowService.ts)
// stamps a durable device-action workflow with turn.thread_id, which is
// empty for the very first turn of a brand-new conversation (the real
// thread id is only minted a few lines below, inside
// persistCanonicalConversationTurn, once this call returns) -- so it
// falls back to a FRESH randomUUID() that has no relation to the
// conversation's real thread. Every later turn's restoreActive(), keyed
// on the real thread id, can never find it again, so "Actually, do not."
// or "Yes." after a device command issued as literally the first message
// in a conversation had nothing to act on. Same root-cause SHAPE as the
// Office businessActiveContextForTurn thread-id timing bug from the
// prior slice, but a different call site (this is the Consumer/Facility-
// shared device-workflow path, not Office's), so it needs its own fix:
// once the TRUE thread id is known (immediately below), re-stamp the
// workflow this turn touched if it was saved under the wrong one.
async function reconcileWorkflowThreadId(workflowId: string | null | undefined, correctThreadId: string | null | undefined, context:CanonicalConversationRequestContext) {
  if (!workflowId || !correctThreadId) return;
  try {
    const workflow = await workflowService.get(workflowId);
    if (workflow && workflow.thread_id !== correctThreadId) {
      if(workflow.capability_key===visitorCreateKey){
        // The real thread was just persisted by this authenticated first turn.
        // Never rebind an existing conversation from a caller-supplied thread.
        if(context.input.thread_id || workflow.actor_id!==context.actor?.id || workflow.surface!==context.input.surface ||
           workflow.target?.estate_id!==context.oisContext?.estate_id || workflow.target?.home_id!==context.oisContext?.home_id) return;
        if(workflow.action_id)await actionService.bindPendingVisitorCreateThread(workflow,correctThreadId);
      }
      await workflowService.update(workflow, { thread_id: correctThreadId });
    }
  } catch (error) {
    logger.warn("oyi_workflow_thread_id_reconcile_failed", { workflow_id: workflowId, correct_thread_id: correctThreadId, error: (error as any)?.message || String(error) });
  }
}

async function persistCapabilityResponse(context: CanonicalConversationRequestContext, response: ConversationRunResult, truth: CanonicalTruth, turn: ResolvedTurn, capability: CapabilityModule) {
  const contract = requestContractForCapability(context, turn, capability);
  logger.info("oyi_capability_persistence_started", {
    request_id: turn.request_id,
    correlation_id: turn.correlation_id,
    thread_id: response.thread_id || context.input.thread_id || null,
    actor_id: context.actor?.id || null,
    surface: context.input.surface,
    capability_key: capability.key,
  });
  const persistedThreadId = await persistCanonicalConversationTurn({
    actor: context.actor,
    oisContext: context.oisContext,
    request: context.input,
    response,
    truth,
    object: null,
    contract,
    builderKey: builderKeyForCapability(capability),
    businessActiveContext: businessActiveContextForTurn(context, response, capability),
    // hasOwnProperty, not `response.pending_action_proposal ?? undefined` --
    // the field is three-state (see canonicalConversation.ts), and most
    // capability responses never touch it at all, which must mean
    // "preserve", not "absent therefore undefined by coincidence".
    pendingActionProposal: Object.prototype.hasOwnProperty.call(response, "pending_action_proposal")
      ? (response as any).pending_action_proposal
      : undefined,
    lastVerifiedOfficeAction: Object.prototype.hasOwnProperty.call(response, "last_verified_office_action")
      ? (response as any).last_verified_office_action
      : undefined,
    pendingCommunication: Object.prototype.hasOwnProperty.call(response, "pending_communication")
      ? (response as any).pending_communication
      : undefined,
    draftCommunication: Object.prototype.hasOwnProperty.call(response, "draft_communication")
      ? (response as any).draft_communication
      : undefined,
    resolvedPersonContext: Object.prototype.hasOwnProperty.call(response, "resolved_person_context")
      ? (response as any).resolved_person_context
      : undefined,
    pendingRecipientDisambiguation: Object.prototype.hasOwnProperty.call(response, "pending_recipient_disambiguation")
      ? (response as any).pending_recipient_disambiguation
      : undefined,
    pendingGoal: Object.prototype.hasOwnProperty.call(response, "pending_goal")
      ? (response as any).pending_goal
      : undefined,
    publicOpportunityObjective: Object.prototype.hasOwnProperty.call(response, "public_opportunity_objective")
      ? (response as any).public_opportunity_objective
      : undefined,
  });
  response.thread_id = persistedThreadId || response.thread_id || context.input.thread_id || null;
  response.persistence_saved = Boolean(persistedThreadId);
  if(persistedThreadId)await reconcileWorkflowThreadId(response.execution?.workflow_id as string | null | undefined, persistedThreadId,context);
  logger.info(persistedThreadId ? "oyi_capability_persistence_completed" : "oyi_capability_persistence_failed", {
    request_id: turn.request_id,
    correlation_id: turn.correlation_id,
    thread_id: response.thread_id || null,
    actor_id: context.actor?.id || null,
    surface: context.input.surface,
    capability_key: capability.key,
    persistence_saved: Boolean(persistedThreadId),
  });
  return response;
}

async function persistTerminalConversationResponse(context: CanonicalConversationRequestContext, response: ConversationRunResult, truth: CanonicalTruth, turn: ResolvedTurn, classification: string) {
  const contract = requestContractForTerminalTurn(context, turn);
  logger.info("oyi_terminal_conversation_persistence_started", {
    request_id: turn.request_id,
    correlation_id: turn.correlation_id,
    thread_id: response.thread_id || context.input.thread_id || null,
    actor_id: context.actor?.id || null,
    surface: context.input.surface,
    classification,
  });
  const persistedThreadId = await persistCanonicalConversationTurn({
    actor: context.actor,
    oisContext: context.oisContext,
    request: context.input,
    response,
    truth,
    object: null,
    contract,
    builderKey: "general_help",
  });
  response.thread_id = persistedThreadId || response.thread_id || context.input.thread_id || null;
  response.persistence_saved = Boolean(persistedThreadId);
  logger.info(persistedThreadId ? "oyi_terminal_conversation_persistence_completed" : "oyi_terminal_conversation_persistence_failed", {
    request_id: turn.request_id,
    correlation_id: turn.correlation_id,
    thread_id: response.thread_id || null,
    actor_id: context.actor?.id || null,
    surface: context.input.surface,
    classification,
    persistence_saved: Boolean(persistedThreadId),
  });
  return response;
}

function text(value: unknown) {
  return String(value ?? "").trim();
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

const NO_ACTIONS_TEXT_PRESENTATION = { primary: "text" as const, allowed_supporting_blocks: ["text"], allowed_action_types: [], suppress_awareness: true, suppress_context_chips: true, suppress_duplicate_status: true, snapshot_mode: "none" as const, auto_navigation: false };

function syntheticFollowUpCapability(domain: string): CapabilityModule {
  return {
    key: `${domain}.followup`,
    domain: domain as any,
    rolloutStatus: "enabled",
    operations: [],
    supported_surfaces: ["consumer", "facility"],
    scope_requirements: [],
    permission_requirements: [],
    risk_class: "read",
    confirmation_policy: "none",
    evidence_requirements: [],
    presentation_policy: { primary: "text", expose_evidence: "summary", allow_internal_ids: false },
    supports: () => false,
    resolve: async () => ({ supported: true, reason: null }),
    collectEvidence: async () => [],
    buildReadResponse: async () => ({ status: "unavailable", answer: "" }),
  };
}

function evidenceFromFollowUpFact(fact: IntelligenceFact): OyiEvidence {
  return evidenceEnvelope({
    evidence_id: `followup:${fact.fact_id}`,
    domain: fact.domain as any,
    type: fact.fact_type,
    object_type: fact.object?.object_type || null,
    object_id: fact.object?.canonical_id || null,
    object_ref: { object_type: fact.object?.object_type || null, object_id: fact.object?.canonical_id || null, label: fact.object?.label || null },
    source: "domain_adapter",
    source_type: fact.source_type as any,
    source_id: fact.source_id || fact.fact_id,
    observed_at: fact.observed_at || fact.occurred_at || null,
    freshness: (["fresh", "stale", "expired", "unknown", "unobservable", "provider_disconnected"].includes(text(fact.freshness)) ? fact.freshness : "unknown") as OyiEvidence["freshness"],
    truth_class: fact.truth_state === "unavailable" ? "unavailable" : "source_record",
    privacy_class: "household_private",
    permissions: fact.permissions || [],
    authorised_scope: { estate_id: fact.scope?.estate_id || null, building_id: null, home_id: fact.scope?.home_id || null, room_id: fact.scope?.room_id || null },
    confidence: Number(fact.confidence || 0.75),
    payload: { fact },
  } as any);
}

// ---------------------------------------------------------------------
// Oyi Conversational Runtime Completion Programme, Phase 3 — Governed
// Action Proposals: the confirm/cancel/verify turn handler. A structural
// no-op for every surface except office_internal (mirrors Phase 2's
// resolveOfficeConversationContinuity exactly). Checked BEFORE normal
// capability resolution, same precedence position as the durable device-
// workflow continuation block above, but a separate mechanism -- see
// officeActionProposal.ts's header comment for why OyiWorkflow/
// ActionService (built for direct-backend execution) isn't reused here.
// ---------------------------------------------------------------------
function officeActionTitleCase(value: string): string {
  return value.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export const OFFICE_PROPOSAL_FIELD_TO_CONTEXT_FIELD: Record<string, string> = { assignee: "owner" };

export function officeProposalFieldAndValue(proposal: GovernedActionProposal): { field: string; value: unknown } | null {
  const entries = Object.entries(proposal.proposed_state || {});
  if (!entries.length) return null;
  const [field, value] = entries[0];
  return { field, value };
}

// Phase 4, PR 5 -- the plural counterpart, needed once a proposal can
// carry more than one field (revision accumulation). officeProposalField
// AndValue above is left as-is (still correct for the single-field/
// first-field case every existing caller other than the verify loop
// below relies on).
export function officeProposalFieldsAndValues(proposal: GovernedActionProposal): Array<{ field: string; value: unknown }> {
  return Object.entries(proposal.proposed_state || {}).map(([field, value]) => ({ field, value }));
}

export function officeProposalValuesMatch(field: string, expected: unknown, observed: unknown): boolean {
  if (field === "due_at" || field === "scheduled_at") {
    const a = Date.parse(String(expected));
    const b = Date.parse(String(observed));
    if (Number.isNaN(a) || Number.isNaN(b)) return false;
    return Math.abs(a - b) < 60_000;
  }
  if (field === "enabled") {
    return Boolean(expected) === (text(observed).toLowerCase() === "true");
  }
  return text(expected).toLowerCase() === text(observed).toLowerCase();
}

// Milestone 2 -- each domain's *OyiContext() shape (office.js) keys its
// batch-verify entry by a different ref field (task_ref/automation_ref/
// support_case_ref/meeting_ref/portfolio_ref/partnership_ref); this
// picks the right one so respondFromBatchVerification below can match a
// resent context entry back to the child proposal it came from,
// regardless of which domain the batch belongs to. Also the label used
// in the final verify answer ("N automations were updated" vs "N
// tasks..."), so the wording is honest for every batch-capable domain,
// not just Tasks.
const BATCH_DOMAIN_REF_KEY: Record<string, string> = {
  office_tasks: "task_ref",
  automations: "automation_ref",
  office_support: "support_case_ref",
  office_meetings: "meeting_ref",
  office_portfolio: "portfolio_ref",
  corporate_partnerships: "partnership_ref",
};
const BATCH_DOMAIN_LABEL: Record<string, string> = {
  office_tasks: "task",
  automations: "automation",
  office_support: "case",
  office_meetings: "meeting",
  office_portfolio: "portfolio entry",
  corporate_partnerships: "partnership",
};
// Milestone 2 -- generalizes revision accumulation ("actually Tuesday",
// then "and give it to Tony" merging into ONE proposal) beyond Tasks to
// every single-record write-capable domain. Tasks alone gets a genuine
// short-phrase revision parser (parseTaskRevisionIntent, which trusts
// the pending proposal's own operation to disambiguate a bare word like
// "Monday" or "Tony" from an unrelated sentence); every other domain
// falls back to its ordinary full-phrase mutation parser only ("assign
// this to Tony" works, a bare "Tony" does not) -- still real revision
// accumulation, just without the extra short-phrase convenience layer.
const REVISION_DOMAIN_INTENT_PARSER: Partial<Record<string, (message: string, pendingOperation: string) => { operation: string; field: string; rawValue: string; canonicalValue: unknown } | null>> = {
  office_tasks: (message, pendingOperation) => parseTaskRevisionIntent(message, pendingOperation) || parseTaskMutationIntent(message),
  office_meetings: (message) => parseMeetingMutationIntent(message),
  office_support: (message) => parseSupportMutationIntent(message),
  automations: (message) => parseAutomationMutationIntent(message),
  office_portfolio: (message) => parsePortfolioMutationIntent(message),
  corporate_partnerships: (message) => parsePartnershipMutationIntent(message),
};

const BATCH_DOMAIN_SURFACE_NAME: Record<string, string> = {
  office_tasks: "Tasks",
  automations: "Automations",
  office_support: "Support",
  office_meetings: "Meetings",
  office_portfolio: "Portfolio",
  corporate_partnerships: "Partnerships",
};

// Phase 4, PR 5 -- driven off proposed_state's own field names rather
// than parameters.canonical_value (the ORIGINAL field only, unchanged
// by mergeTaskRevisionIntoProposal) so a revision-accumulated
// multi-field proposal ("due date + owner") describes every change it
// actually made, not just the first one. Produces byte-identical text
// to the old per-operation branches for the single-field case.
function describeProposedFieldChange(label: string, field: string, value: unknown): string {
  if (field === "status" || field === "review_status") return `"${label}" is now ${officeActionTitleCase(text(value))}`;
  if (field === "assignee" || field === "assigned_staff") return `"${label}" is now assigned to ${text(value)}`;
  if (field === "due_at") return `"${label}"'s due date is now ${new Date(text(value)).toDateString()}`;
  if (field === "scheduled_at") return `"${label}" is now scheduled for ${new Date(text(value)).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`;
  if (field === "priority") return `"${label}" is now ${text(value)} priority`;
  if (field === "enabled") return `"${label}" is now ${value ? "active" : "paused"}`;
  return `"${label}"'s ${field} is now ${text(value)}`;
}

// Phase 4, PR 5 -- the PROPOSAL-framing counterpart of
// describeProposedFieldChange above (that one says "is now X" for a
// VERIFIED change; this says "move/assign to X" for a PENDING one),
// used to build a combined description when mergeTaskRevisionIntoProposal
// accumulates more than one field.
function describeProposedFieldTarget(field: string, value: unknown): string {
  if (field === "status" || field === "review_status") return `move to ${officeActionTitleCase(text(value))}`;
  if (field === "assignee" || field === "assigned_staff") return `assign to ${text(value)}`;
  if (field === "due_at") return `move the due date to ${new Date(text(value)).toDateString()}`;
  if (field === "scheduled_at") return `move to ${new Date(text(value)).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`;
  if (field === "priority") return `set to ${text(value)} priority`;
  if (field === "enabled") return value ? "resume" : "pause";
  return `update ${field} to ${text(value)}`;
}

function describeTaskRevision(proposedState: Record<string, unknown> | null, label: string): string {
  const entries = Object.entries(proposedState || {});
  if (!entries.length) return `Ready to update "${label}".`;
  const parts = entries.map(([field, value]) => describeProposedFieldTarget(field, value));
  return `Ready to ${parts.join(" and ")} for "${label}".`;
}

// Phase 4, PR 6 -- a compact, future-tense, name-friendly summary of
// what was just done (as opposed to officeProposalVerifiedDescription's
// past-tense "Done. X is now Y." framing), fed into "do that every
// Friday"'s suggested automation name.
// AutomationScheduleSuggestion's suggested_name becomes e.g. "move the
// due date to Tue Aug 25 2026 for "X" every Friday" -- reads naturally.
function automationSuggestionDescription(proposedState: Record<string, unknown> | null, label: string): string {
  const entries = Object.entries(proposedState || {});
  if (!entries.length) return `update "${label}"`;
  const parts = entries.map(([field, value]) => describeProposedFieldTarget(field, value));
  return `${parts.join(" and ")} for "${label}"`;
}

function officeProposalVerifiedDescription(proposal: GovernedActionProposal, label: string): string {
  if (proposal.operation === "resolve_case") return `Done. "${label}" is now resolved.`;
  const entries = Object.entries(proposal.proposed_state || {});
  if (!entries.length) return `Done. "${label}" was updated.`;
  if (entries.length === 1) return `Done. ${describeProposedFieldChange(label, entries[0][0], entries[0][1])}.`;
  return `Done. ${entries.map(([field, value]) => describeProposedFieldChange(label, field, value)).join(", and ")}.`;
}

// Phase 4, PR 4 -- confirming a batch proposal must confirm every child
// too (proposalPublicView only reveals a child's execute_directive once
// ITS OWN status is "confirmed", same rule as a single proposal), so
// Office's client-side loop over child_operations actually gets a
// directive for each one.
export function confirmProposalTree(proposal: GovernedActionProposal): GovernedActionProposal {
  return {
    ...proposal,
    status: "confirmed",
    child_operations: proposal.child_operations ? proposal.child_operations.map((child) => ({ ...child, status: "confirmed" })) : null,
  };
}

function syntheticOfficeActionCapability(key: string, domain: string): CapabilityModule {
  return {
    key,
    domain: domain as any,
    rolloutStatus: "enabled",
    operations: [],
    supported_surfaces: ["office_internal"],
    scope_requirements: [],
    permission_requirements: [],
    risk_class: "low_risk_action",
    confirmation_policy: "none",
    evidence_requirements: [],
    presentation_policy: { primary: "text", expose_evidence: "summary", allow_internal_ids: false },
    supports: () => false,
    resolve: async () => ({ supported: true, reason: null }),
    collectEvidence: async () => [],
  };
}

async function respondFromOfficeActionResult(
  context: CanonicalConversationRequestContext,
  resolvedTurn: ResolvedTurn,
  capability: CapabilityModule,
  result: DomainResult
): Promise<ConversationRunResult> {
  const capabilityContext: CapabilityContext = { ...context, resolvedTurn, legacyFallback: unavailableInsideFallback };
  let response = capabilityDomainResultToConversationResponse({ context: capabilityContext, capability, result, evidence: [] });
  response = await persistCapabilityResponse(context, response, response.truth, resolvedTurn, capability);
  return response;
}

// Phase 4, PR 4 -- batch counterpart of the single-record verify branch
// below. Office resends one rebuilt context entry per child it actually
// PATCHed (task_batch_context, see taskBatchContextSlot); a child with
// no matching entry (its PATCH call itself failed/was skipped
// client-side) counts as unverified, never silently as success. Honest
// partial-success reporting, never a blanket "done."
async function respondFromBatchVerification(
  context: CanonicalConversationRequestContext,
  resolvedTurn: ResolvedTurn,
  tracer: ConversationTracer,
  confirmed: GovernedActionProposal
): Promise<ConversationRunResult> {
  const batchEntries = taskBatchContextSlot(context as CapabilityContext);
  const refKey = BATCH_DOMAIN_REF_KEY[confirmed.domain] || "task_ref";
  const children = confirmed.child_operations || [];
  let verifiedCount = 0;
  const unverifiedLabels: string[] = [];
  for (const child of children) {
    const observedEntry = batchEntries.find((entry) => text(entry[refKey]) === child.target_entity_id);
    const proposedField = officeProposalFieldAndValue(child);
    const contextFieldKey = proposedField ? (OFFICE_PROPOSAL_FIELD_TO_CONTEXT_FIELD[proposedField.field] || proposedField.field) : null;
    const observed = observedEntry && contextFieldKey ? (observedEntry as Record<string, unknown>)[contextFieldKey] : undefined;
    const verified = Boolean(observedEntry && proposedField && officeProposalValuesMatch(proposedField.field, proposedField.value, observed));
    if (verified) {
      verifiedCount += 1;
    } else {
      unverifiedLabels.push(text(observedEntry?.title || observedEntry?.name) || child.target_entity_id);
    }
  }
  const total = children.length;
  logger.info("oyi_office_action_batch_verified", {
    request_id: tracer.requestId,
    correlation_id: tracer.correlationId,
    thread_id: context.input.thread_id || null,
    actor_id: context.actor?.id || null,
    proposal_id: confirmed.proposal_id,
    domain: confirmed.domain,
    operation: confirmed.operation,
    total,
    verified_count: verifiedCount,
  });
  const itemLabel = BATCH_DOMAIN_LABEL[confirmed.domain] || "record";
  const surfaceName = BATCH_DOMAIN_SURFACE_NAME[confirmed.domain] || "Office";
  const answer =
    total === 0
      ? "There was nothing in that batch to verify."
      : verifiedCount === total
      ? `Done. All ${total} ${itemLabel}${total === 1 ? "" : "s"} were updated as proposed.`
      : verifiedCount === 0
      ? `I attempted that, but none of the ${total} ${itemLabel}${total === 1 ? "" : "s"} show the expected change yet — please check ${total === 1 ? "it" : "them"} directly in ${surfaceName}.`
      : `${verifiedCount} of ${total} ${itemLabel}${total === 1 ? "" : "s"} were updated as proposed. Please check directly: ${unverifiedLabels.join(", ")}.`;
  const capability = syntheticOfficeActionCapability(`${confirmed.domain}.batch_action_verified`, confirmed.domain);
  const allVerified = total > 0 && verifiedCount === total;
  const result: DomainResult = {
    status: "answered",
    answer,
    presentation_policy: resultPresentation("text"),
    // Phase 4, PR 6 -- same "only on FULL verification" rule as the
    // single-record path. Batch children all make the SAME kind of
    // change to different records, so the first child's proposed_state
    // describes the shared change; the label names the whole group.
    metadata: {
      pending_action_proposal: null,
      ...(allVerified
        ? { last_verified_office_action: buildLastVerifiedOfficeAction(confirmed, `${total} ${itemLabel}${total === 1 ? "" : "s"}`, automationSuggestionDescription(children[0]?.proposed_state || null, `${total} ${itemLabel}${total === 1 ? "" : "s"}`)) }
        : {}),
    },
  };
  return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
}

async function handleOfficeActionProposalTurn(
  context: CanonicalConversationRequestContext,
  resolvedTurn: ResolvedTurn,
  tracer: ConversationTracer
): Promise<ConversationRunResult | null> {
  if (context.input.surface !== "office_internal" || !context.input.thread_id) return null;
  const threadId = context.input.thread_id;
  const actorId = context.actor?.id || null;
  const message = context.input.message;

  // 1) Verification turn -- a CONFIRMED proposal is waiting to be checked
  // against the authoritative resulting state. Only fires once the
  // client's fresh *_context slot actually reflects the SAME record the
  // proposal targeted; otherwise this falls through, leaving the
  // confirmed proposal for a later turn (up to its own expiry) rather
  // than forcing a verification against the wrong data.
  const confirmed = await loadConfirmedOfficeActionProposal(threadId, actorId);
  if (confirmed) {
    // Phase 4, PR 5 -- lifecycle precision. A client-side PATCH failure
    // (network error, permission denial at Office's own layer) previously
    // left the proposal "confirmed" in storage until its natural 10-minute
    // TTL, silently lingering rather than being explicitly resolved.
    // Office reports the failure directly (see confirmOyiActionProposal /
    // confirmBatchActionProposal in office.js) so this can close it out
    // immediately -- same "clear pending_action_proposal" mechanism
    // cancel/verified already use, just reached via a different route.
    const executionFailedReport = recordOf(context.input.context).execution_failed;
    if (executionFailedReport) {
      const failureReason = text(recordOf(context.input.context).execution_failure_reason) || null;
      logger.info("oyi_office_action_execution_failed", {
        request_id: tracer.requestId,
        correlation_id: tracer.correlationId,
        thread_id: threadId,
        actor_id: actorId,
        proposal_id: confirmed.proposal_id,
        domain: confirmed.domain,
        operation: confirmed.operation,
        failure_reason: failureReason,
      });
      const capability = syntheticOfficeActionCapability(`${confirmed.domain}.action_execution_failed`, confirmed.domain);
      const result: DomainResult = {
        status: "answered",
        answer: `That change could not be completed${failureReason ? `: ${failureReason}` : "."} Nothing was verified as changed.`,
        presentation_policy: resultPresentation("text"),
        metadata: { pending_action_proposal: null },
      };
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
    if (confirmed.child_operations && confirmed.child_operations.length) {
      return respondFromBatchVerification(context, resolvedTurn, tracer, confirmed);
    }
    const populated = populatedOfficeContextSlot(context as CapabilityContext);
    if (populated && populated.domain === confirmed.domain && populated.ref === confirmed.target_entity_id) {
      // Phase 4, PR 5 -- checks EVERY field a revision-accumulated
      // proposal set, not just the first (officeProposalFieldAndValue),
      // so "due date + owner" both have to show up before this reports
      // full success; a proposal with only one field behaves exactly as
      // before.
      const proposedFields = officeProposalFieldsAndValues(confirmed);
      const fieldResults = proposedFields.map(({ field, value }) => {
        const contextFieldKey = OFFICE_PROPOSAL_FIELD_TO_CONTEXT_FIELD[field] || field;
        const observed = (populated.slot as Record<string, unknown>)[contextFieldKey];
        return { field, verified: officeProposalValuesMatch(field, value, observed) };
      });
      const verifiedCount = fieldResults.filter((r) => r.verified).length;
      const allVerified = fieldResults.length > 0 && verifiedCount === fieldResults.length;
      // title covers Tasks/Meetings/Support; name covers Automations/
      // Portfolio/Partnerships (each *OyiContext() shape's own label
      // field -- see office.js) -- checked in that order since some
      // shapes could theoretically carry both.
      const label = text((populated.slot as any)?.title) || text((populated.slot as any)?.name) || officeActionTitleCase(confirmed.target_entity_type);
      logger.info("oyi_office_action_verified", {
        request_id: tracer.requestId,
        correlation_id: tracer.correlationId,
        thread_id: threadId,
        actor_id: actorId,
        proposal_id: confirmed.proposal_id,
        domain: confirmed.domain,
        operation: confirmed.operation,
        verified: allVerified,
        field_count: fieldResults.length,
        verified_count: verifiedCount,
      });
      const capability = syntheticOfficeActionCapability(`${confirmed.domain}.action_verified`, confirmed.domain);
      let answer: string;
      if (allVerified) {
        answer = officeProposalVerifiedDescription(confirmed, label);
      } else if (verifiedCount === 0) {
        answer = `I attempted that, but "${label}" doesn't show the expected change yet — please check it directly in ${officeActionTitleCase(confirmed.target_entity_type)}.`;
      } else {
        const unverifiedFields = fieldResults.filter((r) => !r.verified).map((r) => r.field).join(", ");
        answer = `Part of that change went through for "${label}", but not all of it (${unverifiedFields} doesn't show the expected value yet) — please check it directly in ${officeActionTitleCase(confirmed.target_entity_type)}.`;
      }
      const result: DomainResult = {
        status: "answered",
        answer,
        presentation_policy: resultPresentation("text"),
        // Phase 4, PR 6 -- only ever recorded on a FULLY verified change
        // (key omitted, not just falsy, when not allVerified -- absence
        // means "preserve whatever's already there" per the three-state
        // convention), so "do that every Friday" can never reference a
        // partially- or un-verified operation.
        metadata: {
          pending_action_proposal: null,
          ...(allVerified ? { last_verified_office_action: buildLastVerifiedOfficeAction(confirmed, label, automationSuggestionDescription(confirmed.proposed_state, label)) } : {}),
        },
      };
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
  }

  // 2) Confirm / cancel turn -- a PENDING proposal exists.
  const pending = await loadPendingOfficeActionProposal(threadId, actorId);
  if (pending) {
    if (isOfficeCancellationText(message)) {
      const capability = syntheticOfficeActionCapability(`${pending.domain}.action_cancelled`, pending.domain);
      const result: DomainResult = {
        status: "answered",
        answer: "Cancelled. No changes were made.",
        presentation_policy: resultPresentation("text"),
        metadata: { pending_action_proposal: null },
      };
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
    if (isOfficeConfirmationText(message)) {
      const confirmedProposal: GovernedActionProposal = confirmProposalTree(pending);
      const capability = syntheticOfficeActionCapability(`${pending.domain}.action_confirmed`, pending.domain);
      let confirmAnswer: string;
      if (pending.child_operations && pending.child_operations.length) {
        confirmAnswer = `Confirmed — updating ${pending.child_operations.length} task${pending.child_operations.length === 1 ? "" : "s"} now.`;
      } else {
        const populated = populatedOfficeContextSlot(context as CapabilityContext);
        const label = text((populated?.slot as any)?.title) || officeActionTitleCase(pending.target_entity_type);
        confirmAnswer = `Confirmed — updating "${label}" now.`;
      }
      const result: DomainResult = {
        status: "answered",
        answer: confirmAnswer,
        presentation_policy: resultPresentation("text"),
        metadata: { confirmations: [proposalPublicView(confirmedProposal)], pending_action_proposal: confirmedProposal },
      };
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
    // Neither confirm nor cancel. Phase 4, PR 5 -- revision accumulation.
    // A short correction ("actually make it Monday") is recognized via
    // the same-field loose parser; a message that names a DIFFERENT
    // field, whether short ("and give it to Tony") or a full phrase
    // ("assign this to Tony"), is recognized via the normal mutation
    // parser. Either way this now MERGES the change into the SAME
    // pending proposal (mergeTaskRevisionIntoProposal) instead of
    // replacing it wholesale -- "actually Tuesday" followed by "and give
    // it to Tony" lands as one proposal with both changes, not two
    // proposals where the second silently discards the first. Batch
    // proposals don't have a single task_context to revise against this
    // way -- accumulating a revision onto a batch is out of scope here;
    // skip so a short correction against a pending batch falls through
    // to normal routing instead of an incorrect reply.
    const revisionParser = REVISION_DOMAIN_INTENT_PARSER[pending.domain];
    if (revisionParser && !(pending.child_operations && pending.child_operations.length)) {
      const revisionIntent = revisionParser(message, pending.operation);
      if (revisionIntent) {
        const populated = populatedOfficeContextSlot(context as CapabilityContext);
        const label = text((populated?.slot as any)?.title) || text((populated?.slot as any)?.name) || officeActionTitleCase(pending.target_entity_type);
        // Milestone 2 -- captures the field's CURRENT live value from the
        // already-populated context slot the first time this field is
        // revised, so the multi-field diff card has a real "before" to
        // show, not just the "after" (see mergeTaskRevisionIntoProposal's
        // header note).
        const contextFieldKey = OFFICE_PROPOSAL_FIELD_TO_CONTEXT_FIELD[revisionIntent.field] || revisionIntent.field;
        const currentValue = (populated?.slot as Record<string, unknown> | undefined)?.[contextFieldKey];
        const merged = mergeTaskRevisionIntoProposal(pending, revisionIntent, "", currentValue);
        const description = describeTaskRevision(merged.proposed_state, label);
        const revisedProposal: GovernedActionProposal = { ...merged, description };
        const capability = syntheticOfficeActionCapability(`${pending.domain}.action_revised`, pending.domain);
        const result: DomainResult = {
          status: "awaiting_confirmation",
          answer: `${description} Reply "yes" to confirm, or "no" to cancel.`,
          presentation_policy: resultPresentation("approval"),
          metadata: { confirmations: [proposalPublicView(revisedProposal)], pending_action_proposal: revisedProposal },
        };
        return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------------
// Oyi Communication Actions Runtime -- conversational propose/confirm.
// Execution (CommunicationRuntime.dispatch()) happens on BACKEND itself,
// not via an Office-frontend PATCH round-trip like
// handleOfficeActionProposalTurn above -- so confirmation is a single
// server-side call, not a two-turn propose->execute->verify split. See
// communication.ts/CommunicationRuntime.ts header notes.
// ---------------------------------------------------------------------

// Part G -- every voice_call proposal carries an explicit, honest
// capability note distinguishing "Oyi dials the number" from "Oyi holds
// a live two-way conversation on the call." No AI voice/telephony
// provider is configured anywhere in this environment (confirmed by
// direct audit of both repos' env), so the second capability genuinely
// does not exist -- this note is added at PROPOSAL time (not just
// surfaced as a failure after confirm) so the distinction is never
// ambiguous to the person asking, regardless of how the request is
// phrased ("call and ask him about X" vs "call and tell him Y").
function voiceCallCapabilityNote(): string {
  const configured = communicationRuntime.adapterFor("voice_call").isConfigured();
  if (configured) return "I can dial this number, but I still can't hold a live two-way conversation on the call myself.";
  return "No calling provider is connected yet, so I can't actually place this call — I can only prepare it. I also can't hold a live conversation on a call; at most I could deliver a fixed message once a provider is connected.";
}

function draftCommunicationResult(record: CommunicationRecord, pointer: ReturnType<typeof buildPendingCommunicationPointer>, extraMetadata: Record<string, unknown> = {}): DomainResult {
  const channelLabel = record.channel === "whatsapp" ? "WhatsApp message" : record.channel === "email" ? "email" : record.channel === "voice_call" ? "call" : "message";
  const capabilityNote = record.channel === "voice_call" ? ` ${voiceCallCapabilityNote()}` : "";
  return {
    status: "awaiting_confirmation",
    answer: `Ready to send this ${channelLabel} to ${recipientDisplayAddress(record.recipient, record.channel)}.${capabilityNote} Reply "yes" to send, or "no" to cancel.`,
    presentation_policy: resultPresentation("approval"),
    blocks: [
      ...(record.channel === "voice_call" ? [{ type: "limitation", text: voiceCallCapabilityNote() }] : []),
      {
        type: "key_value",
        title: "Draft communication",
        items: [
          { label: "Channel", value: titleCaseWord(record.channel) },
          { label: "To", value: recipientDisplayAddress(record.recipient, record.channel) },
          ...(record.subject ? [{ label: "Subject", value: record.subject }] : []),
          { label: "Message", value: record.body },
        ],
      },
    ],
    metadata: { pending_communication: pointer, ...extraMetadata },
  };
}

async function planAndProposeCommunication(
  threadId: string,
  actorId: string | null,
  request: CommunicationRequest,
  extraMetadata: Record<string, unknown> = {}
): Promise<DomainResult> {
  const plan = await communicationRuntime.plan(request);
  if (plan.status === "clarification_required") {
    return { status: "answered", answer: `I need a bit more to send that: ${plan.reason}`, presentation_policy: resultPresentation("text"), metadata: extraMetadata };
  }
  if (plan.status === "rejected") {
    return { status: "answered", answer: `I can't send that: ${humanizeFailureReason(plan.reason)}.`, presentation_policy: resultPresentation("text"), metadata: extraMetadata };
  }
  const record = plan.record;
  const pointer = buildPendingCommunicationPointer({
    communicationId: record.communication_id,
    threadId,
    actorId: actorId || "",
    channel: record.channel,
    summary: record.subject || text(record.body).slice(0, 80),
  });
  return draftCommunicationResult(record, pointer, extraMetadata);
}

type RecipientLookupOutcome =
  | { kind: "hint"; hint: Partial<CommunicationRecipient>; personContext?: ReturnType<typeof buildPersonContext> }
  | { kind: "ambiguous"; candidates: ResolvedRecipient[]; query: string }
  | { kind: "not_found"; query: string }
  | { kind: "unresolved" };

// Central recipient-token resolution: explicit address/"me" (synchronous,
// existing behaviour) -> pronoun against active person_context -> bare
// name/role phrase against Office's staff/CRM directory (async, may be
// ambiguous). Never invents a contact detail.
async function resolveCommunicationRecipient(
  recipientToken: string,
  context: CanonicalConversationRequestContext,
  threadId: string,
  actorId: string | null
): Promise<RecipientLookupOutcome> {
  const directHint = resolveCommunicationRecipientTokenHint(recipientToken, context.actor || null);
  if (directHint) return { kind: "hint", hint: directHint };

  if (isPronounToken(recipientToken)) {
    const personCtx = await loadPersonContext(threadId, actorId);
    if (!personCtx) return { kind: "unresolved" };
    return { kind: "hint", hint: recipientHintFromResolved(personCtx.recipient) };
  }

  if (isPersonLookupToken(recipientToken)) {
    const result = await resolveRecipientByQuery(recipientToken, "auto");
    if (result.status === "resolved") {
      return { kind: "hint", hint: recipientHintFromResolved(result.recipient), personContext: buildPersonContext(result.recipient) };
    }
    if (result.status === "ambiguous") return { kind: "ambiguous", candidates: result.candidates, query: recipientToken };
    return { kind: "not_found", query: recipientToken };
  }

  return { kind: "unresolved" };
}

function recipientHintFromResolved(recipient: ResolvedRecipient): Partial<CommunicationRecipient> {
  return {
    contact_id: recipient.entity_type === "contact" ? recipient.entity_id : null,
    lead_id: recipient.entity_type === "lead" ? recipient.entity_id : null,
    user_id: recipient.entity_type === "staff" ? recipient.entity_id : null,
    organization_id: recipient.organisation_id,
    name: recipient.display_name,
    email: recipient.email,
    phone: recipient.phone,
    whatsapp_phone: recipient.whatsapp,
  };
}

function disambiguationQuestion(query: string, candidates: ResolvedRecipient[]): string {
  const options = candidates
    .map((c) => (c.organisation_name ? `${c.display_name} at ${c.organisation_name}` : c.display_name || "an unnamed match"))
    .join(candidates.length > 2 ? ", " : " or ");
  return `I found ${candidates.length} ${candidates.length === 1 ? "match" : "matches"} for "${query}". Do you mean ${options}?`;
}

// Phase 2 -- when a WhatsApp send failed specifically because the
// recipient is outside Meta's 24h customer-service window, offer the
// legitimate fallback (an approved template) instead of just reporting
// the provider error. Never invents a template name -- queries Meta's
// own approved list; a single match is proposed directly (still
// requires confirmation, same governed flow as any other send); 2+
// matches are named so the user can pick; 0 is reported honestly as a
// real remaining provider limitation.
async function buildTemplateRetryOffer(
  failedRecord: CommunicationRecord,
  threadId: string,
  actorId: string
): Promise<{ answerSuffix: string; extraMetadata: Record<string, unknown> }> {
  const templates = await listApprovedWhatsAppTemplates();
  if (!templates.length) {
    return { answerSuffix: " No approved WhatsApp template is available to retry with — that's a genuine provider-side limitation, not something I can work around.", extraMetadata: {} };
  }
  if (templates.length > 1) {
    const names = templates.map((t) => t.name).join(", ");
    return { answerSuffix: ` I can retry using an approved template instead — available: ${names}. Say which one to use.`, extraMetadata: {} };
  }
  const template = templates[0];
  const request: CommunicationRequest = {
    conversation_thread_id: threadId,
    actor_id: actorId,
    surface: "office_internal",
    source: "conversation",
    intent: "whatsapp_template_retry",
    channel: "whatsapp",
    recipient_hint: {
      email: failedRecord.recipient.email,
      phone: failedRecord.recipient.phone,
      whatsapp_phone: failedRecord.recipient.whatsapp_phone,
      contact_id: failedRecord.recipient.contact_id,
      lead_id: failedRecord.recipient.lead_id,
      user_id: failedRecord.recipient.user_id,
      organization_id: failedRecord.recipient.organization_id,
      name: failedRecord.recipient.name,
    },
    template_id: `${template.name}@${template.language}`,
    body: `[Approved template: ${template.name}]`,
  };
  const plan = await communicationRuntime.plan(request);
  if (plan.status !== "ready") {
    return { answerSuffix: ` I found an approved template ("${template.name}") but couldn't prepare it to resend (${plan.status === "rejected" ? humanizeFailureReason(plan.reason) : plan.reason}).`, extraMetadata: {} };
  }
  const pointer = buildPendingCommunicationPointer({
    communicationId: plan.record.communication_id,
    threadId,
    actorId,
    channel: "whatsapp",
    summary: `Template retry: ${template.name}`,
  });
  return {
    answerSuffix: ` I can retry using the approved "${template.name}" template instead. Reply "yes" to send it.`,
    extraMetadata: { pending_communication: pointer },
  };
}

async function handleCommunicationTurn(
  context: CanonicalConversationRequestContext,
  resolvedTurn: ResolvedTurn,
  tracer: ConversationTracer
): Promise<ConversationRunResult | null> {
  if (context.input.surface !== "office_internal" || !context.input.thread_id) return null;
  const threadId = context.input.thread_id;
  const actorId = context.actor?.id || null;
  const message = context.input.message;

  // 0) A disambiguation question is pending ("I found two contacts named
  // David...") -- try to match the reply before anything else. This
  // state only exists BEFORE a communication draft is created, so it
  // never overlaps with a pending_communication confirm/cancel below.
  const pendingDisambiguation = await loadPendingRecipientDisambiguation(threadId, actorId);
  if (pendingDisambiguation) {
    if (isOfficeCancellationText(message)) {
      const capability = syntheticOfficeActionCapability("communication.disambiguation_cancelled", "communications");
      const result: DomainResult = { status: "answered", answer: "Cancelled. Nothing was sent.", presentation_policy: resultPresentation("text"), metadata: { pending_recipient_disambiguation: null } };
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
    const matched = matchDisambiguationReply(message, pendingDisambiguation.candidates);
    if (!matched) {
      const capability = syntheticOfficeActionCapability("communication.disambiguation_unresolved", "communications");
      const result: DomainResult = {
        status: "answered",
        answer: disambiguationQuestion(pendingDisambiguation.query, pendingDisambiguation.candidates),
        presentation_policy: resultPresentation("text"),
      };
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
    const personCtx = buildPersonContext(matched);
    const capability = syntheticOfficeActionCapability("communication.disambiguation_resolved", "communications");
    if (!pendingDisambiguation.resume) {
      // The disambiguation was for a bare "open the X" lookup, not a
      // pending send -- just set continuity and confirm who was meant.
      const result: DomainResult = {
        status: "answered",
        answer: `Got it — ${matched.display_name}${matched.organisation_name ? ` at ${matched.organisation_name}` : ""}.`,
        presentation_policy: resultPresentation("text"),
        metadata: { resolved_person_context: personCtx, pending_recipient_disambiguation: null },
      };
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
    const request: CommunicationRequest = {
      conversation_thread_id: threadId,
      actor_id: actorId,
      surface: "office_internal",
      source: "conversation",
      intent: "office_conversation_message",
      channel: pendingDisambiguation.resume.channel as any,
      recipient_hint: recipientHintFromResolved(matched),
      subject: pendingDisambiguation.resume.subject,
      body: pendingDisambiguation.resume.body,
    };
    const result = await planAndProposeCommunication(threadId, actorId, request, { resolved_person_context: personCtx, pending_recipient_disambiguation: null });
    return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
  }

  const pending = await loadPendingCommunicationPointer(threadId, actorId);
  if (pending) {
    if (isOfficeCancellationText(message)) {
      await communicationRuntime.cancel(pending.communication_id).catch(() => null);
      const capability = syntheticOfficeActionCapability("communication.cancelled", "communications");
      const result: DomainResult = {
        status: "answered",
        answer: "Cancelled. Nothing was sent.",
        presentation_policy: resultPresentation("text"),
        metadata: { pending_communication: null },
      };
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
    if (isOfficeConfirmationText(message)) {
      const draft = await communicationRuntime.loadDraft(pending.communication_id);
      if (!draft) {
        const capability = syntheticOfficeActionCapability("communication.confirm_failed", "communications");
        const result: DomainResult = {
          status: "answered",
          answer: "I couldn't find that draft anymore — please ask me to send it again.",
          presentation_policy: resultPresentation("text"),
          metadata: { pending_communication: null },
        };
        return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
      }
      const authorized = communicationRuntime.authorize(draft, { confirmed: true, confirmationId: pending.communication_id });
      const { record: finalRecord, result: dispatchResult } = await communicationRuntime.dispatch(authorized);
      const capability = syntheticOfficeActionCapability("communication.sent", "communications");
      const channelLabel = finalRecord.channel === "whatsapp" ? "WhatsApp message" : finalRecord.channel === "email" ? "email" : "message";
      const answer =
        dispatchResult.status === "sent"
          ? `Sent. Your ${channelLabel} to ${recipientDisplayAddress(finalRecord.recipient, finalRecord.channel)} went out.`
          : `That ${channelLabel} could not be sent (${humanizeFailureReason(dispatchResult.failure_reason)}). Nothing was delivered.`;
      const result: DomainResult = {
        status: "answered",
        answer,
        presentation_policy: resultPresentation("text"),
        blocks: [
          {
            type: "status",
            label: dispatchResult.status === "sent" ? "Sent" : "Failed",
            tone: dispatchResult.status === "sent" ? "positive" : "critical",
          },
          {
            type: "key_value",
            title: "Communication",
            items: [
              { label: "Channel", value: titleCaseWord(finalRecord.channel) },
              { label: "To", value: recipientDisplayAddress(finalRecord.recipient, finalRecord.channel) },
              ...(finalRecord.subject ? [{ label: "Subject", value: finalRecord.subject }] : []),
              { label: "Status", value: titleCaseWord(finalRecord.status) },
            ],
          },
        ],
        metadata: { pending_communication: null },
      };
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
    // Revision: "actually add that the meeting is Thursday." Appends to
    // the pending draft's body rather than replacing it or being read
    // as a fresh send request -- the old draft is superseded (cancelled)
    // and re-planned with the combined body under the SAME recipient/
    // channel, so a later "yes" sends the merged content exactly once.
    const revision = parseCommunicationRevisionIntent(message);
    if (revision) {
      const draft = await communicationRuntime.loadDraft(pending.communication_id);
      if (draft) {
        await communicationRuntime.cancel(pending.communication_id).catch(() => null);
        const revisedBody = revision.mode === "shorten" ? shortenDraftBody(text(draft.body)) : `${text(draft.body)} ${revision.additionalText}`.trim();
        const request: CommunicationRequest = {
          conversation_thread_id: threadId,
          actor_id: actorId,
          surface: "office_internal",
          source: "conversation",
          intent: "office_conversation_message",
          channel: draft.channel,
          recipient_hint: { email: draft.recipient.email, phone: draft.recipient.phone, whatsapp_phone: draft.recipient.whatsapp_phone, contact_id: draft.recipient.contact_id, lead_id: draft.recipient.lead_id, user_id: draft.recipient.user_id, organization_id: draft.recipient.organization_id, name: draft.recipient.name },
          subject: draft.subject,
          body: revisedBody,
        };
        const result = await planAndProposeCommunication(threadId, actorId, request);
        const capability = syntheticOfficeActionCapability("communication.revised", "communications");
        return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
      }
    }
    // Neither confirm nor cancel while a communication is pending. If
    // this message is itself a NEW, distinct send request, the old
    // unconfirmed draft is superseded (cancelled) rather than silently
    // swallowing the new request -- otherwise a stale pending draft
    // would block every later communication turn until its 10-minute
    // TTL expires. Anything else (an unrelated question) falls through
    // to normal routing, leaving the pending draft intact.
    if (!parseCommunicationSendIntent(message)) return null;
    await communicationRuntime.cancel(pending.communication_id).catch(() => null);
  }

  // Wave 11 Oma burn-down -- the DRAFT ARTIFACT. Kept distinct from the
  // pending SEND confirmation handled above: "Draft a response." creates
  // this WITHOUT requiring confirmation; "Make it shorter." revises it in
  // place (no pending action exists yet at that point in the required
  // journey); "Send it." is what FIRST promotes it into a governed
  // pending send via planAndProposeCommunication, matching "Send it." ->
  // "Actually don't." -> "Send it." -> "Yes." exactly (cancelling the
  // pending send never touches the draft, so the second "Send it." can
  // recreate the proposal from the same draft content and target).
  const existingDraft = await loadDraftCommunication(threadId, actorId);
  if (existingDraft) {
    const draftRevision = parseCommunicationRevisionIntent(message);
    if (draftRevision) {
      const revisedBody =
        draftRevision.mode === "shorten" ? shortenDraftBody(existingDraft.body) : `${existingDraft.body} ${draftRevision.additionalText}`.trim();
      const updatedDraft = buildDraftCommunicationPointer({
        targetDomain: existingDraft.target_domain,
        targetRef: existingDraft.target_ref,
        targetLabel: existingDraft.target_label,
        channel: existingDraft.channel,
        recipientHint: existingDraft.recipient_hint,
        subject: existingDraft.subject,
        body: revisedBody,
        threadId,
        actorId: actorId || "",
      });
      const capability = syntheticOfficeActionCapability("communication.draft_revised", "communications");
      const result: DomainResult = {
        status: "answered",
        answer: `Updated the draft to ${existingDraft.target_label}: "${revisedBody}"`,
        presentation_policy: resultPresentation("text"),
        metadata: { draft_communication: updatedDraft },
      };
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
    if (isDraftSendTrigger(message) || parseCommunicationSendIntent(message)) {
      const request: CommunicationRequest = {
        conversation_thread_id: threadId,
        actor_id: actorId,
        surface: "office_internal",
        source: "conversation",
        intent: "office_conversation_message",
        channel: existingDraft.channel,
        recipient_hint: existingDraft.recipient_hint,
        subject: existingDraft.subject,
        body: existingDraft.body,
      };
      // draft_communication is passed through unchanged (not cleared) so
      // a later cancel-then-resend still has the same draft to promote.
      const result = await planAndProposeCommunication(threadId, actorId, request, { draft_communication: existingDraft });
      const capability = syntheticOfficeActionCapability("communication.draft_send_proposed", "communications");
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
    // Anything else with a live draft falls through to normal routing,
    // leaving the draft untouched -- e.g. an unrelated question shouldn't
    // silently discard work in progress.
  }

  if (!existingDraft) {
    // No pending communication (handled above) and no draft artifact --
    // a bare "make it shorter"/"add that..." revision has nothing to act
    // on. Evidence truth (Step 6): say so honestly instead of falling to
    // the generic multi-capability list, which would misrepresent an
    // absent draft as an unrecognised request.
    if (parseCommunicationRevisionIntent(message)) {
      const capability = syntheticOfficeActionCapability("communication.nothing_to_revise", "communications");
      const result: DomainResult = {
        status: "answered",
        answer: "There's nothing currently drafted to revise.",
        presentation_policy: resultPresentation("text"),
      };
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
    // A cancellation-shaped message that explicitly names sending
    // ("Actually do not send it.") with nothing pending anywhere --
    // mirrors "a bare yes without a pending action must do nothing":
    // the symmetric bare cancellation also does nothing, honestly.
    // Scoped to messages that mention sending (not the bare
    // isOfficeCancellationText pattern, which also matches plain
    // domain-redirect phrases like "No, I meant visitor requests." --
    // those must fall through to normal routing, not be swallowed here).
    if (isOfficeCancellationText(message) && /\bsend\b/i.test(message)) {
      const capability = syntheticOfficeActionCapability("communication.nothing_pending_to_cancel", "communications");
      const result: DomainResult = {
        status: "answered",
        answer: "There's nothing pending to cancel.",
        presentation_policy: resultPresentation("text"),
      };
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
  }

  if (!existingDraft && parseDraftRequestIntent(message)) {
    // "Tell me about the second one." -> "Draft a response." must resolve
    // against the SAME authorised lead, never an unrelated result set --
    // resultSetContext.ts's own selected_object_ref for the crm domain is
    // the existing, generic "which single record is active" signal
    // (shared with Consumer/Facility) and already covers this; CRM is
    // deliberately excluded from officeConversationContext.ts's slot
    // system (its comment: crm_context "reads operational_snapshot, not a
    // single selected record"), so no new slot-based active-context
    // mechanism is introduced here -- this proves the existing contract
    // is sufficient rather than mechanically copying Osa's
    // public_opportunity_objective pattern into Office.
    const { resultSets } = await loadThreadResultSetsContext(threadId);
    const selected = resultSets.crm?.selected_object_ref || null;
    if (!selected || selected.object_type !== "lead") {
      const capability = syntheticOfficeActionCapability("communication.draft_no_target", "communications");
      const result: DomainResult = {
        status: "answered",
        answer: "I don't have a specific lead selected to draft a response for — tell me which lead first.",
        presentation_policy: resultPresentation("text"),
      };
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
    // Contact info can't flow through ResultSetObjectRef.attributes (its
    // ATTRIBUTE_KEYS whitelist deliberately has no email/phone -- a
    // shared cross-domain constant, not touched here) -- re-fetch the
    // full lead record from the same operational_snapshot evidence the
    // list read itself used, keyed by the selected ref's canonical_id.
    const snapshot = officeSnapshot(context as CapabilityContext);
    const leadRecord = snapshot?.leads?.needing_attention.find((lead) => lead.id === selected.canonical_id) || null;
    const email = leadRecord?.email || null;
    if (!email) {
      const capability = syntheticOfficeActionCapability("communication.draft_missing_contact", "communications");
      const result: DomainResult = {
        status: "answered",
        answer: `I don't have a verified email on file for ${selected.label} — I can't draft a response without a contact method.`,
        presentation_policy: resultPresentation("text"),
      };
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
    const reasonClause = leadRecord?.reason ? ` I understand ${leadRecord.reason.toLowerCase()}.` : "";
    const body = `Hi ${selected.label},\n\nFollowing up on your enquiry.${reasonClause} Let me know if you have any questions or would like to schedule a call.\n\nBest regards.`;
    const draft = buildDraftCommunicationPointer({
      targetDomain: "crm",
      targetRef: selected.canonical_id,
      targetLabel: selected.label,
      channel: "email",
      recipientHint: { email, lead_id: selected.canonical_id, name: selected.label },
      subject: "Following up",
      body,
      threadId,
      actorId: actorId || "",
    });
    const capability = syntheticOfficeActionCapability("communication.draft_created", "communications");
    const result: DomainResult = {
      status: "answered",
      answer: `Here's a draft to ${selected.label}: "${body}"`,
      presentation_policy: resultPresentation("text"),
      metadata: { draft_communication: draft },
    };
    return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
  }

  // Programme B -- "Show me everyone who replied today." An aggregate
  // business view across every contact, rendered as a table, not a wall
  // of prose (per the spec's own example).
  if (isRepliedTodayQuery(message)) {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const replies = await communicationRuntime.inboundRepliesSince(startOfToday.toISOString(), 30);
    const capability = syntheticOfficeActionCapability("communication.replied_today_query", "communications");
    if (!replies.length) {
      const result: DomainResult = { status: "answered", answer: "No one has replied yet today.", presentation_policy: resultPresentation("text") };
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
    const rows = replies.map((r) => ({
      id: r.communication_id,
      person: r.recipient.name || recipientDisplayAddress(r.recipient, r.channel),
      channel: titleCaseWord(r.channel),
      received: r.delivered_at || r.created_at,
      outcome: r.outcome_classification ? titleCaseWord(r.outcome_classification) : "—",
    }));
    const result: DomainResult = {
      status: "answered",
      answer: `${replies.length} ${replies.length === 1 ? "person has" : "people have"} replied today.`,
      presentation_policy: resultPresentation("table"),
      blocks: [
        {
          type: "record_list",
          title: "Today's replies",
          columns: [
            { key: "person", label: "Person" },
            { key: "channel", label: "Channel" },
            { key: "received", label: "Received" },
            { key: "outcome", label: "Outcome" },
          ],
          rows,
          total_count: rows.length,
        },
      ],
    };
    return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
  }

  // Programme G -- call-specific status queries and "calls made today."
  if (isCallsTodayQuery(message)) {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const calls = await communicationRuntime.outboundCallsSince(startOfToday.toISOString(), 30);
    const capability = syntheticOfficeActionCapability("communication.calls_today_query", "communications");
    if (!calls.length) {
      const result: DomainResult = { status: "answered", answer: "No calls have been made today.", presentation_policy: resultPresentation("text") };
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
    const rows = calls.map((c) => ({
      id: c.communication_id,
      person: c.recipient.name || recipientDisplayAddress(c.recipient, c.channel),
      status: titleCaseWord(c.status),
      outcome: c.outcome ? titleCaseWord(c.outcome) : "—",
      duration: c.delivery_metadata && typeof c.delivery_metadata.duration_seconds === "number" ? `${c.delivery_metadata.duration_seconds}s` : "—",
      time: c.sent_at || c.created_at,
    }));
    const result: DomainResult = {
      status: "answered",
      answer: `${calls.length} call${calls.length === 1 ? "" : "s"} made today.`,
      presentation_policy: resultPresentation("table"),
      blocks: [
        {
          type: "record_list",
          title: "Calls today",
          columns: [
            { key: "person", label: "Person" },
            { key: "status", label: "Status" },
            { key: "outcome", label: "Outcome" },
            { key: "duration", label: "Duration" },
            { key: "time", label: "Time" },
          ],
          rows,
          total_count: rows.length,
        },
      ],
    };
    return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
  }

  const callStatusQuery = parseCallStatusQuery(message);
  if (callStatusQuery && actorId) {
    const lastCall = await communicationRuntime.mostRecentForActor(actorId, threadId, "voice_call");
    const capability = syntheticOfficeActionCapability("communication.call_status_query", "communications");
    if (!lastCall) {
      const result: DomainResult = { status: "answered", answer: "I haven't made a call in this conversation yet.", presentation_policy: resultPresentation("text") };
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
    const durationSeconds = lastCall.delivery_metadata && typeof lastCall.delivery_metadata.duration_seconds === "number" ? lastCall.delivery_metadata.duration_seconds : null;
    let answer: string;
    if (callStatusQuery === "went_through") {
      answer = lastCall.status === "failed" ? `No -- that call failed (${humanizeFailureReason(lastCall.failure_reason)}).` : lastCall.outcome === "answered" || lastCall.outcome === "completed" ? "Yes, the call connected." : "The call was placed, but I don't have a final outcome yet.";
    } else if (callStatusQuery === "answered") {
      answer = lastCall.outcome === "answered" || lastCall.outcome === "completed" ? "Yes, they answered." : lastCall.outcome === "no_answer" ? "No, there was no answer." : lastCall.outcome === "busy" ? "No, the line was busy." : "I don't have a final outcome for that call yet.";
    } else {
      answer = durationSeconds !== null ? `${Math.floor(durationSeconds / 60)}m ${durationSeconds % 60}s.` : "I don't have a call duration recorded for that call.";
    }
    const result: DomainResult = { status: "answered", answer, presentation_policy: resultPresentation("text") };
    return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
  }

  if (isCommunicationHistoryQuery(message) && actorId) {
    const recent = await communicationRuntime.mostRecentForActor(actorId, threadId);
    const capability = syntheticOfficeActionCapability("communication.history_query", "communications");
    if (!recent) {
      const result: DomainResult = {
        status: "answered",
        answer: "I haven't sent anything in this conversation yet.",
        presentation_policy: resultPresentation("text"),
      };
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
    const to = recipientDisplayAddress(recent.recipient, recent.channel);
    let statusLine =
      recent.status === "sent"
        ? `Sent to ${to} via ${titleCaseWord(recent.channel)}.`
        : recent.status === "delivered"
        ? `Delivered to ${to} via ${titleCaseWord(recent.channel)}.`
        : recent.status === "read"
        ? `Delivered and read by ${to} via ${titleCaseWord(recent.channel)}.`
        : recent.status === "failed"
        ? `That ${titleCaseWord(recent.channel)} to ${to} failed to send (${humanizeFailureReason(recent.failure_reason)}).`
        : recent.status === "cancelled"
        ? `That ${titleCaseWord(recent.channel)} to ${to} was cancelled before it sent.`
        : `That ${titleCaseWord(recent.channel)} to ${to} is still ${titleCaseWord(recent.status)}.`;
    let templateOfferMetadata: Record<string, unknown> = {};
    if (recent.channel === "whatsapp" && recent.status === "failed" && recent.failure_reason === "template_required") {
      const offer = await buildTemplateRetryOffer(recent, threadId, actorId);
      statusLine += offer.answerSuffix;
      templateOfferMetadata = offer.extraMetadata;
    }
    const result: DomainResult = {
      status: "answered",
      answer: statusLine,
      presentation_policy: resultPresentation("text"),
      blocks: [
        {
          type: "key_value",
          title: "Last communication",
          items: [
            { label: "Channel", value: titleCaseWord(recent.channel) },
            { label: "To", value: to },
            { label: "Status", value: titleCaseWord(recent.status) },
            ...(recent.provider_message_id ? [{ label: "Provider ID", value: recent.provider_message_id }] : []),
            { label: "Sent at", value: recent.sent_at || "—" },
          ],
        },
      ],
      metadata: templateOfferMetadata,
    };
    return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
  }

  // Reply/thread queries: "has he replied?", "what did she say?", "show
  // me our WhatsApp conversation with this lead" -- answered from real
  // persisted inbound/outbound rows (Phase 5/7), never fabricated.
  const replyQuery = parseReplyOrThreadQuery(message);
  if (replyQuery && actorId) {
    let hint: Partial<CommunicationRecipient> | null = null;
    let extraMetadata: Record<string, unknown> = {};
    if (replyQuery.recipientToken) {
      const lookup = await resolveCommunicationRecipient(replyQuery.recipientToken, context, threadId, actorId);
      if (lookup.kind === "ambiguous") {
        const pointer = buildPendingRecipientDisambiguation({ threadId, actorId, query: lookup.query, candidates: lookup.candidates, resume: null });
        const capability = syntheticOfficeActionCapability("communication.disambiguation_required", "communications");
        const result: DomainResult = { status: "answered", answer: disambiguationQuestion(lookup.query, lookup.candidates), presentation_policy: resultPresentation("text"), metadata: { pending_recipient_disambiguation: pointer } };
        return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
      }
      if (lookup.kind === "not_found" || lookup.kind === "unresolved") {
        const capability = syntheticOfficeActionCapability("communication.clarification_required", "communications");
        const result: DomainResult = { status: "answered", answer: `I couldn't tell who you mean by "${replyQuery.recipientToken}".`, presentation_policy: resultPresentation("text") };
        return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
      }
      hint = lookup.hint;
      if (lookup.personContext) extraMetadata = { resolved_person_context: lookup.personContext };
    } else {
      const personCtx = await loadPersonContext(threadId, actorId);
      if (!personCtx) {
        const capability = syntheticOfficeActionCapability("communication.clarification_required", "communications");
        const result: DomainResult = { status: "answered", answer: "I don't have anyone in focus in this conversation yet — say who you mean.", presentation_policy: resultPresentation("text") };
        return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
      }
      hint = recipientHintFromResolved(personCtx.recipient);
    }
    const whatsappPhone = hint?.whatsapp_phone || hint?.phone || null;
    const capability = syntheticOfficeActionCapability("communication.reply_query", "communications");
    if (!whatsappPhone) {
      const result: DomainResult = { status: "answered", answer: "I don't have a WhatsApp number on file for them, so I can't check.", presentation_policy: resultPresentation("text"), metadata: extraMetadata };
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
    const threadReference = `whatsapp:${whatsappPhone}`;
    const thread = await communicationRuntime.getThread(threadReference, 20);
    if (replyQuery.kind === "thread_history") {
      const rows = thread.slice(0, 10).map((m) => ({
        id: m.communication_id,
        direction: titleCaseWord(m.direction),
        message: (m.body || "").slice(0, 80),
        status: titleCaseWord(m.status),
        time: m.direction === "inbound" ? m.delivered_at || m.created_at : m.sent_at || m.created_at,
      }));
      const result: DomainResult = {
        status: "answered",
        answer: rows.length ? `Here's our WhatsApp conversation with ${whatsappPhone} (${rows.length} most recent messages).` : `No WhatsApp conversation with ${whatsappPhone} yet.`,
        presentation_policy: resultPresentation("table"),
        blocks: rows.length
          ? [{ type: "record_list", title: "WhatsApp conversation", columns: [{ key: "direction", label: "Direction" }, { key: "message", label: "Message" }, { key: "status", label: "Status" }, { key: "time", label: "Time" }], rows, total_count: rows.length }]
          : [],
        metadata: extraMetadata,
      };
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
    const lastInbound = thread.find((m) => m.direction === "inbound");
    const answer =
      replyQuery.kind === "reply_status"
        ? lastInbound
          ? `Yes — they replied on WhatsApp${lastInbound.delivered_at ? ` at ${lastInbound.delivered_at}` : ""}.`
          : "No reply yet."
        : lastInbound
          ? `"${lastInbound.body}"`
          : "No reply yet, so there's nothing to show.";
    // Programme B -- a compact business-shaped card alongside the
    // natural-language answer, not a second WhatsApp-clone view: person,
    // channel, received time, classified outcome, related lead.
    const who = hint?.name || whatsappPhone;
    const blocks = lastInbound
      ? [
          {
            type: "key_value",
            title: "Communication",
            items: [
              { label: "Person", value: who },
              { label: "Channel", value: "WhatsApp" },
              { label: "Received", value: lastInbound.delivered_at || lastInbound.created_at },
              ...(lastInbound.outcome_classification ? [{ label: "Outcome", value: titleCaseWord(lastInbound.outcome_classification) }] : []),
              ...(lastInbound.recipient?.lead_id ? [{ label: "Related lead", value: lastInbound.recipient.lead_id }] : []),
            ],
          },
        ]
      : [];
    const result: DomainResult = { status: "answered", answer, presentation_policy: resultPresentation("text"), blocks, metadata: extraMetadata };
    return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
  }

  // Channel-reuse / content-reuse: "send it on WhatsApp too", "send the
  // same to Ada". Reuses the last confirmed communication's body/
  // subject (and usually its recipient) rather than requiring the user
  // to repeat the message.
  const reuseIntent = parseChannelReuseIntent(message);
  if (reuseIntent && actorId) {
    const lastSent = await communicationRuntime.mostRecentForActor(actorId, threadId);
    if (!lastSent || !lastSent.body) {
      const capability = syntheticOfficeActionCapability("communication.reuse_unavailable", "communications");
      const result: DomainResult = { status: "answered", answer: "I don't have a previous message in this conversation to reuse — tell me what to send.", presentation_policy: resultPresentation("text") };
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
    let recipientHint: Partial<CommunicationRecipient> | null = {
      email: lastSent.recipient.email, phone: lastSent.recipient.phone, whatsapp_phone: lastSent.recipient.whatsapp_phone,
      contact_id: lastSent.recipient.contact_id, lead_id: lastSent.recipient.lead_id, user_id: lastSent.recipient.user_id,
      organization_id: lastSent.recipient.organization_id, name: lastSent.recipient.name,
    };
    let extraMetadata: Record<string, unknown> = {};
    if (reuseIntent.recipientToken) {
      const lookup = await resolveCommunicationRecipient(reuseIntent.recipientToken, context, threadId, actorId);
      if (lookup.kind === "ambiguous") {
        const pointer = buildPendingRecipientDisambiguation({ threadId, actorId, query: lookup.query, candidates: lookup.candidates, resume: { channel: reuseIntent.channel, subject: lastSent.subject, body: lastSent.body } });
        const capability = syntheticOfficeActionCapability("communication.disambiguation_required", "communications");
        const result: DomainResult = { status: "answered", answer: disambiguationQuestion(lookup.query, lookup.candidates), presentation_policy: resultPresentation("text"), metadata: { pending_recipient_disambiguation: pointer } };
        return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
      }
      if (lookup.kind === "not_found" || lookup.kind === "unresolved") {
        const capability = syntheticOfficeActionCapability("communication.clarification_required", "communications");
        const result: DomainResult = { status: "answered", answer: `I couldn't find "${reuseIntent.recipientToken}" — give me an explicit email address or phone number instead.`, presentation_policy: resultPresentation("text") };
        return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
      }
      recipientHint = lookup.hint;
      if (lookup.personContext) extraMetadata = { resolved_person_context: lookup.personContext };
    }
    const request: CommunicationRequest = {
      conversation_thread_id: threadId, actor_id: actorId, surface: "office_internal", source: "conversation",
      intent: "office_conversation_message", channel: reuseIntent.channel, recipient_hint: recipientHint,
      subject: lastSent.subject, body: lastSent.body,
    };
    const result = await planAndProposeCommunication(threadId, actorId, request, extraMetadata);
    const capability = syntheticOfficeActionCapability("communication.proposed", "communications");
    return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
  }

  // Person lookup: "Open the Daniel lead." / "Who is David Okoro?" --
  // resolves and sets continuity without sending anything.
  const lookupIntent = parsePersonLookupIntent(message);
  if (lookupIntent) {
    const lookupResult = await resolveRecipientByQuery(lookupIntent.query, lookupIntent.queryType);
    const capability = syntheticOfficeActionCapability("communication.person_lookup", "communications");
    if (lookupResult.status === "resolved") {
      const personCtx = buildPersonContext(lookupResult.recipient);
      const r = lookupResult.recipient;
      const summary = [r.organisation_name ? `Company: ${r.organisation_name}` : null, r.email ? `Email: ${r.email}` : null, (r.whatsapp || r.phone) ? `Phone: ${r.whatsapp || r.phone}` : null].filter(Boolean).join(" · ");
      const result: DomainResult = {
        status: "answered",
        answer: `${r.display_name}${summary ? ` — ${summary}` : ""}`,
        presentation_policy: resultPresentation("text"),
        metadata: { resolved_person_context: personCtx },
      };
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
    if (lookupResult.status === "ambiguous" && actorId) {
      const pointer = buildPendingRecipientDisambiguation({ threadId, actorId, query: lookupIntent.query, candidates: lookupResult.candidates, resume: null });
      const result: DomainResult = { status: "answered", answer: disambiguationQuestion(lookupIntent.query, lookupResult.candidates), presentation_policy: resultPresentation("text"), metadata: { pending_recipient_disambiguation: pointer } };
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
    const result: DomainResult = { status: "answered", answer: `I couldn't find "${lookupIntent.query}" in the staff directory or CRM.`, presentation_policy: resultPresentation("text") };
    return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
  }

  const intent = parseCommunicationSendIntent(message);
  if (!intent) return null;

  const lookup = await resolveCommunicationRecipient(intent.recipientToken, context, threadId, actorId);
  if (lookup.kind === "unresolved" || lookup.kind === "not_found") {
    const capability = syntheticOfficeActionCapability("communication.clarification_required", "communications");
    const result: DomainResult = {
      status: "answered",
      answer: lookup.kind === "not_found"
        ? `I couldn't find "${intent.recipientToken}" in the staff directory or CRM. Give me an explicit email address or phone number instead.`
        : `I couldn't tell who to send that to. Give me an explicit email address or phone number (e.g. "email idoko@ochiga.com.ng saying ...").`,
      presentation_policy: resultPresentation("text"),
      ...(lookup.kind === "unresolved" ? { blocks: [{ type: "limitation", text: "\"him/her/them\" only resolves once a person has been identified earlier in this conversation (e.g. by opening a lead or naming them explicitly)." }] } : {}),
    };
    return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
  }
  if (lookup.kind === "ambiguous") {
    if (!actorId) return null;
    const subject = intent.body.length > 60 ? `${intent.body.slice(0, 57)}...` : intent.body;
    const pointer = buildPendingRecipientDisambiguation({ threadId, actorId, query: lookup.query, candidates: lookup.candidates, resume: { channel: intent.channel, subject, body: intent.body } });
    const capability = syntheticOfficeActionCapability("communication.disambiguation_required", "communications");
    const result: DomainResult = { status: "answered", answer: disambiguationQuestion(lookup.query, lookup.candidates), presentation_policy: resultPresentation("text"), metadata: { pending_recipient_disambiguation: pointer } };
    return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
  }

  const request: CommunicationRequest = {
    conversation_thread_id: threadId,
    actor_id: actorId,
    surface: "office_internal",
    source: "conversation",
    intent: "office_conversation_message",
    channel: intent.channel,
    recipient_hint: lookup.hint,
    subject: intent.body.length > 60 ? `${intent.body.slice(0, 57)}...` : intent.body,
    body: intent.body,
  };
  const extraMetadata = lookup.personContext ? { resolved_person_context: lookup.personContext } : {};
  const result = await planAndProposeCommunication(threadId, actorId, request, extraMetadata);
  const capability = syntheticOfficeActionCapability("communication.proposed", "communications");
  return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
}

// ---------------------------------------------------------------------
// Oyi Autonomous Work Runtime -- conversational goal propose/confirm,
// status queries, and safety controls. Orchestrates the EXISTING
// CommunicationRuntime/recipient-resolution/scheduler machinery (via
// goalRuntime/goalEvaluator/goalScheduler) rather than duplicating any
// of it -- this function only ever builds a plan and a pointer; actual
// execution happens on the scheduler tick or an event-driven wake, same
// as an automation. Same precedence tier as handleCommunicationTurn
// above (checked right after it in run()).
// ---------------------------------------------------------------------

function recipientLabelFromTargetEntities(t: GoalTargetEntities): string {
  return t.name || t.email || t.whatsapp_phone || t.phone || "them";
}

function describeGoalPlanSteps(plan: GoalPlanStep[]): string {
  return plan
    .map((s, i) => {
      if (s.action_type === "escalate") return `${i + 1}. escalate to you`;
      const waitLabel = s.wait_hours === 0 ? "now" : s.wait_hours % 24 === 0 ? `after ${s.wait_hours / 24} day${s.wait_hours / 24 === 1 ? "" : "s"}` : `after ${s.wait_hours} hours`;
      return `${i + 1}. ${titleCaseWord(s.channel)} ${waitLabel}`;
    })
    .join(", ");
}

function goalStatusSummaryLine(goal: GoalRecord, who: string): string {
  if (goal.status === "completed") return `Done — the follow-up with ${who} completed. ${goal.completion_reason || ""}`.trim();
  if (goal.status === "cancelled") return `That follow-up with ${who} was cancelled. ${goal.completion_reason || ""}`.trim();
  if (goal.status === "expired") return `That follow-up with ${who} expired before it succeeded. ${goal.completion_reason || ""}`.trim();
  if (goal.status === "blocked" || goal.status === "needs_human") return `That follow-up with ${who} needs your attention. ${goal.completion_reason || ""}`.trim();
  if (goal.status === "paused") return `Paused — I'm not currently following up with ${who}.`;
  const step = goal.plan[goal.current_step_index];
  return `Still in progress — ${goal.attempts_completed} of ${goal.max_attempts} attempts so far${step ? `, next up: ${titleCaseWord(step.channel)}` : ""}.`;
}

// Builds the staged plan itself: an explicit "email now, then whatsapp
// in 2 days" phrase wins outright; otherwise a single-channel repeating
// plan on the recipient's best verified contact method (SAME priority
// CommunicationRuntime.resolveChannel("auto", ...) already uses for a
// one-off send), recurring on the parsed/default interval, up to a
// bounded number of attempts.
function buildGoalPlanSteps(intent: GoalCreationIntent, resolvedRecipient: CommunicationRecipient): { plan: GoalPlanStep[]; maxAttempts: number } {
  const skipIf: GoalPlanStep["skip_if"] = intent.successCondition.type === "positive_reply" ? "positive_reply" : intent.successCondition.type === "reply_received" ? "reply_received" : null;
  const firstBody = intent.messageBody || "Just checking in — following up on this.";
  const laterBody = intent.messageBody ? `Following up again: ${intent.messageBody}` : "Just checking in again.";

  let channelSteps: StagedChannelStep[];
  if (intent.stagedPlan) {
    channelSteps = intent.stagedPlan;
  } else {
    const defaultChannel = intent.requestedChannel || communicationRuntime.resolveChannel("auto", resolvedRecipient) || "email";
    const waitHours = intent.recurrenceHours || 48;
    channelSteps = Array.from({ length: 5 }, (_, i) => ({ channel: defaultChannel as GoalPlanStep["channel"], waitHours: i === 0 ? 0 : waitHours }));
  }

  const plan: GoalPlanStep[] = channelSteps.map((step, index) => ({
    step_index: index,
    channel: step.channel,
    action_type: "send_communication",
    body: index === 0 ? firstBody : laterBody,
    wait_hours: step.waitHours,
    skip_if: skipIf,
    status: "pending",
    executed_at: null,
    result: null,
  }));

  if (intent.escalateAtEnd) {
    plan.push({
      step_index: plan.length,
      channel: "escalation",
      action_type: "escalate",
      body: null,
      wait_hours: plan.length ? plan[plan.length - 1].wait_hours : 0,
      skip_if: null,
      status: "pending",
      executed_at: null,
      result: null,
    });
  }

  // A genuine safety cap distinct from "how many steps are in my plan" --
  // headroom so the plan's own final step (including a trailing escalate,
  // which evaluateGoal() never counts against attempts_completed) is
  // always reachable before the hard attempts cap fires prematurely.
  const maxAttempts = plan.filter((s) => s.action_type !== "escalate").length + 1;
  return { plan, maxAttempts };
}

function draftGoalResult(goal: GoalRecord, pointer: ReturnType<typeof buildPendingGoalPointer>, extraMetadata: Record<string, unknown> = {}): DomainResult {
  const who = recipientLabelFromTargetEntities(goal.target_entities);
  const successLabel = goal.success_condition.type === "positive_reply" ? "a positive reply" : goal.success_condition.type === "reply_received" ? "a reply" : "you tell me it's done";
  const planLabel = describeGoalPlanSteps(goal.plan);
  const hasCallStep = goal.plan.some((s) => s.channel === "voice_call");
  const capabilityNote = hasCallStep ? ` ${voiceCallCapabilityNote()}` : "";
  return {
    status: "awaiting_confirmation",
    answer: `Ready to start following up with ${who} until ${successLabel}. Plan: ${planLabel}${goal.schedule.deadline ? `, deadline ${goal.schedule.deadline}` : ""}.${capabilityNote} Reply "yes" to start, or "no" to cancel.`,
    presentation_policy: resultPresentation("approval"),
    blocks: [
      ...(hasCallStep ? [{ type: "limitation", text: voiceCallCapabilityNote() }] : []),
      {
        type: "key_value",
        title: "Follow-up goal",
        items: [
          { label: "Target", value: who },
          { label: "Success condition", value: successLabel },
          { label: "Plan", value: planLabel },
          ...(goal.schedule.deadline ? [{ label: "Deadline", value: goal.schedule.deadline }] : []),
        ],
      },
    ],
    metadata: { pending_goal: pointer, ...extraMetadata },
  };
}

// Resolves which goal a control/query turn is about: an explicit
// recipient token is matched against every non-terminal goal's own
// target_entities (reusing resolveCommunicationRecipient -- the SAME
// directory/CRM/pronoun resolution every communication turn already
// uses); no token falls back to thread continuity (the goal just
// discussed in this conversation), mirroring personContext.ts's own
// pronoun-continuity reasoning.
async function findGoalForControlOrQuery(
  recipientToken: string | null,
  context: CanonicalConversationRequestContext,
  threadId: string,
  actorId: string
): Promise<GoalRecord | null> {
  if (!recipientToken) return goalRuntime.mostRecentForThread(actorId, threadId);
  const lookup = await resolveCommunicationRecipient(recipientToken, context, threadId, actorId);
  if (lookup.kind !== "hint") return goalRuntime.mostRecentForThread(actorId, threadId);
  const hint = lookup.hint;
  // Deliberately unfiltered by status: a query turn ("how's it going?")
  // needs to find a goal that JUST completed/was cancelled in this same
  // conversation, not only an in-progress one -- the control-intent
  // caller already rejects a terminal match with its own clear message,
  // so narrowing the candidate pool here would only break that case.
  const candidates = await goalRuntime.listForActor(actorId, undefined);
  return (
    candidates.find(
      (g) =>
        (hint.lead_id && g.target_entities.lead_id === hint.lead_id) ||
        (hint.contact_id && g.target_entities.contact_id === hint.contact_id) ||
        (hint.user_id && g.target_entities.user_id === hint.user_id) ||
        (hint.email && g.target_entities.email === hint.email) ||
        (hint.whatsapp_phone && g.target_entities.whatsapp_phone === hint.whatsapp_phone) ||
        (hint.phone && g.target_entities.phone === hint.phone)
    ) || null
  );
}

// Wave 11 Oma burn-down -- "Create a follow-up for Friday." officeAction
// Proposal.ts's governed-mutation system (status_transition/reassign_
// owner/change_due_date) only ever operates on EXISTING records; there is
// no "create" operation anywhere in it, and Backend has no direct write
// path into Office's CRM/task store to originate a brand-new record (see
// officeSnapshot()'s header notes -- Office snapshots are read-only
// evidence). Building a genuine create-capable governed action would mean
// inventing a new execution path with no real adapter behind it, which is
// exactly the kind of half-finished capability and One-Core redesign this
// burn-down must not do. The honest answer: say plainly that creation
// isn't supported yet and name the real path (Office directly), the same
// pattern already used for unsupported reads (e.g. reports.period_
// summary.read's "I can't confirm it from an enabled capability yet").
const TASK_CREATE_REQUEST_PATTERN = /^(?:please\s+)?create\s+(?:a|an)?\s*(?:follow-?up|task|reminder)\b/i;

async function handleTaskCreationRequestTurn(
  context: CanonicalConversationRequestContext,
  resolvedTurn: ResolvedTurn,
  tracer: ConversationTracer
): Promise<ConversationRunResult | null> {
  if (context.input.surface !== "office_internal") return null;
  if (!TASK_CREATE_REQUEST_PATTERN.test(text(context.input.message))) return null;
  const capability = syntheticOfficeActionCapability("office_tasks.create_unsupported", "office_tasks");
  const result: DomainResult = {
    status: "answered",
    answer: "I can't create new tasks or follow-ups yet — I can only update existing ones (status, owner, or due date). Please create this follow-up directly in Office.",
    presentation_policy: resultPresentation("text"),
  };
  return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
}

// Wave 11 Oma burn-down -- "A bare yes without a pending action must do
// nothing." handleOfficeActionProposalTurn, handleCommunicationTurn and
// handleGoalConversationTurn each already return null the moment nothing
// of theirs is pending, so reaching this point means there is genuinely
// no pending action anywhere. A bare "Yes."/"Confirm." already does
// nothing (no mutation executes either way) -- this only replaces the
// generic multi-capability dump with an honest, specific statement that
// there's nothing to confirm, the same evidence-truth treatment already
// given to a bare cancellation in handleCommunicationTurn.
async function handleBareConfirmationNothingPendingTurn(
  context: CanonicalConversationRequestContext,
  resolvedTurn: ResolvedTurn
): Promise<ConversationRunResult | null> {
  if (context.input.surface !== "office_internal" || !context.input.thread_id) return null;
  if (!isOfficeConfirmationText(context.input.message)) return null;
  // Plan review / automation suggestion confirmations are single-shot --
  // the client resends the full context each time rather than the server
  // remembering a pending pointer -- so they don't show up in any of the
  // pending-action checks above and must not be preempted here.
  const requestContext = context.input.context as Record<string, unknown> | null;
  if (requestContext && (requestContext.plan_review_context || requestContext.automation_suggestion_context)) return null;
  const capability = syntheticOfficeActionCapability("office.nothing_pending_to_confirm", "office_tasks");
  const result: DomainResult = {
    status: "answered",
    answer: "There's nothing pending to confirm.",
    presentation_policy: resultPresentation("text"),
  };
  return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
}

// Wave 11 Consumer burn-down -- "Give me the short version." is a
// generic condense-the-previous-answer request, not tied to any one
// domain/capability, so it has no result set to reason over the way a
// list-shaped follow-up does. The only durable record of "the previous
// answer" is the thread's own persisted assistant message, so this reads
// that directly rather than inventing a second place to remember it.
// Reuses shortenDraftBody (communicationIntentParser.ts) -- the same
// pure condensing logic already used for Office communication drafts,
// not Office-specific in what it does.
const SHORT_VERSION_REQUEST_PATTERN = /^(?:please\s+)?(?:give me the short(?:er)? version|make (?:it|that) shorter|shorter version)[.!]*$/i;

async function handleShortVersionRequestTurn(
  context: CanonicalConversationRequestContext,
  resolvedTurn: ResolvedTurn
): Promise<ConversationRunResult | null> {
  if (context.input.surface !== "consumer" || !context.input.thread_id) return null;
  if (!SHORT_VERSION_REQUEST_PATTERN.test(text(context.input.message))) return null;
  const capability = syntheticOfficeActionCapability("consumer.short_version", "global");
  const { data, error } = await supabaseAdmin
    .from("oyi_conversation_messages")
    .select("content")
    .eq("thread_id", context.input.thread_id)
    .eq("role", "assistant")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const previousAnswer = !error && data ? text((data as any).content) : "";
  if (!previousAnswer) {
    const result: DomainResult = {
      status: "answered",
      answer: "I don't have a previous answer in this conversation to shorten.",
      presentation_policy: resultPresentation("text"),
    };
    return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
  }
  const result: DomainResult = {
    status: "answered",
    answer: shortenDraftBody(previousAnswer),
    presentation_policy: resultPresentation("text"),
  };
  return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
}

async function handleGoalConversationTurn(
  context: CanonicalConversationRequestContext,
  resolvedTurn: ResolvedTurn,
  tracer: ConversationTracer
): Promise<ConversationRunResult | null> {
  if (context.input.surface !== "office_internal" || !context.input.thread_id) return null;
  const threadId = context.input.thread_id;
  const actorId = context.actor?.id || null;
  const message = context.input.message;

  // 0) A pending (unconfirmed) goal proposal -- same propose->confirm
  // split as a communication draft, TTL-bound pointer in thread metadata.
  const pendingGoal = await loadPendingGoalPointer(threadId, actorId);
  if (pendingGoal) {
    if (isOfficeCancellationText(message)) {
      const goal = await goalRuntime.get(pendingGoal.goal_id);
      if (goal) await goalRuntime.persist({ ...goal, status: "cancelled", completion_reason: "Cancelled before starting.", next_evaluation_at: null });
      const capability = syntheticOfficeActionCapability("goal.cancelled", "communications");
      const result: DomainResult = { status: "answered", answer: "Cancelled. I won't follow up.", presentation_policy: resultPresentation("text"), metadata: { pending_goal: null } };
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
    if (isOfficeConfirmationText(message)) {
      const goal = await goalRuntime.get(pendingGoal.goal_id);
      if (!goal || goal.status !== "proposed") {
        const capability = syntheticOfficeActionCapability("goal.confirm_failed", "communications");
        const result: DomainResult = { status: "answered", answer: "I couldn't find that follow-up plan anymore — please ask me to set it up again.", presentation_policy: resultPresentation("text"), metadata: { pending_goal: null } };
        return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
      }
      // next_evaluation_at = now, not an inline dispatch here -- the
      // scheduler tick picks it up within 30s, the SAME exactly-once CAS
      // claim path a scheduled automation run already goes through.
      const activated = await goalRuntime.persist({ ...goal, status: "active", next_evaluation_at: new Date().toISOString() });
      const capability = syntheticOfficeActionCapability("goal.started", "communications");
      const result: DomainResult = {
        status: "answered",
        answer: `Started. I'll follow up with ${recipientLabelFromTargetEntities(activated.target_entities)}: ${describeGoalPlanSteps(activated.plan)}.`,
        presentation_policy: resultPresentation("text"),
        blocks: [{ type: "status", label: "Active", tone: "positive" }],
        metadata: { pending_goal: null },
      };
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
    // Neither confirm nor cancel. A genuinely new, distinct goal-creation
    // request supersedes the stale draft (same rule handleCommunicationTurn
    // applies to a pending communication) -- anything else falls through
    // with the draft left intact.
    if (!parseGoalCreationIntent(message)) return null;
    const stale = await goalRuntime.get(pendingGoal.goal_id);
    if (stale) await goalRuntime.persist({ ...stale, status: "cancelled", completion_reason: "Superseded by a new follow-up request.", next_evaluation_at: null });
  }

  // 1) Safety controls (Part N) -- pause/resume/cancel/channel changes.
  // Checked before status queries and creation so "stop contacting him"
  // never gets misread as a new follow-up request.
  const controlIntent = parseGoalControlIntent(message);
  if (controlIntent && actorId) {
    const goal = await findGoalForControlOrQuery(controlIntent.recipientToken, context, threadId, actorId);
    const capability = syntheticOfficeActionCapability(`goal.control_${controlIntent.kind}`, "communications");
    if (!goal) {
      const result: DomainResult = { status: "answered", answer: "I don't have an active follow-up in focus to change — say who you mean.", presentation_policy: resultPresentation("text") };
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
    const who = recipientLabelFromTargetEntities(goal.target_entities);
    if (GOAL_TERMINAL_STATUSES.includes(goal.status)) {
      const result: DomainResult = { status: "answered", answer: `That follow-up with ${who} has already ${goal.status === "completed" ? "finished" : goal.status}.`, presentation_policy: resultPresentation("text") };
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
    if (controlIntent.kind === "pause") {
      if (goal.status === "paused") {
        const result: DomainResult = { status: "answered", answer: `That follow-up with ${who} is already paused.`, presentation_policy: resultPresentation("text") };
        return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
      }
      await goalRuntime.persist({ ...goal, status: "paused", next_evaluation_at: null });
      const result: DomainResult = { status: "answered", answer: `Paused. I won't follow up with ${who} until you resume it.`, presentation_policy: resultPresentation("text"), blocks: [{ type: "status", label: "Paused", tone: "neutral" }] };
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
    if (controlIntent.kind === "resume") {
      if (goal.status !== "paused") {
        const result: DomainResult = { status: "answered", answer: `That follow-up with ${who} isn't paused.`, presentation_policy: resultPresentation("text") };
        return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
      }
      await goalRuntime.persist({ ...goal, status: "active", next_evaluation_at: new Date().toISOString() });
      const result: DomainResult = { status: "answered", answer: `Resumed. I'll pick up following up with ${who} shortly.`, presentation_policy: resultPresentation("text"), blocks: [{ type: "status", label: "Active", tone: "positive" }] };
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
    if (controlIntent.kind === "cancel") {
      await goalRuntime.persist({ ...goal, status: "cancelled", completion_reason: "Cancelled by request.", next_evaluation_at: null });
      const result: DomainResult = { status: "answered", answer: `Stopped. I won't contact ${who} again as part of this follow-up.`, presentation_policy: resultPresentation("text"), blocks: [{ type: "status", label: "Cancelled", tone: "neutral" }] };
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
    // restrict_to_channel / block_channel -- narrows the channel rather
    // than stopping the goal outright; any not-yet-executed plan step on
    // a now-disallowed channel is skipped, and the goal is re-checked
    // immediately so the effect is visible right away, not after the
    // next scheduled wait.
    const allowed =
      controlIntent.kind === "restrict_to_channel"
        ? [controlIntent.channel]
        : goal.communication_preferences.allowed_channels.filter((c) => c !== controlIntent.channel);
    const now = new Date().toISOString();
    const updatedPlan = goal.plan.map((step) =>
      (step.status === "pending" || step.status === "due") && step.action_type !== "escalate" && !allowed.includes(step.channel)
        ? { ...step, status: "skipped" as const, executed_at: now, result: { ok: false, detail: `Skipped: ${step.channel} no longer allowed for this follow-up.` } }
        : step
    );
    await goalRuntime.persist({
      ...goal,
      plan: updatedPlan,
      communication_preferences: { ...goal.communication_preferences, allowed_channels: allowed },
      next_evaluation_at: now,
    });
    const answer =
      controlIntent.kind === "restrict_to_channel"
        ? `Got it — I'll only reach ${who} by ${titleCaseWord(controlIntent.channel)} from now on.`
        : `Got it — I won't ${controlIntent.channel === "voice_call" ? "call" : titleCaseWord(controlIntent.channel).toLowerCase()} ${who} again.`;
    const result: DomainResult = { status: "answered", answer, presentation_policy: resultPresentation("text") };
    return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
  }

  // 1b) "Which leads have not replied?" -- Programme B, reusing the SAME
  // goal-list mechanism filtered to goals with no inbound reply yet,
  // rather than a new aggregate query system. Checked before the
  // general list query since its phrasing is a subset/superset overlap
  // risk otherwise.
  if (isNoReplyGoalsQuery(message) && actorId) {
    const allGoals = await goalRuntime.listForActor(actorId, undefined, [...GOAL_DUE_STATUSES, "paused"]);
    const goals = allGoals.filter((g) => !g.observations.some((o) => o.kind === "inbound_reply"));
    const capability = syntheticOfficeActionCapability("goal.no_reply_query", "communications");
    if (!goals.length) {
      const result: DomainResult = { status: "answered", answer: "Everyone you're following up with has replied.", presentation_policy: resultPresentation("text") };
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
    const rows = goals.map((g) => ({
      id: g.id,
      target: recipientLabelFromTargetEntities(g.target_entities),
      status: titleCaseWord(g.status),
      attempts: `${g.attempts_completed}/${g.max_attempts}`,
    }));
    const result: DomainResult = {
      status: "answered",
      answer: `${goals.length} ${goals.length === 1 ? "person hasn't" : "people haven't"} replied yet.`,
      presentation_policy: resultPresentation("table"),
      blocks: [
        {
          type: "record_list",
          title: "No reply yet",
          columns: [
            { key: "target", label: "Target" },
            { key: "status", label: "Status" },
            { key: "attempts", label: "Attempts" },
          ],
          rows,
          total_count: rows.length,
        },
      ],
    };
    return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
  }

  // 2) List query -- "show me my active follow-ups" (Part M: visibility
  // through this SAME existing office_internal chat surface, no new
  // dashboard). Checked before the single-goal query below so a bare
  // "show me my follow-ups" is never misread as asking about one
  // specific goal.
  if (isGoalListQuery(message) && actorId) {
    const goals = await goalRuntime.listForActor(actorId, undefined, [...GOAL_DUE_STATUSES, "paused"]);
    const capability = syntheticOfficeActionCapability("goal.list_query", "communications");
    if (!goals.length) {
      const result: DomainResult = { status: "answered", answer: "You don't have any active follow-ups right now.", presentation_policy: resultPresentation("text") };
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
    const rows = goals.map((g) => {
      const step = g.plan[g.current_step_index];
      return {
        id: g.id,
        target: recipientLabelFromTargetEntities(g.target_entities),
        status: titleCaseWord(g.status),
        attempts: `${g.attempts_completed}/${g.max_attempts}`,
        next: g.status === "paused" ? "—" : step ? titleCaseWord(step.channel) : "—",
      };
    });
    const result: DomainResult = {
      status: "answered",
      answer: `You have ${goals.length} active follow-up${goals.length === 1 ? "" : "s"}.`,
      presentation_policy: resultPresentation("table"),
      blocks: [
        {
          type: "record_list",
          title: "Active follow-ups",
          columns: [
            { key: "target", label: "Target" },
            { key: "status", label: "Status" },
            { key: "attempts", label: "Attempts" },
            { key: "next", label: "Next step" },
          ],
          rows,
          total_count: rows.length,
        },
      ],
    };
    return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
  }

  // 3) Status queries -- "how's the follow-up with David going?".
  const queryIntent = parseGoalQueryIntent(message);
  if (queryIntent && actorId) {
    const goal = await findGoalForControlOrQuery(queryIntent.recipientToken, context, threadId, actorId);
    const capability = syntheticOfficeActionCapability("goal.status_query", "communications");
    if (!goal) {
      const result: DomainResult = { status: "answered", answer: "I don't have a follow-up goal in focus — say who you mean, or ask me to set one up.", presentation_policy: resultPresentation("text") };
      return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
    }
    const who = recipientLabelFromTargetEntities(goal.target_entities);
    const lastObservation = goal.observations.at(-1);
    const nextStep = goal.plan[goal.current_step_index];
    const showNextStep = Boolean(nextStep) && !GOAL_TERMINAL_STATUSES.includes(goal.status) && goal.status !== "paused";
    const result: DomainResult = {
      status: "answered",
      answer: goalStatusSummaryLine(goal, who),
      presentation_policy: resultPresentation("text"),
      blocks: [
        {
          type: "key_value",
          title: "Follow-up status",
          items: [
            { label: "Target", value: who },
            { label: "Status", value: titleCaseWord(goal.status) },
            { label: "Attempts", value: `${goal.attempts_completed} of ${goal.max_attempts}` },
            ...(showNextStep ? [{ label: "Next step", value: `${titleCaseWord(nextStep.channel)}${goal.next_evaluation_at ? ` around ${goal.next_evaluation_at}` : ""}` }] : []),
            ...(lastObservation ? [{ label: "Last activity", value: `${lastObservation.kind === "inbound_reply" ? "Reply received" : titleCaseWord(lastObservation.kind)} — ${lastObservation.detail.slice(0, 100)}` }] : []),
            ...(goal.completion_reason ? [{ label: "Outcome", value: goal.completion_reason }] : []),
          ],
        },
      ],
    };
    return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
  }

  // 4) A fresh goal-creation request.
  const creationIntent = parseGoalCreationIntent(message);
  if (!creationIntent || !actorId) return null;

  const lookup = await resolveCommunicationRecipient(creationIntent.recipientToken, context, threadId, actorId);
  if (lookup.kind === "unresolved" || lookup.kind === "not_found") {
    const capability = syntheticOfficeActionCapability("goal.clarification_required", "communications");
    const result: DomainResult = {
      status: "answered",
      answer:
        lookup.kind === "not_found"
          ? `I couldn't find "${creationIntent.recipientToken}" in the staff directory or CRM.`
          : `I couldn't tell who to follow up with. Give me a name, email address, or phone number.`,
      presentation_policy: resultPresentation("text"),
    };
    return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
  }
  if (lookup.kind === "ambiguous") {
    const pointer = buildPendingRecipientDisambiguation({ threadId, actorId, query: lookup.query, candidates: lookup.candidates, resume: null });
    const capability = syntheticOfficeActionCapability("goal.disambiguation_required", "communications");
    const result: DomainResult = { status: "answered", answer: disambiguationQuestion(lookup.query, lookup.candidates), presentation_policy: resultPresentation("text"), metadata: { pending_recipient_disambiguation: pointer } };
    return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
  }

  const { recipient: resolvedRecipient } = communicationRuntime.resolveRecipient(lookup.hint);
  const { plan, maxAttempts } = buildGoalPlanSteps(creationIntent, resolvedRecipient);
  if (!plan.some((s) => s.action_type !== "escalate")) {
    const capability = syntheticOfficeActionCapability("goal.channel_unresolved", "communications");
    const result: DomainResult = { status: "answered", answer: "I don't have a verified way to reach them (no email, WhatsApp, or phone on file), so I can't set up a follow-up.", presentation_policy: resultPresentation("text") };
    return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
  }

  const targetEntities: GoalTargetEntities = {
    lead_id: lookup.hint.lead_id ?? null,
    contact_id: lookup.hint.contact_id ?? null,
    user_id: lookup.hint.user_id ?? null,
    organization_id: lookup.hint.organization_id ?? null,
    name: lookup.hint.name ?? null,
    email: lookup.hint.email ?? null,
    phone: lookup.hint.phone ?? null,
    whatsapp_phone: lookup.hint.whatsapp_phone ?? null,
  };

  const goal = await goalRuntime.create({
    correlation_id: tracer.correlationId || randomUUID(),
    requesting_actor_id: actorId,
    surface: "office_internal",
    conversation_thread_id: threadId,
    organization_scope: null,
    // Wave 7 Slice 2 -- identity-chain repair. A human-initiated
    // conversational goal proposal has no canonical signal behind it --
    // NULL is the honest, deliberate answer here, not an omission.
    canonical_signal_key: null,
    objective: creationIntent.rawObjective,
    target_entities: targetEntities,
    status: "proposed",
    success_condition: creationIntent.successCondition,
    stop_condition: creationIntent.successCondition.type === "positive_reply" ? { type: "negative_reply" } : { type: "none" },
    reply_branches: creationIntent.interestedTaskTitle
      ? [{ on_outcomes: ["interested", "positive_reply"], action: "create_task", task_title: creationIntent.interestedTaskTitle }]
      : [],
    plan,
    current_step_index: 0,
    schedule: { deadline: resolveGoalDeadline(creationIntent.deadlineHint), recurrence: null, timezone: null },
    event_conditions: [],
    communication_preferences: {
      allowed_channels: Array.from(new Set(plan.filter((s) => s.action_type !== "escalate").map((s) => s.channel))),
      escalation_policy: creationIntent.escalateAtEnd ? "notify_requester" : "none",
    },
    max_attempts: maxAttempts,
    attempts_completed: 0,
    observations: [],
    evidence: [],
    linked_crm_records: {},
    linked_tasks: [],
    linked_meetings: [],
    linked_automations: [],
    linked_communication_threads: [],
    execution_history: [],
    last_evaluated_at: null,
    next_evaluation_at: null,
    completion_reason: null,
  });

  const pointer = buildPendingGoalPointer({ goalId: goal.id, threadId, actorId, summary: goal.objective });
  const extraMetadata = lookup.personContext ? { resolved_person_context: lookup.personContext } : {};
  const result = draftGoalResult(goal, pointer, extraMetadata);
  const capability = syntheticOfficeActionCapability("goal.proposed", "communications");
  return respondFromOfficeActionResult(context, resolvedTurn, capability, result);
}

function titleCaseWord(value: string) {
  return String(value || "").replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

// The recipient object often carries more than one address (a resolved
// CRM lead can have email AND whatsapp_phone AND phone at once) -- the
// address actually reachable on the record's OWN channel must be shown,
// not whichever field happens to be non-null first. A channel-reuse
// send ("send it on WhatsApp too") is exactly the case where email is
// set but the send genuinely went out over WhatsApp.
function recipientDisplayAddress(recipient: CommunicationRecord["recipient"], channel: string): string {
  if (channel === "whatsapp") return recipient.whatsapp_phone || recipient.phone || recipient.email || "—";
  if (channel === "sms" || channel === "voice_call") return recipient.phone || recipient.whatsapp_phone || recipient.email || "—";
  return recipient.email || recipient.whatsapp_phone || recipient.phone || "—";
}

function humanizeFailureReason(reason: string | null) {
  if (!reason) return "an unknown error";
  return String(reason).replace(/_/g, " ");
}

function factFromHydration(hydration: Awaited<ReturnType<typeof hydrateCanonicalTarget>>): IntelligenceFact | null {
  if (hydration.status !== "hydrated" || !hydration.object) return null;
  const record = recordOf(hydration.facts).record || {};
  const object = hydration.object;
  return {
    fact_id: `hydrated:${object.object_type}:${object.canonical_id}`,
    domain: object.source_module || "unknown",
    fact_type: object.object_type,
    scope: { estate_id: object.estate_id, home_id: object.home_id, room_id: object.room_id },
    object: { object_type: object.object_type, canonical_id: object.canonical_id, label: object.label },
    statement: "",
    value: record,
    previous_value: null,
    occurred_at: hydration.freshness || null,
    observed_at: new Date().toISOString(),
    source_type: "database",
    source_id: object.canonical_id,
    truth_state: hydration.truth_state === "unavailable" ? "unavailable" : "confirmed",
    confidence: 0.85,
    freshness: hydration.freshness || "unknown",
    privacy_class: "household_private",
    permissions: [],
    evidence: [],
  };
}

// Generic, domain-agnostic detail answer for a follow-up-resolved object.
// why/status/field intents get grounded answers (see explainAnswer.ts);
// everything else (pronoun, ordinal, attribute, "tell me more") reuses the
// EXISTING generic per-object-type state-line presentation
// (objectFallbackPresentation.ts's objectStateLine) rather than new
// per-domain "tell me more" logic, per the programme's explicit instruction.
function followUpDetailAnswer(hydration: Awaited<ReturnType<typeof hydrateCanonicalTarget>>, intent: FollowUpIntent, fact: IntelligenceFact): string {
  if (intent.type === "why") return buildExplainAnswer(fact);
  if (intent.type === "status_check" && hydration.object && ["device", "device_channel"].includes(hydration.object.object_type)) {
    return buildDeviceFollowUpAnswer({label: hydration.object.label, objectType: hydration.object.object_type,
      truth: hydration.truth_state, freshness: hydration.freshness, facts: hydration.facts,
      virtual: recordOf(hydration.object.metadata).is_virtual === true});
  }
  if (intent.type === "status_check") return buildStatusCheckAnswer(fact);
  if (intent.type === "field") return buildFieldAnswer(fact, intent.field);
  return hydration.object ? objectStateLine(hydration.object) : "I could not confirm that item right now.";
}

// Re-invokes the SAME capability that produced the previous turn's result
// set, with the current (follow-up) message as input — temporalScopeFor
// (conversationContextLayers.ts) re-derives the timeframe from the new
// message's own wording ("what about last week?"), so no per-domain
// re-query logic is needed here; this works for any capability_key.
async function handleTemporalFollowUp(context: CanonicalConversationRequestContext, resolvedTurn: ResolvedTurn, resultSet: ResultSetContext, tracer: ConversationTracer): Promise<ConversationRunResult | null> {
  const capability = resultSet.capability_key ? capabilityRegistry.get(resultSet.capability_key) : null;
  if (!capability) return null;
  const capabilityContext = { ...context, resolvedTurn, legacyFallback: () => canonicalUnavailableFallback({ ...context, resolvedTurn }, "followup_temporal") };
  const evidence = await capability.collectEvidence(capabilityContext);
  let result = await (capability.buildReadResponse ? capability.buildReadResponse(capabilityContext, evidence) : { status: "unsupported" as const, answer: "" });
  result = enforceReadResultRespectsEvidence({ capability, result: result as DomainResult, evidence, tracer });
  let response = capabilityDomainResultToConversationResponse({ context: capabilityContext, capability, result: result as DomainResult, evidence });
  response.execution = {
    ...(response.execution || {}),
    orchestrator_v2: {
      request_id: tracer.requestId,
      correlation_id: tracer.correlationId,
      runtime_id: tracer.runtimeId,
      followup: { detected: true, reference_type: "temporal_followup", source_domain: resultSet.domain, resolution_status: "resolved", fallback_used: false },
    },
  };
  response = await persistCapabilityResponse(context, response, response.truth, resolvedTurn, capability);
  tracer.finish({ thread_id: response.thread_id || null, response_state: response.persistence_saved === false ? "unsaved" : "returned" });
  return response;
}

// Bounded to utilities.spending.read per the programme's explicit priority
// ("at least real utility financial comparison works"). Re-invokes the same
// capability twice with synthetic, complementary period phrasing and diffs
// the two evidence sets — this is real evidence-backed comparison, not
// forecasting.
function complementaryPeriodPhrasing(mode: string | undefined): { current: string; previous: string } | null {
  if (mode === "this_week" || mode === "last_week") return { current: "this week", previous: "last week" };
  if (mode === "custom" || mode === "last_month") return { current: "this month", previous: "last month" };
  return null;
}

async function handleUtilityComparisonFollowUp(context: CanonicalConversationRequestContext, resolvedTurn: ResolvedTurn, resultSet: ResultSetContext, tracer: ConversationTracer): Promise<ConversationRunResult | null> {
  if (resultSet.domain !== "utilities") return null;
  const capability = capabilityRegistry.get("utilities.spending.read");
  if (!capability) return null;
  const pair = complementaryPeriodPhrasing(resultSet.timeframe?.mode);
  if (!pair) return null;
  const currentContext = { ...context, input: { ...context.input, message: `What did I spend on utilities ${pair.current}?` }, resolvedTurn, legacyFallback: () => canonicalUnavailableFallback({ ...context, resolvedTurn }, "followup_comparison") };
  const previousContext = { ...context, input: { ...context.input, message: `What did I spend on utilities ${pair.previous}?` }, resolvedTurn, legacyFallback: () => canonicalUnavailableFallback({ ...context, resolvedTurn }, "followup_comparison") };
  const [currentEvidence, previousEvidence] = await Promise.all([
    capability.collectEvidence(currentContext),
    capability.collectEvidence(previousContext),
  ]);
  const currentFacts = currentEvidence.map((item) => recordOf(item.payload).fact).filter((f): f is IntelligenceFact => Boolean(f));
  const previousFacts = previousEvidence.map((item) => recordOf(item.payload).fact).filter((f): f is IntelligenceFact => Boolean(f));
  const evidenceUnavailable = currentFacts.some((f) => f.truth_state === "unavailable") || previousFacts.some((f) => f.truth_state === "unavailable");
  const answer = evidenceUnavailable
    ? "Utility spending evidence is unavailable for one of the two periods right now, so I cannot compare them safely."
    : buildUtilitySpendingComparisonAnswer(currentFacts, previousFacts);
  const result: DomainResult = {
    status: evidenceUnavailable ? "unavailable" : (currentFacts.length || previousFacts.length) ? "answered" : "empty",
    answer,
    presentation_policy: NO_ACTIONS_TEXT_PRESENTATION,
    metadata: {
      comparison_metric: "utility_spending",
      period_a: pair.previous,
      period_b: pair.current,
      evidence_count: currentFacts.length + previousFacts.length,
      comparison_status: evidenceUnavailable ? "unavailable" : "compared",
    },
  };
  let response = capabilityDomainResultToConversationResponse({ context: currentContext, capability, result, evidence: [...currentEvidence, ...previousEvidence] });
  response.execution = {
    ...(response.execution || {}),
    orchestrator_v2: {
      request_id: tracer.requestId,
      correlation_id: tracer.correlationId,
      runtime_id: tracer.runtimeId,
      followup: { detected: true, reference_type: "comparison", source_domain: resultSet.domain, resolution_status: evidenceUnavailable ? "unavailable" : "resolved" },
    },
  };
  response = await persistCapabilityResponse(context, response, response.truth, resolvedTurn, capability);
  tracer.finish({ thread_id: response.thread_id || null, response_state: response.persistence_saved === false ? "unsaved" : "returned" });
  return response;
}

// Entry point: tries to resolve the current turn as a follow-up against the
// PREVIOUS turn's persisted result set. Returns null (never throws) when
// there's no thread, no follow-up cue, no prior result set, or resolution
// fails — callers fall through to normal capability routing (the legacy
// per-domain ordinal branches in oyiUnifiedIntelligenceService.ts remain the
// eventual fallback for anything this generic resolver can't cover yet, per
// the strangler migration approach).
function followUpCapabilityFor(resultSet: ResultSetContext): CapabilityModule {
  const capability = resultSet.capability_key ? capabilityRegistry.get(resultSet.capability_key) : null;
  return capability || syntheticFollowUpCapability(resultSet.domain);
}

async function buildAmbiguousFollowUpResponse(context: CanonicalConversationRequestContext, resolvedTurn: ResolvedTurn, resultSet: ResultSetContext, referenceType: string, candidateRefs: import("../context/resultSetContext").ResultSetObjectRef[], tracer: ConversationTracer): Promise<ConversationRunResult> {
  const candidates = clarificationCandidatesFromRefs(candidateRefs);
  const names = candidates.map((c) => c.label).filter(Boolean).slice(0, 4).join("; ");
  const result: DomainResult = {
    status: "draft",
    answer: `I found more than one match — did you mean: ${names}? Please tell me which one.`,
    presentation_policy: NO_ACTIONS_TEXT_PRESENTATION,
    metadata: { followup_ambiguous: true, candidate_count: candidates.length },
  };
  const capabilityForAdapter = followUpCapabilityFor(resultSet);

  let response = capabilityDomainResultToConversationResponse({ context: { ...context, resolvedTurn, legacyFallback: () => canonicalUnavailableFallback({ ...context, resolvedTurn }, "followup_resolution") }, capability: capabilityForAdapter, result, evidence: [] });
  response.execution = {
    ...(response.execution || {}),
    orchestrator_v2: {
      request_id: tracer.requestId,
      correlation_id: tracer.correlationId,
      runtime_id: tracer.runtimeId,
      followup: { detected: true, resolver: "canonical", reference_type: referenceType, source_domain: resultSet.domain, result_set_id: resultSet.result_set_id, candidate_count: candidates.length, resolution_status: "ambiguous" },
    },
  };
  response = await persistCapabilityResponse(context, response, response.truth, resolvedTurn, capabilityForAdapter);
  tracer.finish({ thread_id: response.thread_id || null, response_state: response.persistence_saved === false ? "unsaved" : "returned" });
  return response;
}

async function buildOutOfRangeOrdinalResponse(context: CanonicalConversationRequestContext, resolvedTurn: ResolvedTurn, resultSet: ResultSetContext, ordinal: string, tracer: ConversationTracer): Promise<ConversationRunResult> {
  const capability = followUpCapabilityFor(resultSet);
  const count = resultSet.object_refs.length;
  const result: DomainResult = {
    status: "draft",
    answer: `The current ${resultSet.domain} result has only ${count} item${count === 1 ? "" : "s"}, so there is no ${ordinal} one. Please name the item you mean or ask for a new list.`,
    presentation_policy: NO_ACTIONS_TEXT_PRESENTATION,
    metadata: { followup_out_of_range: true, result_count: count },
  };
  let response = capabilityDomainResultToConversationResponse({ context: { ...context, resolvedTurn, legacyFallback: () => canonicalUnavailableFallback({ ...context, resolvedTurn }, "followup_resolution") }, capability, result, evidence: [] });
  response.execution = { ...(response.execution || {}), orchestrator_v2: { request_id: tracer.requestId, correlation_id: tracer.correlationId, runtime_id: tracer.runtimeId, followup: { detected: true, resolver: "canonical", reference_type: "ordinal", source_domain: resultSet.domain, result_set_id: resultSet.result_set_id, result_count: count, resolution_status: "out_of_range" } } };
  response = await persistCapabilityResponse(context, response, response.truth, resolvedTurn, capability);
  tracer.finish({ thread_id: response.thread_id || null, response_state: response.persistence_saved === false ? "unsaved" : "returned" });
  return response;
}

async function resolveAndHydrateSingleObject(context: CanonicalConversationRequestContext, resolvedTurn: ResolvedTurn, resultSet: ResultSetContext, intent: FollowUpIntent, ref: import("../context/resultSetContext").ResultSetObjectRef, tracer: ConversationTracer): Promise<ConversationRunResult> {
  const capabilityForAdapter = followUpCapabilityFor(resultSet);
  // Community references require the same fresh estate-authorized evidence as
  // a normal community read, rather than a generic status-only hydration.
  if(resultSet.domain==="community"&&ref.object_type==="community_post"&&context.input.surface==="consumer"){
    const cap=capabilityRegistry.get("community.latest.read");
    const authority=cap&&capabilityService.canUse(cap.key,{actor:context.actor,oisContext:context.oisContext,surface:context.input.surface});
    const owned=context.actor?.id&&context.input.thread_id&&context.oisContext?.estate_id&&context.oisContext?.home_id
      ? await supabaseAdmin.from("oyi_conversation_threads").select("id").eq("id",context.input.thread_id).eq("user_id",context.actor.id).eq("surface","consumer").eq("estate_id",context.oisContext.estate_id).eq("home_id",context.oisContext.home_id).maybeSingle():null;
    if(cap&&cap.buildReadResponse&&authority&&authority.allowed&&owned?.data&&!owned.error){
      const turn:ResolvedTurn={...resolvedTurn,semantic_frame:{...resolvedTurn.semantic_frame,domain:"community",operation:"inspect",mutationIntent:false},domain:"community",operation:"inspect",capability_key:cap.key,target:{object_type:"community_post",canonical_id:ref.canonical_id,label:ref.label,estate_id:context.oisContext?.estate_id||null},target_source:"thread_memory"};
      const cc:CapabilityContext={...context,resolvedTurn:turn,legacyFallback:()=>canonicalUnavailableFallback({...context,resolvedTurn:turn},"community_followup")};
      const evidence=await cap.collectEvidence(cc);
      const allowed=capabilityService.assertEvidenceAllowed(cap,evidence,{actor:context.actor,oisContext:context.oisContext,surface:context.input.surface,scope:authority.scope||turn.scope});
      if(allowed.allowed){
        const result=await cap.buildReadResponse(cc,evidence) as DomainResult;
        let response=capabilityDomainResultToConversationResponse({context:cc,capability:cap,result,evidence});
        if(result.status==="answered")response.result_set={...resultSet,evidence_created_at:resultSet.evidence_created_at || resultSet.created_at,selected_object_ref:ref,source_request_id:turn.request_id,source_message:context.input.message,created_at:new Date().toISOString()} as unknown as Record<string,unknown>;
        response=await persistCapabilityResponse(context,response,response.truth,turn,cap);
        tracer.finish({thread_id:response.thread_id||null,response_state:response.persistence_saved===false?"unsaved":"returned"});
        return response;
      }
    }
    const capability=syntheticFollowUpCapability("community");
    const result:DomainResult={status:"unavailable",answer:"I cannot verify access to that community post right now.",presentation_policy:NO_ACTIONS_TEXT_PRESENTATION};
    const response=capabilityDomainResultToConversationResponse({context:{...context,resolvedTurn,legacyFallback:()=>canonicalUnavailableFallback({...context,resolvedTurn},"community_followup_denied")},capability,result,evidence:[]});
    return persistCapabilityResponse(context,response,response.truth,resolvedTurn,capability);
  }

  if(resultSet.domain==="visitors"&&isVisitorObjectType(ref.object_type)&&context.input.surface==="consumer"){
    const cap=capabilityRegistry.get("visitors.pending.read");
    const authority=cap&&capabilityService.canUse(cap.key,{actor:context.actor,oisContext:context.oisContext,surface:context.input.surface});
    const actor=context.actor,ctx=context.oisContext;
    if(cap?.buildReadResponse&&authority?.allowed&&actor?.id&&ctx?.actor_id===actor.id&&ctx.estate_id&&ctx.home_id&&context.input.thread_id){
      const owned=await supabaseAdmin.from("oyi_conversation_threads").select("id").eq("id",context.input.thread_id).eq("user_id",actor.id).eq("surface","consumer").eq("estate_id",ctx.estate_id).eq("home_id",ctx.home_id).maybeSingle();
      if(!owned.error&&owned.data&&await hasVisitorHomeAuthority(actor,ctx.estate_id,ctx.home_id)){
        const turn:ResolvedTurn={...resolvedTurn,semantic_frame:{...resolvedTurn.semantic_frame,domain:"visitors",operation:"inspect",mutationIntent:false},domain:"visitors",operation:"inspect",capability_key:cap.key,target:{object_type:"visitor_access",canonical_id:ref.canonical_id,label:ref.label,estate_id:ctx.estate_id,home_id:ctx.home_id},target_source:"thread_memory"};
        const cc:CapabilityContext={...context,resolvedTurn:turn,verifiedVisitorReferenceId:ref.canonical_id,legacyFallback:()=>canonicalUnavailableFallback({...context,resolvedTurn:turn},"visitor_followup")};
        const evidence=await cap.collectEvidence(cc);
        const allowed=capabilityService.assertEvidenceAllowed(cap,evidence,{actor,oisContext:ctx,surface:"consumer",scope:authority.scope||turn.scope});
        if(allowed.allowed){
          const result=await cap.buildReadResponse(cc,evidence) as DomainResult;
          let response=capabilityDomainResultToConversationResponse({context:cc,capability:cap,result,evidence});
          const verified=result.blocks?.some(block=>block.type==="visitor_pass")===true;
          response.execution={...(response.execution||{}),orchestrator_v2:{request_id:tracer.requestId,correlation_id:tracer.correlationId,runtime_id:tracer.runtimeId,followup:{detected:true,resolver:"canonical",reference_type:intent.type,source_domain:"visitors",result_set_id:resultSet.result_set_id,resolution_status:verified?"resolved":"unavailable",...(verified?{resolved_object_ref:ref.canonical_id,resolved_object_type:"visitor_access"}:{})}}};
          response=await persistCapabilityResponse(context,response,response.truth,turn,cap);
          tracer.finish({thread_id:response.thread_id||null,response_state:response.persistence_saved===false?"unsaved":"returned"});
          return response;
        }
      }
    }
    // Never echo a stale cached visitor label in a denial.
    const capability=syntheticFollowUpCapability("visitors");
    const result:DomainResult={status:"unavailable",answer:"I cannot confirm that visitor pass in your active scope.",presentation_policy:NO_ACTIONS_TEXT_PRESENTATION};
    const response=capabilityDomainResultToConversationResponse({context:{...context,resolvedTurn,legacyFallback:()=>canonicalUnavailableFallback({...context,resolvedTurn},"visitor_followup_denied")},capability,result,evidence:[]});
    return persistCapabilityResponse(context,response,response.truth,resolvedTurn,capability);
  }

  // Phase 4, PR 3 -- office_* result sets have no hydrateCanonicalTarget
  // path (Backend has no DB connection to Office's tables); answer
  // directly from the ref's own already-persisted label/status/
  // attributes instead of re-fetching. See officeResultSetReference.ts.
  if (isOfficeResultSetDomain(resultSet.domain, resultSet.capability_key)) {
    const fact = officeFactFromRef(ref, resultSet.domain);
    const result: DomainResult = {
      status: "answered",
      answer: officeFollowUpAnswer(ref, intent),
      presentation_policy: NO_ACTIONS_TEXT_PRESENTATION,
    };
    let officeResponse = capabilityDomainResultToConversationResponse({
      context: { ...context, resolvedTurn, legacyFallback: () => canonicalUnavailableFallback({ ...context, resolvedTurn }, "followup_resolution") },
      capability: capabilityForAdapter,
      result,
      evidence: [evidenceFromFollowUpFact(fact)],
    });
    officeResponse.facts = [fact];
    officeResponse.result_set = narrowedResultSetContext(resultSet, ref, {
      contract: { conversation_request_id: resolvedTurn.request_id, thread_id: context.input.thread_id || null, temporal_scope: resultSet.timeframe || { mode: "current", from: null, to: null } },
      message: context.input.message,
    }) as unknown as Record<string, unknown>;
    officeResponse.execution = {
      ...(officeResponse.execution || {}),
      orchestrator_v2: {
        request_id: tracer.requestId,
        correlation_id: tracer.correlationId,
        runtime_id: tracer.runtimeId,
        followup: { detected: true, resolver: "office_result_set", reference_type: intent.type, source_domain: resultSet.domain, result_set_id: resultSet.result_set_id, resolution_status: "resolved", resolved_object_ref: ref.canonical_id, resolved_object_type: ref.object_type },
      },
    };
    officeResponse = await persistCapabilityResponse(context, officeResponse, officeResponse.truth, resolvedTurn, capabilityForAdapter);
    tracer.finish({ thread_id: officeResponse.thread_id || null, response_state: officeResponse.persistence_saved === false ? "unsaved" : "returned" });
    return officeResponse;
  }
  const hydration = await hydrateCanonicalTarget({
    actor: context.actor,
    oisContext: context.oisContext,
    target: {
      objectType: ref.object_type,
      objectId: ref.canonical_id,
      objectName: ref.label,
      source: "thread_target",
      confidence: 0.9,
      ambiguous: false,
      clarificationQuestion: null,
    },
    activeContext: null,
    visibleState: null,
  });
  const fact = factFromHydration(hydration);
  const result: DomainResult = {
    status: fact ? "answered" : "unavailable",
    answer: fact ? followUpDetailAnswer(hydration, intent, fact) : "I could not confirm that item right now, so I am not answering as confirmed.",
    presentation_policy: NO_ACTIONS_TEXT_PRESENTATION,
  };
  const evidence = fact ? [evidenceFromFollowUpFact(fact)] : [];
  let response = capabilityDomainResultToConversationResponse({ context: { ...context, resolvedTurn, legacyFallback: () => canonicalUnavailableFallback({ ...context, resolvedTurn }, "followup_resolution") }, capability: capabilityForAdapter, result, evidence });
  if (fact) {
    response.facts = [fact];
    response.result_set = narrowedResultSetContext(resultSet, ref, {
      contract: { conversation_request_id: resolvedTurn.request_id, thread_id: context.input.thread_id || null, temporal_scope: resultSet.timeframe || { mode: "current", from: null, to: null } },
      message: context.input.message,
    }) as unknown as Record<string, unknown>;
  }
  response.execution = {
    ...(response.execution || {}),
    orchestrator_v2: {
      request_id: tracer.requestId,
      correlation_id: tracer.correlationId,
      runtime_id: tracer.runtimeId,
      followup: { detected: true, resolver: "canonical", reference_type: intent.type, source_domain: resultSet.domain, result_set_id: resultSet.result_set_id, resolution_status: fact ? "resolved" : "unavailable", resolved_object_ref: ref.canonical_id, resolved_object_type: ref.object_type, hydration_status: hydration.status },
    },
  };
  response = await persistCapabilityResponse(context, response, response.truth, resolvedTurn, capabilityForAdapter);
  tracer.finish({ thread_id: response.thread_id || null, response_state: response.persistence_saved === false ? "unsaved" : "returned" });
  return response;
}

// Filter continuity: "show only the high priority ones" narrows the
// previous list to the matching subset (possibly more than one item) and
// presents it directly from the already-persisted object_refs — no new
// query, no per-domain filter logic.
async function handleFilterFollowUp(context: CanonicalConversationRequestContext, resolvedTurn: ResolvedTurn, resultSet: ResultSetContext, keyword: string, tracer: ConversationTracer): Promise<ConversationRunResult | null> {
  const resolution = resolveFilterFollowUp(resultSet, keyword);
  if (resolution.status === "unresolved") return null;
  const capabilityForAdapter = followUpCapabilityFor(resultSet);
  const labels = resolution.matched.slice(0, 5).map((ref) => ref.label).filter(Boolean).join("; ");
  const result: DomainResult = {
    status: "answered",
    answer: `${resolution.matched.length} of ${resultSet.object_refs.length} match "${keyword}": ${labels}.`,
    presentation_policy: NO_ACTIONS_TEXT_PRESENTATION,
  };
  let response = capabilityDomainResultToConversationResponse({ context: { ...context, resolvedTurn, legacyFallback: () => canonicalUnavailableFallback({ ...context, resolvedTurn }, "followup_resolution") }, capability: capabilityForAdapter, result, evidence: [] });
  response.result_set = filteredResultSetContext(resultSet, resolution.matched, "keyword", keyword, {
    contract: { conversation_request_id: resolvedTurn.request_id, thread_id: context.input.thread_id || null, temporal_scope: resultSet.timeframe || { mode: "current", from: null, to: null } },
    message: context.input.message,
  }) as unknown as Record<string, unknown>;
  response.execution = {
    ...(response.execution || {}),
    orchestrator_v2: {
      request_id: tracer.requestId,
      correlation_id: tracer.correlationId,
      runtime_id: tracer.runtimeId,
      followup: { detected: true, resolver: "canonical", reference_type: "filter", source_domain: resultSet.domain, result_set_id: resultSet.result_set_id, resolution_status: "resolved", candidate_count: resolution.matched.length },
    },
  };
  response = await persistCapabilityResponse(context, response, response.truth, resolvedTurn, capabilityForAdapter);
  tracer.finish({ thread_id: response.thread_id || null, response_state: response.persistence_saved === false ? "unsaved" : "returned" });
  return response;
}

// "Which ones should I handle first?" is a governed conversational move:
// it ranks only the facts the preceding capability already presented.  It
// neither re-queries a domain store nor turns a read conversation into an
// action.  The source order remains the tie-breaker when the evidence does
// not state a stronger priority, and that limitation is explicit in the
// answer rather than fabricated as a model judgement.
async function handlePrioritizeFollowUp(context: CanonicalConversationRequestContext, resolvedTurn: ResolvedTurn, resultSet: ResultSetContext, tracer: ConversationTracer): Promise<ConversationRunResult> {
  const ordered = prioritizeResultSet(resultSet);
  const capabilityForAdapter = followUpCapabilityFor(resultSet);
  const top = ordered.slice(0, 3);
  const labels = top.map((ref, index) => {
    const reason = hasFailedRun(ref) ? "last recorded run failed or timed out" : ref.attributes.reason || (ref.attributes.overdue === "true" ? "overdue" : ref.attributes.priority || ref.attributes.severity || null);
    return `${index + 1}. ${ref.label}${reason ? ` (${reason})` : ""}`;
  }).join("; ");
  const hasEvidencePriority = ordered.some((ref) => Boolean(hasFailedRun(ref) || ref.attributes.priority || ref.attributes.severity || ref.attributes.overdue === "true" || /\boverdue\b/i.test(ref.attributes.reason || "")));
  const result: DomainResult = {
    status: "answered",
    answer: !ordered.length
      ? "None of the previously retrieved records have a confirmed actionable status for prioritization."
      : hasEvidencePriority
      ? `Based on the available evidence, start with: ${labels}.`
      : `I can keep the order in which the authorised source presented these items: ${labels}. It did not provide a separate priority score.`,
    presentation_policy: NO_ACTIONS_TEXT_PRESENTATION,
    metadata: { followup_prioritized: true, candidate_count: ordered.length, evidence_priority_available: hasEvidencePriority },
  };
  let response = capabilityDomainResultToConversationResponse({ context: { ...context, resolvedTurn, legacyFallback: () => canonicalUnavailableFallback({ ...context, resolvedTurn }, "followup_resolution") }, capability: capabilityForAdapter, result, evidence: [] });
  response.result_set = prioritizedResultSetContext(resultSet, ordered, {
    contract: { conversation_request_id: resolvedTurn.request_id, thread_id: context.input.thread_id || null, temporal_scope: resultSet.timeframe || { mode: "current", from: null, to: null } },
    message: context.input.message,
  }) as unknown as Record<string, unknown>;
  response.execution = {
    ...(response.execution || {}),
    orchestrator_v2: {
      request_id: tracer.requestId,
      correlation_id: tracer.correlationId,
      runtime_id: tracer.runtimeId,
      followup: { detected: true, resolver: "canonical", reference_type: "prioritize", source_domain: resultSet.domain, result_set_id: resultSet.result_set_id, resolution_status: "resolved", candidate_count: ordered.length },
    },
  };
  response = await persistCapabilityResponse(context, response, response.truth, resolvedTurn, capabilityForAdapter);
  tracer.finish({ thread_id: response.thread_id || null, response_state: response.persistence_saved === false ? "unsaved" : "returned" });
  return response;
}

// "Go back to that maintenance issue" — restores focus to a DIFFERENT
// domain's own persisted result set (not the currently active one). See
// §10 of the closure spec: cross-domain context switching. Only resolves
// when the referenced domain actually has a stored result set in this
// thread; otherwise falls through so normal routing can still try.
// Result-set metadata is a reference, not an authorization grant. A stored
// capability must still be enabled and authorized; aggregate-derived sets
// have no capability key, so use an explicit domain read authority mapping.
const CONSUMER_AGGREGATE_REFERENCE_AUTHORITY: Record<string, string> = {
  devices: "devices.status.read",
  maintenance: "maintenance.requests.read",
  visitors: "visitors.pending.read",
  security: "security.incidents.read",
  wallet: "wallet.transactions.read",
  utilities: "utilities.active.read",
  services: "services.active.read",
  community: "community.latest.read",
  scenes: "scenes.list.read",
  automations: "automations.list.read",
  messages: "messages.unread.read",
  notifications: "notifications.inbox.read",
};
function consumerReferenceAuthorized(context: CanonicalConversationRequestContext, set: ResultSetContext): boolean {
  if (context.input.surface !== "consumer") return true;
  // Message references have their own per-participant authority path, and
  // must not be presented by generic cached filter/ranking/detail handlers.
  if (set.domain === "messages" || set.domain === "notifications") return false;
  const key = set.capability_key || CONSUMER_AGGREGATE_REFERENCE_AUTHORITY[set.domain];
  const capability = key ? capabilityRegistry.get(key) : null;
  // The existing scene evidence loader intentionally groups scene facts
  // under the automations domain. Permit only this exact legacy pairing,
  // with exclusively scene references and the registered scenes read gate.
  const legacySceneSet = key === "scenes.list.read" && set.domain === "automations" &&
    set.object_refs.length > 0 && set.object_refs.every(ref => ref.object_type === "scene");
  if (!capability || (capability.domain !== set.domain && !legacySceneSet) || capability.risk_class !== "read") return false;
  return capabilityService.canUse(key, {actor:context.actor,oisContext:context.oisContext,surface:"consumer"}).allowed;
}
async function deniedConsumerReference(context: CanonicalConversationRequestContext, resolvedTurn: ResolvedTurn): Promise<ConversationRunResult> {
  const capability = syntheticFollowUpCapability("global");
  const result: DomainResult = {
    status: "permission_restricted",
    answer: "I cannot use that earlier reference with your current access permissions. Please open the relevant module or ask for an authorized current list.",
    presentation_policy: NO_ACTIONS_TEXT_PRESENTATION,
  };
  const response = capabilityDomainResultToConversationResponse({ context: { ...context, resolvedTurn, legacyFallback: () => canonicalUnavailableFallback({ ...context, resolvedTurn }, "reference_authority_denied") }, capability, result, evidence: [] });
  return persistCapabilityResponse(context, response, response.truth, resolvedTurn, capability);
}

async function expiredConsumerReference(context: CanonicalConversationRequestContext, resolvedTurn: ResolvedTurn): Promise<ConversationRunResult> {
  const capability = syntheticFollowUpCapability("global");
  const result: DomainResult = {
    status: "draft",
    answer: "That earlier reference has expired. Please refresh the relevant list or name the item again so I can use current information.",
    presentation_policy: NO_ACTIONS_TEXT_PRESENTATION,
  };
  const response = capabilityDomainResultToConversationResponse({ context: { ...context, resolvedTurn, legacyFallback: () => canonicalUnavailableFallback({ ...context, resolvedTurn }, "expired_result_set") }, capability, result, evidence: [] });
  return persistCapabilityResponse(context, response, response.truth, resolvedTurn, capability);
}

async function handleDomainSwitchFollowUp(context: CanonicalConversationRequestContext, resolvedTurn: ResolvedTurn, switchIntent: Extract<ReturnType<typeof parseDomainSwitchIntent>, { type: "switch" } | { type: "ambiguous" }>, tracer: ConversationTracer): Promise<ConversationRunResult | null> {
  const { resultSets } = await loadThreadResultSetsContext(context.input.thread_id);
  const authorizedDomains = Object.keys(resultSets).filter(domain => consumerReferenceAuthorized(context, resultSets[domain]));
  const availableDomains = authorizedDomains.filter(domain => context.input.surface !== "consumer" || consumerResultSetFresh(resultSets[domain]));
  if (switchIntent.type === "ambiguous") {
    if (!availableDomains.length) {
      if (context.input.surface !== "consumer" || !Object.keys(resultSets).length) return null;
      return authorizedDomains.length ? expiredConsumerReference(context, resolvedTurn) : deniedConsumerReference(context, resolvedTurn);
    }
    if (availableDomains.length === 1) {
      // One topic is not necessarily one object. Preserve ambiguity.
      const set = resultSets[availableDomains[0]];
      const resolution = resolveFollowUpReference(set, { type: "pronoun" });
      if (resolution.status === "ambiguous") return buildAmbiguousFollowUpResponse(context, resolvedTurn, set, "domain_switch", resolution.candidates, tracer);
      if (resolution.status !== "resolved") return null;
      return resolveAndHydrateSingleObject(context, resolvedTurn, set, { type: "pronoun" }, resolution.ref, tracer);
    }
    const capabilityForAdapter = syntheticFollowUpCapability("global");
    const result: DomainResult = {
      status: "draft",
      answer: `I have more than one earlier topic in this conversation — did you mean ${availableDomains.join(", ")}? Please name the one you mean.`,
      presentation_policy: NO_ACTIONS_TEXT_PRESENTATION,
      metadata: { followup_ambiguous: true, candidate_count: availableDomains.length },
    };
    let response = capabilityDomainResultToConversationResponse({ context: { ...context, resolvedTurn, legacyFallback: () => canonicalUnavailableFallback({ ...context, resolvedTurn }, "followup_resolution") }, capability: capabilityForAdapter, result, evidence: [] });
    response.execution = {
      ...(response.execution || {}),
      orchestrator_v2: { request_id: tracer.requestId, correlation_id: tracer.correlationId, runtime_id: tracer.runtimeId, followup: { detected: true, resolver: "canonical", reference_type: "domain_switch", resolution_status: "ambiguous", candidate_count: availableDomains.length } },
    };
    response = await persistCapabilityResponse(context, response, response.truth, resolvedTurn, capabilityForAdapter);
    tracer.finish({ thread_id: response.thread_id || null, response_state: response.persistence_saved === false ? "unsaved" : "returned" });
    return response;
  }
  const targetResultSet = resultSets[switchIntent.domain];
  if (!targetResultSet) return null;
  if (!consumerReferenceAuthorized(context, targetResultSet)) return deniedConsumerReference(context, resolvedTurn);
  if (context.input.surface === "consumer" && !consumerResultSetFresh(targetResultSet)) return expiredConsumerReference(context, resolvedTurn);
  const resolution = resolveFollowUpReference(targetResultSet, { type: "pronoun" });
  if (resolution.status === "ambiguous") return buildAmbiguousFollowUpResponse(context, resolvedTurn, targetResultSet, "domain_switch", resolution.candidates, tracer);
  if (resolution.status === "unresolved") return null;
  return resolveAndHydrateSingleObject(context, resolvedTurn, targetResultSet, { type: "pronoun" }, resolution.ref, tracer);
}

async function attemptFollowUpResolution(context: CanonicalConversationRequestContext, resolvedTurn: ResolvedTurn, tracer: ConversationTracer): Promise<ConversationRunResult | null> {
  if(!resolvedTurn.semantic_frame.mutationIntent&&isExplicitVisitorList(context.input.message)&&resolvedTurn.semantic_frame.domain==="visitors")return null;
  const visitorRead=parseVisitorReadTarget(context.input.message);
  if(visitorRead&&!resolvedTurn.semantic_frame.mutationIntent&&context.input.surface==="consumer"){
    // Named/latest reads are fresh; previous selected page or thread records
    // cannot replace their explicit request. The scoped capability handles them.
    if(visitorRead.kind==="named"||visitorRead.kind==="latest")return null;
    if(resolvedTurn.target&&isVisitorObjectType(resolvedTurn.target.object_type)&&visitorRead.kind!=="ordinal")return null;
    if(context.actor?.id&&context.oisContext?.actor_id===context.actor.id&&context.oisContext.estate_id&&context.oisContext.home_id&&context.input.thread_id){
      const owned=await supabaseAdmin.from("oyi_conversation_threads").select("id").eq("id",context.input.thread_id).eq("user_id",context.actor.id).eq("surface","consumer").eq("home_id",context.oisContext.home_id).eq("estate_id",context.oisContext.estate_id).maybeSingle();
      if(!owned.error&&owned.data){
        const active=await loadThreadResultSetContext(context.input.thread_id);
        if(active?.domain==="visitors"){
          if(!consumerReferenceAuthorized(context,active))return deniedConsumerReference(context,resolvedTurn);
          if(!consumerResultSetFresh(active))return expiredConsumerReference(context,resolvedTurn);
          const ref=visitorRead.kind==="ordinal"?active.object_refs[visitorRead.ordinal-1]:active.selected_object_ref;
          if(ref&&isVisitorObjectType(ref.object_type))return resolveAndHydrateSingleObject(context,resolvedTurn,active,{type:"pronoun"},ref,tracer);
          if(visitorRead.kind==="ordinal")return buildOutOfRangeOrdinalResponse(context,resolvedTurn,active,String(visitorRead.ordinal),tracer);
        }
      }
    }
    // No verified visitor-specific saved reference; never fall through to
    // generic ordinals/pronouns from devices, maintenance, or wallet.
    return null;
  }
  // Explicit new community queries must not inherit an ordinal from another
  // domain (e.g. "latest community posts" after a maintenance question).
  if(resolvedTurn.semantic_frame.mutationIntent&&resolvedTurn.semantic_frame.domain==="community")return null;
  const communityPrompt=text(context.input.message);
  // Explicit latest-post comment reads refer to the current estate feed,
  // never the preceding filtered result set (which may be empty).
  const freshLatestComments=/^\s*(?:(?:please\s+)?(?:show|list|read|display|give)\s+(?:me\s+)?(?:the\s+)?(?:recent\s+)?(?:comments?|replies|responses)\s+(?:on|to|for|under)\s+(?:the\s+)?(?:latest|newest|most recent)\s+(?:community\s+)?(?:post|announcement|notice)|what\s+are\s+the\s+comments\s+on\s+the\s+latest\s+(?:community\s+)?post)[?.!\s]*$/i.test(communityPrompt);
  if(freshLatestComments&&!resolvedTurn.semantic_frame.mutationIntent&&["consumer","facility"].includes(context.input.surface)){
    const cap=capabilityRegistry.get("community.latest.read");
    if(cap?.buildReadResponse){
      const authority=capabilityService.canUse(cap.key,{actor:context.actor,oisContext:context.oisContext,surface:context.input.surface});
      if(!authority.allowed)return null;
      const turn:ResolvedTurn={...resolvedTurn,semantic_frame:{...resolvedTurn.semantic_frame,domain:"community",operation:"inspect",mutationIntent:false},domain:"community",operation:"inspect",capability_key:cap.key,target:null,target_source:"none"};
      const freshContext={...context,input:{...context.input,operational_object:null}};
      const cc:CapabilityContext={...freshContext,resolvedTurn:turn,legacyFallback:()=>canonicalUnavailableFallback({...freshContext,resolvedTurn:turn},"community_latest_comments")};
      const evidence=await cap.collectEvidence(cc);
      const allowed=capabilityService.assertEvidenceAllowed(cap,evidence,{actor:context.actor,oisContext:context.oisContext,surface:context.input.surface,scope:authority.scope||turn.scope});
      if(!allowed.allowed)return null;
      const result=await cap.buildReadResponse(cc,evidence) as DomainResult;
      let response=capabilityDomainResultToConversationResponse({context:cc,capability:cap,result,evidence});
      response=await persistCapabilityResponse(context,response,response.truth,turn,cap);
      tracer.finish({thread_id:response.thread_id||null,response_state:response.persistence_saved===false?"unsaved":"returned"});
      return response;
    }
  }

  const explicitCommunityRead=/\b(?:community|announcements?|facility notices?)\b/i.test(communityPrompt)&&/\b(?:show|list|display|summari[sz]e|any|latest|what|give me)\b/i.test(communityPrompt)&&! /\b(?:first|second|third|that|this|previous)\s+(?:post|announcement)\b/i.test(communityPrompt);
  if(explicitCommunityRead&&!resolvedTurn.semantic_frame.mutationIntent)return null;
  // Handle post-specific reference wording before stale current-turn targets.
  const postReference=/\b(?:first|second|third|latest|newest|last|oldest|that|this)\s+(?:post|announcement)\b/i.test(communityPrompt)||/\b(?:comments?|replies|responses|pictures?|photos?|videos?)\b/i.test(communityPrompt)&&/\b(?:that|this|it|post)\b/i.test(communityPrompt);
  if(postReference&&context.input.thread_id&&!resolvedTurn.semantic_frame.mutationIntent&&context.input.surface==="consumer"&&context.actor?.id&&context.oisContext?.home_id&&context.oisContext?.estate_id){
    const owned=await supabaseAdmin.from("oyi_conversation_threads").select("id").eq("id",context.input.thread_id).eq("user_id",context.actor.id).eq("surface","consumer").eq("estate_id",context.oisContext.estate_id).eq("home_id",context.oisContext.home_id).maybeSingle();
    if(!owned.error&&owned.data){
      const active=await loadThreadResultSetContext(context.input.thread_id);
      if(active?.domain==="community"){
        if (!consumerReferenceAuthorized(context, active)) return deniedConsumerReference(context, resolvedTurn);
        if (!consumerResultSetFresh(active)) return expiredConsumerReference(context, resolvedTurn);
        const intent=parseFollowUpIntent(communityPrompt)||{type:"pronoun" as const};
        const resolution=resolveFollowUpReference(active,intent);
        if(resolution.status==="resolved")return resolveAndHydrateSingleObject(context,resolvedTurn,active,intent,resolution.ref,tracer);
        if(resolution.status==="ambiguous")return buildAmbiguousFollowUpResponse(context,resolvedTurn,active,intent.type,resolution.candidates,tracer);
        if(intent.type==="ordinal")return buildOutOfRangeOrdinalResponse(context,resolvedTurn,active,intent.ordinal,tracer);
      }
    }
    return null;
  }
  // Only explicit, bounded read references may override an implicit page target.
  // Never override a named current-turn target, active workflow or mutation.
  const explicitReadReference = parseFollowUpIntent(context.input.message)?.type === "prioritize" || /^(?:is (?:it|that|this) (?:on|off)(?: now)?|which of (?:those|these|them)(?: ones?)? (?:needs?|requires?) (?:my |our )?attention)[?.!]*$/i.test(text(context.input.message));
  const contextualSubject = maintenanceContextSubject(context.input.message);
  // Bare object names can be classified as devices solely because of nouns
  // such as "light". Only an elliptical read, not an explicit state query
  // or command, may consult the active maintenance context before routing.
  const ambiguousDeviceSubject = resolvedTurn.semantic_frame.domain === "devices" &&
    ["inform","inspect","list","device.status"].includes(resolvedTurn.semantic_frame.operation) &&
    !/\b(?:device|switch|socket|plug|camera|on|off|online|offline|power|status|state|working)\b/i.test(contextualSubject || "");
  const subjectSwitch = Boolean(contextualSubject && !parseDomainSwitchIntent(context.input.message) &&
    (!resolvedTurn.semantic_frame.domain || ["maintenance","rooms"].includes(resolvedTurn.semantic_frame.domain) || ambiguousDeviceSubject) &&
    (!resolvedTurn.target || ["page_context","thread_memory","current_scope","valid_reference"].includes(resolvedTurn.target_source) ||
      (ambiguousDeviceSubject && resolvedTurn.target_source === "current_turn" && ["device","device_channel"].includes(resolvedTurn.target.object_type))));
  if (resolvedTurn.target && !subjectSwitch && !isMaintenanceLifecycleFollowUp(context.input.message) && (!explicitReadReference || !["page_context", "thread_memory", "valid_reference", "current_scope"].includes(resolvedTurn.target_source))) return null;
  if (!context.input.thread_id) return null;
  // An ordinal embedded in an action request must never be hydrated as a
  // read from an unrelated active result set (e.g. wallet after devices).
  // The governed action resolver must decide target and authority instead.
  if (resolvedTurn.semantic_frame.mutationIntent) return null;

  // Explicit named maintenance questions must reach fresh domain evidence, not
  // be swallowed by generic who/when/ordinal handling of a previous list.
  if (isMaintenanceNamedRead(context.input.message) && resolvedTurn.semantic_frame.domain === "maintenance") return null;
  // Bounded read-only continuation: check thread ownership AND current home/estate,
  // then run the ordinary capability authority and scoped evidence path again.
  if (context.input.surface === "consumer" && (subjectSwitch || isMaintenanceLifecycleFollowUp(context.input.message)) && context.actor?.id && context.oisContext?.home_id && context.oisContext?.estate_id) {
    const {data:ownedThread,error} = await supabaseAdmin.from("oyi_conversation_threads").select("id").eq("id",context.input.thread_id).eq("user_id",context.actor.id).eq("surface","consumer").eq("home_id",context.oisContext.home_id).eq("estate_id",context.oisContext.estate_id).maybeSingle();
    if (!error && ownedThread) {
      const active = await loadThreadResultSetContext(context.input.thread_id);
      if (active?.domain === "maintenance" && !consumerResultSetFresh(active) && !subjectSwitch) return expiredConsumerReference(context, resolvedTurn);
      const ref = active?.domain === "maintenance" && active.selected_object_ref?.object_type === "maintenance_request" ? active.selected_object_ref : null;
      const cap = capabilityRegistry.get("maintenance.requests.read");
      if (active?.domain === "maintenance" && (subjectSwitch || ref) && cap && cap.buildReadResponse) {
        const authority = capabilityService.canUse(cap.key,{actor:context.actor,oisContext:context.oisContext,surface:context.input.surface});
        if (!authority.allowed) return null;
        let turn:ResolvedTurn = {...resolvedTurn,semantic_frame:{...resolvedTurn.semantic_frame,domain:"maintenance",operation:"inspect",mutationIntent:false},domain:"maintenance",operation:"inspect",capability_key:cap.key,target:subjectSwitch ? null : ref ? {object_type:"maintenance_request",canonical_id:ref.canonical_id,label:ref.label,home_id:context.oisContext.home_id,estate_id:context.oisContext.estate_id} : null,target_source:subjectSwitch ? "none" : "thread_memory"};
        let cc:CapabilityContext = {...context,resolvedTurn:turn,legacyFallback:()=>canonicalUnavailableFallback({...context,resolvedTurn:turn},"maintenance_followup")};
        const evidence=await cap.collectEvidence(cc);
        const allowed=capabilityService.assertEvidenceAllowed(cap,evidence,{actor:context.actor,oisContext:context.oisContext,surface:context.input.surface,scope:authority.scope || turn.scope});
        if(!allowed.allowed)return null;
        let result:DomainResult;
        if(subjectSwitch && contextualSubject && !factsFromEvidence(evidence).some(f=>f.truth_state==="unavailable")){
          const chosen=resolveMaintenanceContextSubject(evidence.filter(item=>factsFromEvidence([item])[0]?.truth_state==="confirmed"),contextualSubject,item=>{const fact=factsFromEvidence([item])[0];const value=(fact?.value || {}) as Record<string,unknown>;return {id:item.object_id,title:value.title || fact?.object?.label,description:value.description};});
          if(!chosen || !chosen.object_id){
            // No confident match: allow the normal domain router to handle the
            // question. Never select the old target or invent a new record.
            return null;
          }
          turn={...turn,target:{object_type:"maintenance_request",canonical_id:chosen.object_id,label:chosen.object_ref?.label || null,home_id:context.oisContext.home_id,estate_id:context.oisContext.estate_id},target_source:"current_turn"};
          cc={...cc,resolvedTurn:turn};
          result=await cap.buildReadResponse(cc,[chosen]) as DomainResult;
          evidence.splice(0,evidence.length,chosen);
        }else{
          result=await cap.buildReadResponse(cc,evidence) as DomainResult;
        }
        let response=capabilityDomainResultToConversationResponse({context:cc,capability:cap,result,evidence});
        response=await persistCapabilityResponse(context,response,response.truth,turn,cap);
        tracer.finish({thread_id:response.thread_id || null,response_state:response.persistence_saved===false?"unsaved":"returned"});
        return response;
      }
    }
    // Never let an unverified maintenance reference become a generic cached answer.
    return null;
  }

  // Generic consumer result sets may contain cached private labels and
  // attributes. Scope the thread lookup before any cached reference is
  // used (including ambiguity, comparison, filtering and ranking).
  if (context.input.surface === "consumer") {
    const actor = context.actor?.id;
    const home = context.oisContext?.home_id;
    const estate = context.oisContext?.estate_id;
    if (!actor || context.oisContext?.actor_id !== actor || !home || !estate) return null;
    const owned = await supabaseAdmin.from("oyi_conversation_threads").select("id")
      .eq("id", context.input.thread_id).eq("user_id", actor).eq("surface", "consumer")
      .eq("home_id", home).eq("estate_id", estate).maybeSingle();
    if (owned.error || !owned.data) return null;
    const member = await supabaseAdmin.from("home_memberships").select("id")
      .eq("user_id", actor).eq("home_id", home).eq("status", "active").maybeSingle();
    if (member.error || !member.data) return null;
  }
  const switchIntent = parseDomainSwitchIntent(context.input.message);
  if (switchIntent) {
    const switched = await handleDomainSwitchFollowUp(context, resolvedTurn, switchIntent, tracer);
    if (switched) return switched;
    // A named switch with no stored result must route fresh, not inherit
    // an ordinal or pronoun from a different active domain.
    if (switchIntent.type === "switch") return null;
  }

  const intent = parseFollowUpIntent(context.input.message);
  if (!intent) return null;
  const resultSet = await loadThreadResultSetContext(context.input.thread_id);
  if (resultSet && !consumerReferenceAuthorized(context, resultSet)) return deniedConsumerReference(context, resolvedTurn);
  if (context.input.surface === "consumer" && resultSet && !consumerResultSetFresh(resultSet)) return expiredConsumerReference(context, resolvedTurn);
  // A switch-state pronoun must never resolve to an automation run or other unrelated list.
  if (intent.type === "status_check" && /^is (?:it|that|this) (?:on|off)(?: now)?[?.!]*$/i.test(text(context.input.message)) &&
      resultSet && (resultSet.domain !== "devices" || resultSet.object_refs.some(ref => !["device", "device_channel"].includes(ref.object_type)))) {
    const capability = syntheticFollowUpCapability("devices");
    const result: DomainResult = { status: "draft", answer: "Which device or switch do you mean? I cannot safely identify it from the current conversation reference.", presentation_policy: NO_ACTIONS_TEXT_PRESENTATION };
    const response = capabilityDomainResultToConversationResponse({ context: { ...context, resolvedTurn, legacyFallback: () => canonicalUnavailableFallback({ ...context, resolvedTurn }, "device_reference_unresolved") }, capability, result, evidence: [] });
    return persistCapabilityResponse(context, response, response.truth, resolvedTurn, capability);
  }
  logger.info("oyi_followup_detected", {
    request_id: tracer.requestId,
    correlation_id: tracer.correlationId,
    thread_id: context.input.thread_id,
    resolver: resultSet ? "canonical" : "none",
    reference_type: intent.type,
    source_turn: resultSet?.source_request_id || null,
    result_set_id: resultSet?.result_set_id || null,
    source_domain: resultSet?.domain || null,
    candidate_count: resultSet?.object_refs.length || 0,
    fallback_used: !resultSet,
  });
  if (!resultSet) return null;

  // Milestone 2 -- production bug found in live verification: "pause
  // the second one" / "move the first one to 3pm" parse as a genuine
  // ordinal FOLLOW-UP reference (parseFollowUpIntent, above) against
  // the active list's domain, and this function runs BEFORE normal
  // capability routing -- so it was answering these as a read-only
  // "tell me about it" lookup instead of ever reaching office_X.write's
  // batch/ordinal proposal path. Exact same collision class as
  // Milestone 1's "the first two" bug, just for the singular ordinal
  // case Tasks' own batch flow never exercised (single-record Task
  // mutations always said "move THIS to...", never "the first one").
  // If the message is ALSO a genuine mutation for the result set's own
  // domain, defer entirely to normal capability routing -- an ordinary
  // read follow-up ("tell me about the first one") never matches any
  // domain's mutation parser, so this changes nothing for reads.
  const domainMutationParser = REVISION_DOMAIN_INTENT_PARSER[resultSet.domain];
  if (domainMutationParser && domainMutationParser(context.input.message, "")) {
    return null;
  }

  if (intent.type === "comparison") return handleUtilityComparisonFollowUp(context, resolvedTurn, resultSet, tracer);
  if (intent.type === "temporal_followup") return handleTemporalFollowUp(context, resolvedTurn, resultSet, tracer);
  if (intent.type === "filter") return handleFilterFollowUp(context, resolvedTurn, resultSet, intent.keyword, tracer);
  if (intent.type === "prioritize") return handlePrioritizeFollowUp(context, resolvedTurn, resultSet, tracer);

  const resolution = resolveFollowUpReference(resultSet, intent);
  if (resolution.status === "unresolved") {
    if (intent.type === "ordinal" && ["first", "second", "third"].includes(intent.ordinal)) return buildOutOfRangeOrdinalResponse(context, resolvedTurn, resultSet, intent.ordinal, tracer);
    return null;
  }
  if (resolution.status === "ambiguous") return buildAmbiguousFollowUpResponse(context, resolvedTurn, resultSet, intent.type, resolution.candidates, tracer);
  return resolveAndHydrateSingleObject(context, resolvedTurn, resultSet, intent, resolution.ref, tracer);
}

const BUSINESS_CAPABILITY_LABELS: Record<string, string> = {
  "crm.leads.read": "leads that need attention",
  "crm.opportunities.read": "opportunities that haven't been followed up",
  "reports.approvals.read": "reports awaiting approval",
  "development.status.read": "development project status",
  "financial.summary.read": "financial position",
  "office_tasks.read": "the task you have open",
  "office_automations.read": "the automation you have open",
  "office_meetings.read": "the meeting you have open",
  "office_support.read": "the support case you have open",
  "office_portfolio.read": "the portfolio entry you have open",
  "office_partnerships.read": "the partnership you have open",
  "office_documents.read": "the document you have open",
  "office_content.read": "the article you have open",
  "corporate.company.read": "what Ochiga does",
  "corporate.development.read": "Ochiga's current developments",
  "corporate.development.identity.read": "what Ochiga Development does",
  "corporate.oyi.read": "what Oyi is",
  "corporate.private.read": "Ochiga Private",
  "corporate.partnerships.read": "partnering with Ochiga",
  "corporate.opportunity.read": "a land, development or partnership opportunity you'd like to discuss",
};

const OFFICE_OVERVIEW_CAPABILITY_KEYS = ["crm.leads.read", "crm.opportunities.read", "reports.approvals.read", "development.status.read", "financial.summary.read"];

function unavailableInsideFallback(): Promise<ConversationRunResult> {
  return Promise.reject(new Error("legacyFallback is not available inside the business-surface fallback response"));
}

// Wave 10: canonical conversation must never silently transfer an unmatched
// turn into the retired general conversation engine. A capability can opt out
// honestly; it cannot manufacture a second interpretation/authority path.
// The callback remains in the capability contract while individual legacy
// adapters are retired, but it is deliberately a governed terminal response.
async function canonicalUnavailableFallback(
  context: CanonicalConversationRequestContext & { resolvedTurn: ResolvedTurn },
  reason: string,
): Promise<ConversationRunResult> {
  const capability: CapabilityModule = {
    key: "canonical.conversation.unsupported",
    domain: "global",
    rolloutStatus: "enabled",
    supported_surfaces: [context.input.surface],
    supports: () => true,
    resolve: async () => ({ supported: true, reason: null }),
    collectEvidence: async () => [],
  };
  const result: DomainResult = {
    status: "unsupported",
    answer: "I understand the request, but Oyi does not have an enabled governed capability for it on this surface yet.",
    presentation_policy: resultPresentation("text"),
    metadata: {
      fallback_reason: reason,
      fallback_owner: "canonical_conversation",
      legacy_fallback_used: false,
    },
  };
  return capabilityDomainResultToConversationResponse({
    context: { ...context, legacyFallback: unavailableInsideFallback },
    capability,
    result,
    evidence: [],
  });
}

// office_internal/public_corporate have no legacy engine of their own —
// this composes an honest response directly from the real capabilities
// registered for the surface instead of ever reaching
// the former legacy adapter (Consumer/Facility's device/room
// target resolver), which has no notion of a CRM lead or a corporate
// topic and previously surfaced its generic "Which item should I
// inspect?" clarification for every business question on these
// surfaces. Only used when no single capability resolved a match, so
// this never overrides a real capability answer or a genuine
// permission denial.
async function collectBusinessOverviewSections(
  baseContext: CanonicalConversationRequestContext & { resolvedTurn: ResolvedTurn },
  keys: string[]
): Promise<Array<{ key: string; result: DomainResult; evidence: OyiEvidence[] }>> {
  const surface = baseContext.input.surface;
  const sections: Array<{ key: string; result: DomainResult; evidence: OyiEvidence[] }> = [];
  for (const key of keys) {
    const capability = capabilityRegistry.get(key);
    if (!capability) continue;
    const authority = capabilityService.canUse(key, { actor: baseContext.actor, oisContext: baseContext.oisContext, surface });
    if (!authority.allowed) continue;
    const capabilityContext: CapabilityContext = { ...baseContext, legacyFallback: unavailableInsideFallback };
    try {
      const evidence = await capability.collectEvidence(capabilityContext);
      const result = capability.buildReadResponse ? await capability.buildReadResponse(capabilityContext, evidence) as DomainResult : null;
      if (result && result.status === "answered") sections.push({ key, result, evidence });
    } catch (error) {
      logger.warn("oyi_business_fallback_section_failed", {
        capability_key: key,
        surface,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return sections;
}

// Wave 11 Oma burn-down -- "No, I meant visitor requests." parses to a
// real, recognised domain (visitors) that simply belongs to Facility/
// Consumer, not Office. capabilityService.resolve() already tells us this
// precisely (authority.reason === "surface_not_supported", the
// architecturalMismatch case below) rather than leaving it
// indistinguishable from a genuinely unrecognised request -- name the
// domain honestly instead of dumping the full Office capability list,
// which would misrepresent "I know what this is, it's just not mine" as
// "I don't understand you."
const OUT_OF_SCOPE_DOMAIN_LABELS: Record<string, string> = {
  visitors: "visitor requests",
  access: "access/visitor records",
  devices: "device control",
  wallet: "wallet transactions",
  utilities: "utility usage",
  maintenance: "maintenance requests",
  security: "security/camera records",
};

async function buildBusinessSurfaceFallbackResponse(
  baseContext: CanonicalConversationRequestContext & { resolvedTurn: ResolvedTurn },
  mismatchedDomain: string | null = null
): Promise<ConversationRunResult> {
  const surface = baseContext.input.surface;
  const frame = baseContext.resolvedTurn.semantic_frame;
  if (mismatchedDomain) {
    const label = OUT_OF_SCOPE_DOMAIN_LABELS[mismatchedDomain] || mismatchedDomain.replace(/_/g, " ");
    const capability: CapabilityModule = {
      key: "business_surface.out_of_scope",
      domain: "global",
      rolloutStatus: "enabled",
      supported_surfaces: [surface],
      supports: () => true,
      resolve: async () => ({ supported: true, reason: null }),
      collectEvidence: async () => [],
    };
    const result: DomainResult = {
      status: "unsupported",
      answer: `${surface === "office_internal" ? "Office" : "This surface"} doesn't manage ${label} — that's tracked under Facility/Consumer, not here.`,
      presentation_policy: resultPresentation("text"),
    };
    const capabilityContext: CapabilityContext = { ...baseContext, legacyFallback: unavailableInsideFallback };
    return capabilityDomainResultToConversationResponse({ context: capabilityContext, capability, result, evidence: [] });
  }
  const listing = capabilityService
    .listForActor({ actor: baseContext.actor, oisContext: baseContext.oisContext, surface })
    .filter((item) => item.key !== "global.capabilities.read");
  const isOverviewQuery = surface === "office_internal" && /\battention|happening|overview|update\b/i.test(frame.normalizedText);

  let sections: Array<{ key: string; result: DomainResult; evidence: OyiEvidence[] }> = [];
  if (isOverviewQuery) {
    const keys = OFFICE_OVERVIEW_CAPABILITY_KEYS.filter((key) => listing.some((item) => item.key === key));
    sections = await collectBusinessOverviewSections(baseContext, keys);
  }

  let answer: string;
  let blocks: Array<Record<string, unknown>> = [];
  if (sections.length) {
    answer = sections.map((section) => `${BUSINESS_CAPABILITY_LABELS[section.key] || section.key}:\n${section.result.answer}`).join("\n\n");
    blocks = sections.flatMap((section) => section.result.blocks || []);
  } else if (listing.length) {
    const topics = listing.map((item) => BUSINESS_CAPABILITY_LABELS[item.key] || item.key.replace(/\./g, " "));
    answer = surface === "office_internal"
      ? `I can help with ${topics.join(", ")}. Ask me about any of these directly and I'll pull the current data.`
      : `I can tell you about ${topics.join(", ")}. Ask me about any of these.`;
  } else {
    answer = "I don't have an enabled capability for that yet on this surface.";
  }

  const syntheticCapability: CapabilityModule = {
    key: "business_surface.fallback",
    domain: "global",
    rolloutStatus: "enabled",
    supported_surfaces: [surface],
    supports: () => true,
    resolve: async () => ({ supported: true, reason: null }),
    collectEvidence: async () => [],
  };
  const result: DomainResult = {
    status: sections.length || listing.length ? "answered" : "unsupported",
    answer,
    blocks,
    presentation_policy: resultPresentation(sections.length ? "list" : "text"),
  };
  const capabilityContext: CapabilityContext = { ...baseContext, legacyFallback: unavailableInsideFallback };
  return capabilityDomainResultToConversationResponse({
    context: capabilityContext,
    capability: syntheticCapability,
    result,
    evidence: sections.flatMap((section) => section.evidence),
  });
}

import { assembleGovernedContext } from "../context/governedContextAssembly";
import { buildMemoryRecallCapability, isMemoryRecallRequest } from "../capabilities/MemoryRecallCapability";

export class ConversationOrchestrator {
  // Intelligence Visibility, Slice 7 -- the single durable-trace
  // finalization boundary. Every invocation -- ordinary capability
  // returns, terminal responses, workflow continuations, confirmations/
  // cancellations, every early return inside runTurn, and thrown
  // exceptions -- passes through exactly one recordConversationTrace()
  // call here. The recorder never throws and is never awaited, so trace
  // persistence can neither block nor break the conversation response or
  // its canonical persistence (which has already completed by now).
  async run(context: CanonicalConversationRequestContext, onProgress?: (event: ConversationProgressEvent) => void): Promise<ConversationRunResult> {
    const traceHolder: { tracer: ConversationTracer | null } = { tracer: null };
    const startedAt = Date.now();
    const finalize = (response: ConversationRunResult | null, error: unknown) => {
      try {
        const tracer = traceHolder.tracer;
        recordConversationTrace({
          events: tracer ? tracer.events() : [],
          startedAt: tracer ? tracer.startedAt : startedAt,
          completedAt: Date.now(),
          requestId: tracer ? tracer.requestId : null,
          surface: context.input?.surface,
          threadId: context.input?.thread_id || (response as any)?.thread_id || null,
          actor: context.actor as any,
          response: response as any,
          error,
        });
      } catch {
        // recordConversationTrace is already non-throwing; this guard only
        // protects the response path from any unforeseen projection input.
      }
    };
    let response: ConversationRunResult;
    try {
      response = await this.runTurn(context, traceHolder, onProgress);
    } catch (error) {
      finalize(null, error);
      throw error;
    }
    finalize(response, null);
    return response;
  }

  private async runTurn(context: CanonicalConversationRequestContext, traceHolder: { tracer: ConversationTracer | null }, onProgress?: (event: ConversationProgressEvent) => void): Promise<ConversationRunResult> {
    context = await assembleGovernedContext(context);
    ensureRegistered();
    const namedSchedule = context.input.surface === "consumer" && Boolean(parseDailyNamedPower(context.input.message));
    const parsedFrame = applyConsumerStatusQuestion(context.input, parseSemanticFrame(context.input.message, context.input.surface));
    const planReview = context.input.surface === "office_internal" && normalizePlanReviewContext((context.input.context as any)?.plan_review_context);
    const automationSuggestion = Boolean((context.input.context as any)?.automation_suggestion_context);
    // Explicit read-only host request; still passes the normal capability
    // permission/evidence gate. It cannot turn into a device/action request.
    const memoryRecall = context.input.surface === "consumer" && isMemoryRecallRequest(context.input.message);
    const facilityPauseRequested = context.input.surface === "facility" && Boolean(facilityEventRulePauseName(context.input.message));
    const frame = facilityPauseRequested ? { ...parsedFrame, domain: "automations" as const, operation: "automation.pause" as const, mutationIntent: true, references: [], primaryEntity: null } : namedSchedule ? { ...parsedFrame, domain: "automations" as const, operation: "automation.create" as const, mutationIntent: true, references: [], primaryEntity: null } : planReview ? { ...parsedFrame, domain: "office_development" as const, operation: "plan.review" as const, mutationIntent: false, references: [], primaryEntity: null }
      : automationSuggestion ? { ...parsedFrame, domain: "automations" as const, operation: "automation.suggest" as any, mutationIntent: false, references: [], primaryEntity: null }
      : memoryRecall ? { ...parsedFrame, domain: "global" as const, operation: "memory.recall" as const, mutationIntent: false, references: [], primaryEntity: null } : parsedFrame;
    // Explicit workspace reads are not answers to a pending action’s clarification.
    // Keep the stored workflow untouched and resolve the read under its own authority.
    const facilityWorkspaceRead = context.input.surface === "facility" && !frame.mutationIntent && (
      frame.operation === "facility.occupancy" || frame.operation === "facility.assets.inventory" ||
      isFacilityUnreadNotificationRead(frame) ||
      (frame.domain === "automations" && (Boolean(facilityAutomationInventoryIntent(frame.normalizedText)) || facilityAutomationApprovalsIntent(frame.normalizedText))) ||
      (frame.domain === "reports" && Boolean(facilityOperationalReportIntent(frame.normalizedText)))
    );
    const tracer = new ConversationTracer({
      requestId: String((context.input.context as any)?.request_id || "") || undefined,
      correlationId: String((context.input.context as any)?.correlation_id || "") || undefined,
      onProgress,
    });
    traceHolder.tracer = tracer;
    tracer.stage("request_received", { surface: context.input.surface, thread_id: context.input.thread_id || null });
    tracer.stage("turn_normalized", { domain: frame.domain, operation: frame.operation, correction_count: frame.corrections.length, mutation_intent: Boolean(frame.mutationIntent) });
    if (isDeviceActionFrame(frame)) {
      deviceActionOrchestratorTrace("oyi_device_action_workflow_restore_started", context, null, tracer, {
        semantic_operation: frame.operation,
      });
    }
    const referencedWorkflowId = explicitWorkflowReference(context);
    let activeWorkflow = await workflowService.restoreActive({ threadId: context.input.thread_id || null, actorId: context.actor?.id || null }).catch((error) => {
      logger.warn("oyi_workflow_restore_failed", {
        request_id: tracer.requestId,
        correlation_id: tracer.correlationId,
        thread_id: context.input.thread_id || null,
        actor_id: context.actor?.id || null,
        failure_stage: "workflow_restore",
        error_class: safeErrorClass(error),
        safe_error_code: safeErrorCode(error),
        error: (error as any)?.message || String(error),
      });
      return null;
    });
    let workflowRestoreStrategy = activeWorkflow ? "thread" : "none";
    if (!activeWorkflow && referencedWorkflowId && context.input.thread_id) {
      activeWorkflow = await workflowService.restoreReferenced({
        workflowId: referencedWorkflowId,
        threadId: context.input.thread_id,
        actorId: context.actor?.id || null,
        surface: context.input.surface,
        estateId: context.input.estate_id || context.oisContext?.estate_id || null,
        homeId: context.input.home_id || context.oisContext?.home_id || null,
      }).catch((error) => {
        logger.warn("oyi_workflow_restore_failed", {
          request_id: tracer.requestId,
          correlation_id: tracer.correlationId,
          thread_id: context.input.thread_id || null,
          actor_id: context.actor?.id || null,
          workflow_id: referencedWorkflowId,
          failure_stage: "workflow_reference_restore",
          error_class: safeErrorClass(error),
          safe_error_code: safeErrorCode(error),
          error: (error as any)?.message || String(error),
        });
        return null;
      });
      workflowRestoreStrategy = activeWorkflow ? "explicit_workflow_reference" : "none";
    }
    if (isDeviceActionFrame(frame) || activeWorkflow?.capability_key === "devices.power.control") {
      deviceActionOrchestratorTrace("oyi_device_action_workflow_restored", context, null, tracer, {
        semantic_operation: frame.operation,
        workflow_id: activeWorkflow?.workflow_id || null,
        workflow_status: activeWorkflow?.status || "not_restored",
        restore_strategy: workflowRestoreStrategy,
      });
    }
    tracer.stage("workflow_restored", { workflow_id: activeWorkflow?.workflow_id || null, status: activeWorkflow?.status || "not_restored" });
    let resolvedTurn = resolveTurnAuthority({
      actor: context.actor,
      oisContext: context.oisContext,
      request: context.input,
      frame,
      activeWorkflowId: namedSchedule || facilityWorkspaceRead ? null : activeWorkflow?.workflow_id || null,
      requestId: tracer.requestId,
      correlationId: tracer.correlationId,
      runtimeId: tracer.runtimeId,
    });
    // Oyi Conversational Runtime Completion Programme, Phase 2 -- office_
    // internal conversation continuity. A no-op for every other surface
    // (returns the same objects back). See officeConversationContext.ts
    // for the full precedence rules; this only ever adjusts the DOMAIN
    // classification and/or reinjects a previously-sent *_context slot --
    // it never changes authority/permissions, which capabilityService.
    // canUse() still checks fresh against the CURRENT actor below.
    const continuity = await resolveOfficeConversationContinuity(context, resolvedTurn);
    if (continuity.source !== "unchanged") {
      logger.info("oyi_office_continuity_applied", {
        request_id: tracer.requestId,
        correlation_id: tracer.correlationId,
        thread_id: context.input.thread_id || null,
        actor_id: context.actor?.id || null,
        raw_domain: resolvedTurn.domain,
        resolved_domain: continuity.resolvedTurn.domain,
        source: continuity.source,
      });
    }
    context = continuity.context;
    resolvedTurn = continuity.resolvedTurn;
    tracer.stage("turn_resolved", {
      domain: resolvedTurn.domain,
      operation: resolvedTurn.operation,
      capability_key: resolvedTurn.capability_key,
      target_type: resolvedTurn.target?.object_type || null,
      target_source: resolvedTurn.target_source,
    });
    tracer.stage("authority_decided", {
      domain: resolvedTurn.domain,
      operation: resolvedTurn.operation,
      authority_result: resolvedTurn.authority.allowed ? "allowed" : "denied",
      tier: resolvedTurn.authority.tier,
    });
    // Timed power requests must not continue an immediate device workflow,
    // reach a device fallback, or approximate an unsupported schedule.
    if (context.input.surface === "consumer" && consumerTimedPowerRequest(context.input.message) && !namedSchedule && !parseDailyRoomLighting(context.input.message)) {
      const capability = syntheticOfficeActionCapability("consumer.automation.schedule_guard", "automations");
      const result: DomainResult = {
        status: "answered",
        answer: "I couldn't validate a schedule for that request. If the device is available in Automations, you can set it up there. Nothing was saved or switched.",
        presentation_policy: resultPresentation("text"),
      };
      const guardedResponse = await respondFromOfficeActionResult(context, resolvedTurn, capability, result);
      tracer.finish({ thread_id: guardedResponse.thread_id || null, response_state: guardedResponse.persistence_saved === false ? "unsaved" : "returned" });
      return guardedResponse;
    }
    if (activeWorkflow && !namedSchedule && !facilityWorkspaceRead) {
      const workflowCapability = capabilityRegistry.get(activeWorkflow.capability_key);
      if (workflowCapability) {
        let continuation: DomainResult | null = null;
        const workflowContext = { ...context, resolvedTurn, legacyFallback: () => canonicalUnavailableFallback({ ...context, resolvedTurn }, "durable_workflow_continuation") };
        if (activeWorkflow.capability_key === appointmentCapabilityKey && activeWorkflow.status === "awaiting_clarification" && !isCancellationText(context.input.message) && !isConfirmationText(context.input.message)) {
          continuation = await continueMaintenanceClarification(workflowContext, activeWorkflow);
        } else if (activeWorkflow.capability_key === visitorCreateKey && activeWorkflow.status === "awaiting_clarification" && !isCancellationText(context.input.message) && !isConfirmationText(context.input.message)) {
          continuation = await continueVisitorClarification(workflowContext, activeWorkflow);
        } else if (activeWorkflow.capability_key === automationLifecycleCapabilityKey && activeWorkflow.status === "awaiting_clarification" && !isCancellationText(context.input.message)) {
          continuation = await continueAutomationClarification(workflowContext, activeWorkflow);
        } else if (isConfirmationText(context.input.message) || isCancellationText(context.input.message)) {
          continuation = facilityDecisionReference(context) && workflowCapability.key !== facilityEventRulePauseKey
            ? { status: "permission_restricted", answer: "This Facility review no longer matches the active action.", presentation_policy: resultPresentation("text") }
            : await durableWorkflowContinuationResult(context, activeWorkflow, workflowCapability, tracer);
        } else if (activeWorkflow.status === "awaiting_clarification") {
          continuation = activeWorkflow.capability_key === automationLifecycleCapabilityKey ? await continueAutomationClarification(workflowContext, activeWorkflow) : await continueDeviceActionWorkflow(workflowContext, activeWorkflow);
        } else if (isContinueText(context.input.message)) {
          continuation = activeWorkflow.capability_key===visitorCreateKey ? (await durableWorkflowContinuationResult(context, activeWorkflow, workflowCapability, tracer)) || await pendingWorkflowStatusResult(activeWorkflow) : await pendingWorkflowStatusResult(activeWorkflow);
        }
        if (continuation) {
          let response = capabilityDomainResultToConversationResponse({
            context: workflowContext,
            capability: workflowCapability,
            result: continuation,
            evidence: [],
          });
          response.execution = {
            ...(response.execution || {}),
            orchestrator_v2: {
              request_id: tracer.requestId,
              correlation_id: tracer.correlationId,
              runtime_id: tracer.runtimeId,
              semantic_frame: frame,
              resolved_turn: resolvedTurn,
              capability_key: workflowCapability.key,
              capability_rollout_status: workflowCapability.rolloutStatus,
              capability_authority: null,
              legacy_fallback_used: false,
            },
          };
          // A terminal device execution has no read facts; explicitly persist its
          // authorised identity as the next conversational reference, not its requested state.
          const target = activeWorkflow.target;
          if (isConfirmationText(context.input.message) && continuation.metadata?.action_status &&
              activeWorkflow.domain === "devices" && target && ["device", "device_channel"].includes(target.object_type) &&
              activeWorkflow.actor_id === context.actor?.id && activeWorkflow.surface === context.input.surface &&
              target.home_id && target.home_id === context.oisContext?.home_id &&
              target.estate_id === context.oisContext?.estate_id) {
            const channel = target.channel_code;
            const id = channel && !target.canonical_id.endsWith(":" + channel) ? target.canonical_id + ":" + channel : target.canonical_id;
            const ref = { object_type: channel ? "device_channel" : target.object_type, canonical_id: id,
              label: target.label || "Device", occurred_at: null, metric: null, metric_value: null, status: null, attributes: {} };
            response.result_set = {
              version: 1, result_set_id: resolvedTurn.request_id, domain: "devices", capability_key: "devices.status.read",
              operation: "device.status", object_refs: [ref], timeframe: null, filters: {}, metric: null, result_count: 1,
              selected_object_ref: ref, source_request_id: resolvedTurn.request_id, source_thread_id: context.input.thread_id || null,
              source_message: context.input.message, created_at: new Date().toISOString()
            };
          }
          if (isConfirmationText(context.input.message) && continuation.metadata?.action_status === "confirmed" && activeWorkflow.capability_key === sceneLifecycleKey && target?.object_type === "scene" && activeWorkflow.actor_id === context.actor?.id && target.home_id === context.oisContext?.home_id && target.estate_id === context.oisContext?.estate_id) {
            const action = activeWorkflow.action_id ? await actionService.get(activeWorkflow.action_id) : null;
            const ref = {object_type:"scene",canonical_id:target.canonical_id,label: action?.requested_operation === "scene.edit" ? String((action.requested_state as any)?.name || target.label) : target.label || "Scene",occurred_at:null,metric:null,metric_value:null,status:null,attributes:{}};
            const deleted = action?.requested_operation === "scene.delete";
            response.result_set = {version:1,result_set_id:resolvedTurn.request_id,domain:"scenes",capability_key:sceneLifecycleKey,operation:action?.requested_operation||null,object_refs:deleted?[]:[ref],timeframe:null,filters:{},metric:null,result_count:deleted?0:1,selected_object_ref:deleted?null:ref,source_request_id:resolvedTurn.request_id,source_thread_id:context.input.thread_id||null,source_message:context.input.message,created_at:new Date().toISOString()};
          }
          response = await persistCapabilityResponse(context, response, response.truth, resolvedTurn, workflowCapability);
          tracer.finish({ thread_id: response.thread_id || null, response_state: response.persistence_saved === false ? "unsaved" : "returned" });
          return response;
        }
      }
    }
    // Settings help is contextual guidance, not a configuration execution.
    if (!activeWorkflow) {
      const guidance = settingsWorkspaceGuidance(context.input.surface, recordOf(context.input.context), context.input.message);
      if (guidance) {
        const capability = syntheticOfficeActionCapability("consumer.settings.guidance", "global");
        const result: DomainResult = { status: "answered", answer: guidance, presentation_policy: resultPresentation("text") };
        const response = await respondFromOfficeActionResult(context, resolvedTurn, capability, result);
        tracer.finish({ thread_id: response.thread_id || null, response_state: response.persistence_saved === false ? "unsaved" : "returned" });
        return response;
      }
    }
    // Wave 11 Consumer burn-down -- a bare "Do that." / "Do that every
    // Friday." with NO active device workflow to bind to (the block
    // above already handles every case where one exists) has nothing to
    // repeat. Honest, narrow, pronoun-anchored pattern only -- never
    // intercepts a full instruction that names its own target.
    if (!activeWorkflow && context.input.surface === "consumer" && context.input.thread_id && /^(?:please\s+)?do (?:that|this|it)(?:\s+every\s+[a-z]+)?[.!]*$/i.test(text(context.input.message))) {
      const capability = syntheticOfficeActionCapability("consumer.nothing_to_repeat", "global");
      const result: DomainResult = {
        status: "answered",
        answer: "I don't have a specific action in focus to repeat — please tell me exactly what to do.",
        presentation_policy: resultPresentation("text"),
      };
      const bareInstructionResponse = await respondFromOfficeActionResult(context, resolvedTurn, capability, result);
      tracer.finish({ thread_id: bareInstructionResponse.thread_id || null, response_state: bareInstructionResponse.persistence_saved === false ? "unsaved" : "returned" });
      return bareInstructionResponse;
    }
    // Wave 11 Consumer burn-down -- same principle as the bare
    // instruction check above, for an explicit confirm/cancel with no
    // active device workflow anywhere (the block above already handles
    // every case where one exists). "A bare yes/cancel with no pending
    // action must do nothing." isConfirmationText's "turn it on/off"
    // alternative is excluded here deliberately -- with NO workflow
    // active, "Turn it off." is a FRESH command that must still reach
    // devices.power.control to create one (see the required continuity
    // journey), not a confirmation of something that doesn't exist yet.
    if (!activeWorkflow && context.input.surface === "consumer" && context.input.thread_id && !/^turn it (?:on|off)\W*$/i.test(text(context.input.message)) && (isConfirmationText(context.input.message) || isCancellationText(context.input.message))) {
      const capability = syntheticOfficeActionCapability("consumer.nothing_pending", "global");
      const result: DomainResult = {
        status: "answered",
        answer: "There's nothing pending to confirm or cancel.",
        presentation_policy: resultPresentation("text"),
      };
      const nothingPendingResponse = await respondFromOfficeActionResult(context, resolvedTurn, capability, result);
      tracer.finish({ thread_id: nothingPendingResponse.thread_id || null, response_state: nothingPendingResponse.persistence_saved === false ? "unsaved" : "returned" });
      return nothingPendingResponse;
    }
    // Wave 11 Consumer burn-down -- "No, Monday." after a scheduling
    // request that was itself denied outright (e.g. automations are not
    // reachable from the consumer surface) has nothing pending to
    // reschedule. Same "no active workflow" gate as the two checks
    // above; the correct honest word is "not authorised" (the original
    // request's real denial reason), not a fabricated "nothing pending".
    if (!activeWorkflow && context.input.surface === "consumer" && context.input.thread_id && /^(?:no,?\s+)?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)[.!]*$/i.test(text(context.input.message))) {
      const capability = syntheticOfficeActionCapability("consumer.nothing_pending_reschedule", "global");
      const result: DomainResult = {
        status: "answered",
        answer: "That scheduling request was not authorised, so there's nothing pending to move.",
        presentation_policy: resultPresentation("text"),
      };
      const rescheduleResponse = await respondFromOfficeActionResult(context, resolvedTurn, capability, result);
      tracer.finish({ thread_id: rescheduleResponse.thread_id || null, response_state: rescheduleResponse.persistence_saved === false ? "unsaved" : "returned" });
      return rescheduleResponse;
    }
    // Oyi Conversational Runtime Completion Programme, Phase 3 -- a
    // pending/confirmed governed action proposal (office_internal only)
    // is checked next, same precedence tier as the device-workflow
    // confirmation block above it (a separate mechanism -- see
    // officeActionProposal.ts). Returns null when there's nothing to
    // handle, structurally a no-op for every other surface.
    const officeActionResponse = await handleOfficeActionProposalTurn(context, resolvedTurn, tracer).catch((error) => {
      logger.warn("oyi_office_action_proposal_turn_failed", {
        request_id: tracer.requestId,
        correlation_id: tracer.correlationId,
        thread_id: context.input.thread_id || null,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    });
    if (officeActionResponse) {
      tracer.finish({ thread_id: officeActionResponse.thread_id || null, response_state: officeActionResponse.persistence_saved === false ? "unsaved" : "returned" });
      return officeActionResponse;
    }
    // Oyi Communication Actions Runtime -- same precedence tier as the
    // governed action proposal check above (a separate mechanism; a
    // pending communication and a pending Task/Meeting mutation can
    // coexist, checked independently). Returns null when there's
    // nothing to handle.
    const communicationResponse = await handleCommunicationTurn(context, resolvedTurn, tracer).catch((error) => {
      logger.warn("oyi_communication_turn_failed", {
        request_id: tracer.requestId,
        correlation_id: tracer.correlationId,
        thread_id: context.input.thread_id || null,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    });
    if (communicationResponse) {
      tracer.finish({ thread_id: communicationResponse.thread_id || null, response_state: communicationResponse.persistence_saved === false ? "unsaved" : "returned" });
      return communicationResponse;
    }
    // Wave 11 Oma burn-down -- same precedence tier; an honest "not
    // supported yet" for record-creation requests, which have no
    // governed-mutation path (see handleTaskCreationRequestTurn's header
    // note). Returns null when the message isn't shaped like one.
    const taskCreationResponse = await handleTaskCreationRequestTurn(context, resolvedTurn, tracer).catch((error) => {
      logger.warn("oyi_task_creation_request_turn_failed", {
        request_id: tracer.requestId,
        correlation_id: tracer.correlationId,
        thread_id: context.input.thread_id || null,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    });
    if (taskCreationResponse) {
      tracer.finish({ thread_id: taskCreationResponse.thread_id || null, response_state: taskCreationResponse.persistence_saved === false ? "unsaved" : "returned" });
      return taskCreationResponse;
    }
    // Oyi Autonomous Work Runtime -- same precedence tier as the
    // communication-turn check above (a separate mechanism; a pending
    // goal proposal and a pending communication/Task mutation can
    // coexist, checked independently). Returns null when there's
    // nothing to handle.
    const goalResponse = await handleGoalConversationTurn(context, resolvedTurn, tracer).catch((error) => {
      logger.warn("oyi_goal_conversation_turn_failed", {
        request_id: tracer.requestId,
        correlation_id: tracer.correlationId,
        thread_id: context.input.thread_id || null,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    });
    if (goalResponse) {
      tracer.finish({ thread_id: goalResponse.thread_id || null, response_state: goalResponse.persistence_saved === false ? "unsaved" : "returned" });
      return goalResponse;
    }
    // Wave 11 Oma burn-down -- same precedence tier; nothing above had a
    // pending action, so a bare confirmation has nothing to act on.
    const bareConfirmResponse = await handleBareConfirmationNothingPendingTurn(context, resolvedTurn).catch((error) => {
      logger.warn("oyi_bare_confirmation_turn_failed", {
        request_id: tracer.requestId,
        correlation_id: tracer.correlationId,
        thread_id: context.input.thread_id || null,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    });
    if (bareConfirmResponse) {
      tracer.finish({ thread_id: bareConfirmResponse.thread_id || null, response_state: bareConfirmResponse.persistence_saved === false ? "unsaved" : "returned" });
      return bareConfirmResponse;
    }
    // Wave 11 Consumer burn-down -- same precedence tier; a generic
    // condense-the-previous-answer request with no domain of its own.
    const shortVersionResponse = await handleShortVersionRequestTurn(context, resolvedTurn).catch((error) => {
      logger.warn("oyi_short_version_request_turn_failed", {
        request_id: tracer.requestId,
        correlation_id: tracer.correlationId,
        thread_id: context.input.thread_id || null,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    });
    if (shortVersionResponse) {
      tracer.finish({ thread_id: shortVersionResponse.thread_id || null, response_state: shortVersionResponse.persistence_saved === false ? "unsaved" : "returned" });
      return shortVersionResponse;
    }
    // Generic follow-up resolution runs before normal capability routing —
    // a pending device-action confirmation (handled above) always wins, but
    // an ordinal/pronoun/temporal follow-up against the previous turn's
    // result set is tried next, before falling through to fresh semantic
    // routing. Returns null (never throws) when there's nothing to resolve.
    const followUpResponse = namedSchedule || frame.operation === "communications.unread_counts" || facilityWorkspaceRead ? null : await attemptFollowUpResolution(context, resolvedTurn, tracer).catch((error) => {
      logger.warn("oyi_followup_resolution_failed", {
        request_id: tracer.requestId,
        correlation_id: tracer.correlationId,
        thread_id: context.input.thread_id || null,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    });
    if (followUpResponse) return followUpResponse;
    const selection = boolFlag("OYI_ORCHESTRATOR_V2_ENABLED", true)
      ? capabilityService.resolve({ ...context, resolvedTurn })
      : { capability: null, matched_capability: null, rollout_status: "disabled" as const, authority: null, resolution_outcome: "declared_disabled" as const, legacy_fallback_reason: "orchestrator_v2_disabled" };
    // office_internal/public_corporate have no capability module for
    // every domain a Consumer/Facility module claims (e.g. "home"), so
    // resolve() can still pick a Consumer/Facility-only module as the
    // single top-scoring candidate. That candidate is always denied here
    // with reason "surface_not_supported" — an architectural mismatch,
    // not a real permission problem — so it's folded into "no capability
    // matched" rather than surfaced as "You are not authorised...".
    // A genuine RBAC denial (missing_permission) is untouched and still
    // reported as a real denial below.
    const isBusinessSurface = context.input.surface === "office_internal" || context.input.surface === "public_corporate";
    const architecturalMismatch = isBusinessSurface && Boolean(selection.authority) && !selection.authority!.allowed && selection.authority!.reason === "surface_not_supported";
    const capability = architecturalMismatch ? null : selection.capability;
    const matchedCapability = architecturalMismatch ? null : selection.matched_capability;
    logger.info("oyi_capability_resolved", {
      request_id: tracer.requestId,
      correlation_id: tracer.correlationId,
      thread_id: context.input.thread_id || null,
      actor_id: context.actor?.id || null,
      surface: context.input.surface,
      capability_key: capability?.key || matchedCapability?.key || null,
      domain: resolvedTurn.domain,
      rollout_status: selection.rollout_status,
      target_type: resolvedTurn.target?.object_type || null,
      authority_allowed: selection.authority?.allowed ?? null,
      resolution_outcome: selection.resolution_outcome,
      legacy_fallback_reason: selection.legacy_fallback_reason,
    });
    tracer.stage("capability_selected", {
      domain: resolvedTurn.domain,
      operation: resolvedTurn.operation,
      capability_key: capability?.key || matchedCapability?.key || "legacy",
      rollout_status: selection.rollout_status || "legacy_fallback",
      resolution_outcome: selection.resolution_outcome,
      authority_allowed: architecturalMismatch ? null : selection.authority ? selection.authority.allowed : null,
      authority_reason: architecturalMismatch ? null : selection.authority && !selection.authority.allowed ? selection.authority.reason || null : null,
    });

    const legacyFallback = async () => {
      const reason = architecturalMismatch ? "capability_surface_mismatch" : selection.legacy_fallback_reason || "unimplemented_capability";
      if (isBusinessSurface) {
        // Never reach the former legacy adapter — Consumer/
        // Facility's device/room target resolver — for these two
        // surfaces. It has no notion of a CRM lead, a report or a
        // corporate topic, so every unmatched query used to fall into
        // its generic "Which item should I inspect?" clarification.
        tracer.stage("canonical_terminal_response", { domain: resolvedTurn.domain, operation: resolvedTurn.operation, reason, outcome: "business_surface_fallback", fallback_owner: "business_surface_fallback" });
        incrementCanonicalConversationOutcome("business_surface_fallback", reason, resolvedTurn.domain, resolvedTurn.operation);
        logger.info("oyi_business_surface_fallback", {
          request_id: tracer.requestId,
          correlation_id: tracer.correlationId,
          thread_id: context.input.thread_id || null,
          actor_id: context.actor?.id || null,
          surface: context.input.surface,
          domain: resolvedTurn.domain,
          legacy_fallback_reason: reason,
          fallback_owner: "business_surface_fallback",
        });
        return buildBusinessSurfaceFallbackResponse({ ...context, resolvedTurn }, architecturalMismatch ? selection.matched_capability?.domain || null : null);
      }
      const outcome = selection.resolution_outcome === "no_match" ? "capability_no_match" : "canonical_unsupported";
      tracer.stage("canonical_terminal_response", { domain: resolvedTurn.domain, operation: resolvedTurn.operation, reason, outcome, fallback_owner: "canonical_conversation" });
      incrementCanonicalConversationOutcome(outcome, reason, resolvedTurn.domain, resolvedTurn.operation);
      logger.info("oyi_capability_legacy_fallback", {
        request_id: tracer.requestId,
        correlation_id: tracer.correlationId,
        thread_id: context.input.thread_id || null,
        actor_id: context.actor?.id || null,
        surface: context.input.surface,
        capability_key: capability?.key || matchedCapability?.key || null,
        domain: resolvedTurn.domain,
        rollout_status: selection.rollout_status,
        target_type: resolvedTurn.target?.object_type || null,
        legacy_fallback_reason: reason,
        fallback_owner: "legacy_conversation_adapter",
      });
      return canonicalUnavailableFallback({ ...context, resolvedTurn }, reason);
    };

    let response: ConversationRunResult;
    let capabilityOwnsResponse: CapabilityModule | null = null;
    if (capability) {
      const capabilityContext = { ...context, resolvedTurn, legacyFallback };
      if (capability.key === "devices.power.control") {
        deviceActionOrchestratorTrace("oyi_device_action_capability_resolved", context, resolvedTurn, tracer, {
          rollout_status: capability.rolloutStatus,
          authority_allowed: selection.authority?.allowed ?? null,
          target_type: resolvedTurn.target?.object_type || null,
          target_id: resolvedTurn.target?.canonical_id || null,
          target_label: resolvedTurn.target?.label || null,
          channel_code: resolvedTurn.target?.channel_code || null,
        });
      }
      if (selection.authority && !selection.authority.allowed) {
        const result: DomainResult = {
          status: "permission_restricted",
          answer: "You are not authorised to use that Oyi capability from this surface or scope.",
          presentation_policy: { primary: "text", allowed_supporting_blocks: ["text"], allowed_action_types: [], suppress_awareness: true, suppress_context_chips: true, suppress_duplicate_status: true, snapshot_mode: "none", auto_navigation: false },
          metadata: { reason: selection.authority.reason, required_permissions: selection.authority.required_permissions },
        };
        response = capabilityDomainResultToConversationResponse({ context: capabilityContext, capability, result, evidence: [] });
        capabilityOwnsResponse = capability;
      } else {
        const resolution = await capability.resolve(capabilityContext);
        if (resolution.supported && capability.buildReadResponse) {
          tracer.stage("evidence_planned", { domain: resolvedTurn.domain, operation: resolvedTurn.operation, capability_key: capability.key });
          const evidence = await capability.collectEvidence(capabilityContext);
          const evidenceAuthority = capabilityService.assertEvidenceAllowed(capability, evidence, {
            actor: context.actor,
            oisContext: context.oisContext,
            surface: context.input.surface,
            scope: selection.authority?.scope || resolvedTurn.scope,
          });
          tracer.stage("evidence_loaded", { domain: resolvedTurn.domain, operation: resolvedTurn.operation, capability_key: capability.key, evidence_count: evidence.length });
          logger.info("oyi_capability_evidence_loaded", {
            request_id: tracer.requestId,
            correlation_id: tracer.correlationId,
            thread_id: context.input.thread_id || null,
            actor_id: context.actor?.id || null,
            surface: context.input.surface,
            capability_key: capability.key,
            domain: capability.domain,
            rollout_status: capability.rolloutStatus,
            target_type: resolvedTurn.target?.object_type || null,
            authority_allowed: evidenceAuthority.allowed,
            evidence_count: evidence.length,
            reason: evidenceAuthority.reason,
          });
          let result = evidenceAuthority.allowed
            ? capability.key === "global.capabilities.read"
              ? buildCapabilityAdvertisingResult({ service: capabilityService, context })
              : await capability.buildReadResponse(capabilityContext, evidence) as DomainResult
            : {
              status: "permission_restricted",
              answer: "The evidence for that capability is restricted for this surface or scope.",
              presentation_policy: { primary: "text", allowed_supporting_blocks: ["text"], allowed_action_types: [], suppress_awareness: true, suppress_context_chips: true, suppress_duplicate_status: true, snapshot_mode: "none", auto_navigation: false },
              metadata: { reason: evidenceAuthority.reason },
            } as DomainResult;
          if (evidenceAuthority.allowed && capability.key !== "global.capabilities.read") {
            result = enforceReadResultRespectsEvidence({ capability, result, evidence, tracer });
          }
          response = capabilityDomainResultToConversationResponse({ context: capabilityContext, capability, result, evidence });
          capabilityOwnsResponse = capability;
          logger.info("oyi_capability_handler_completed", {
            request_id: tracer.requestId,
            correlation_id: tracer.correlationId,
            thread_id: context.input.thread_id || null,
            actor_id: context.actor?.id || null,
            surface: context.input.surface,
            capability_key: capability.key,
            domain: capability.domain,
            rollout_status: capability.rolloutStatus,
            target_type: resolvedTurn.target?.object_type || null,
            evidence_count: evidence.length,
            result_type: result.status,
          });
        } else if (resolution.supported && capability.createDraft) {
          let draft: DomainResult | ConversationRunResult;
          try {
            draft = await capability.createDraft(capabilityContext);
          } catch (error) {
            logger.error("oyi_device_action_request_failed", {
              request_id: tracer.requestId,
              correlation_id: tracer.correlationId,
              thread_id: context.input.thread_id || null,
              actor_id: context.actor?.id || null,
              surface: context.input.surface,
              semantic_operation: resolvedTurn.semantic_frame.operation,
              capability_key: capability.key,
              target_type: resolvedTurn.target?.object_type || null,
              target_id: resolvedTurn.target?.canonical_id || null,
              target_label: resolvedTurn.target?.label || null,
              channel_code: resolvedTurn.target?.channel_code || null,
              failure_stage: "action_preparation",
              error_class: safeErrorClass(error),
              safe_error_code: safeErrorCode(error),
              error_message: (error as any)?.message || String(error),
            });
            const result: DomainResult = {
              status: "unavailable",
              answer: "I could not safely prepare that device command. I did not send any command.",
              presentation_policy: { primary: "text", allowed_supporting_blocks: ["text"], allowed_action_types: [], suppress_awareness: true, suppress_context_chips: true, suppress_duplicate_status: true, snapshot_mode: "none", auto_navigation: false },
              metadata: { failure_stage: "action_preparation", safe_error_code: safeErrorCode(error) },
            };
            draft = result;
          }
          response = typeof (draft as any).answer === "string" && !(draft as any).reply
            ? capabilityDomainResultToConversationResponse({ context: capabilityContext, capability, result: draft as DomainResult, evidence: [] })
            : draft as ConversationRunResult;
          capabilityOwnsResponse = capability;
        } else {
          response = await legacyFallback();
        }
      }
    } else if (matchedCapability && selection.legacy_fallback_reason?.startsWith("capability_")) {
      const reason = selection.legacy_fallback_reason;
      logger.info("oyi_capability_not_enabled", {
        request_id: tracer.requestId,
        correlation_id: tracer.correlationId,
        thread_id: context.input.thread_id || null,
        actor_id: context.actor?.id || null,
        surface: context.input.surface,
        capability_key: matchedCapability.key,
        domain: matchedCapability.domain,
        rollout_status: matchedCapability.rolloutStatus,
        fallback_reason: reason,
        fallback_owner: "canonical_capability_fallback",
      });
      logger.info("oyi_capability_legacy_fallback", {
        request_id: tracer.requestId,
        correlation_id: tracer.correlationId,
        thread_id: context.input.thread_id || null,
        actor_id: context.actor?.id || null,
        surface: context.input.surface,
        capability_key: matchedCapability.key,
        domain: matchedCapability.domain,
        rollout_status: matchedCapability.rolloutStatus,
        target_type: resolvedTurn.target?.object_type || null,
        legacy_fallback_reason: reason,
        fallback_owner: "canonical_capability_fallback",
      });
      response = capabilityDomainResultToConversationResponse({
        context: { ...context, resolvedTurn, legacyFallback },
        capability: matchedCapability,
        result: nonEnabledCapabilityResult(matchedCapability, reason),
        evidence: [],
      });
      capabilityOwnsResponse = matchedCapability;
    } else {
      response = await legacyFallback();
    }

    try {
      assertNoUnverifiedGenericSuccess(response.answer || response.reply || response.message || "", Array.isArray(response.sources) ? response.sources.length : 0);
    } catch (error) {
      logger.warn("oyi_generic_success_firewall_blocked", { error, domain: resolvedTurn.domain, operation: resolvedTurn.operation });
      throw error;
    }
    response.execution = {
      ...(response.execution || {}),
      orchestrator_v2: {
        request_id: tracer.requestId,
        correlation_id: tracer.correlationId,
        runtime_id: tracer.runtimeId,
        semantic_frame: frame,
        resolved_turn: resolvedTurn,
        capability_key: capability?.key || matchedCapability?.key || "legacy",
        capability_rollout_status: selection.rollout_status,
        capability_authority: selection.authority,
        resolution_outcome: selection.resolution_outcome,
        legacy_fallback_used: !capability || Boolean(selection.legacy_fallback_reason),
      },
    };
    if (capabilityOwnsResponse) {
      response = await persistCapabilityResponse(context, response, response.truth, resolvedTurn, capabilityOwnsResponse);
    } else {
      const classification = isBusinessSurface ? "business_surface_fallback" : selection.resolution_outcome === "no_match" ? "capability_no_match" : "canonical_unsupported";
      response = await persistTerminalConversationResponse(context, response, response.truth, resolvedTurn, classification);
    }
    tracer.stage("response_composed", { domain: resolvedTurn.domain, operation: resolvedTurn.operation, capability_key: capability?.key || matchedCapability?.key || "legacy" });
    tracer.stage("persistence_completed", { thread_id: response.thread_id || null, persistence_saved: response.persistence_saved === false ? "false" : "true" });
    tracer.finish({ thread_id: response.thread_id || null, response_state: response.persistence_saved === false ? "unsaved" : "returned" });
    return response;
  }
}

export const conversationOrchestrator = new ConversationOrchestrator();
