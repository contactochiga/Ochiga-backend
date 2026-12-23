import { isVisitorObjectType, isExplicitVisitorList, parseVisitorReadTarget } from "../domains/visitors/visitorReadTarget";
import { visitorCard } from "../../services/visitorLifecycle";
import { buildMaintenanceResponseCard } from "../presentation/maintenanceResponseCard";
import { loadFacilityAutomationApprovals } from "../domains/automations/facilityAutomationApprovalsRead";
import { facilityOperationalReportIntent } from "../interpretation/facilityOperationalReportIntent";
import { buildFacilityOperationalReportAnswer, loadFacilityOperationalReport } from "../domains/reports/facilityOperationalReport";
import { facilityAutomationInventoryIntent } from "../interpretation/facilityAutomationInventoryIntent";
import { facilityAutomationApprovalsIntent } from "../interpretation/facilityAutomationApprovalsIntent";
import { buildFacilityAutomationInventoryAnswer, loadFacilityAutomationInventory } from "../domains/automations/facilityAutomationRead";
import { consumerElectricityRead, isMaintenanceOpenSelectionQuestion } from "../interpretation/consumerStatusQuestions";
import { facilityContactIds } from "../../controllers/messagesController";
import { namedConversationRead } from "../interpretation/SemanticFrameParser";
import { buildResultSetContext } from "../context/resultSetContext";
import { isMaintenanceLifecycleFollowUp } from "../domains/maintenance/maintenanceTargetResolver";
import type { CapabilityContext, CapabilityModule, CapabilityPresentationPolicy, CapabilityRolloutStatus, EvidenceRequirement, ScopeRequirement } from "../contracts/capability";
import type { DomainResult } from "../contracts/domainResult";
import type { OyiEvidence } from "../contracts/evidence";
import { evidenceEnvelope } from "../evidence/EvidenceEnvelope";
import type { IntelligenceFact } from "../contracts/canonicalConversation";
import type { OyiDomain } from "../runtime/languageUnderstanding";
import type { PresentationPolicy } from "../contracts/presentation";
import { resolveIntentContract, factAppliesToContract, isFailureFact, presentationFactPredicates } from "../runtime/canonicalTurnResolution";
import { loadHomeDeviceInventoryFacts, loadRecentDeviceChangeFacts, dedupeIntelligenceFacts } from "../domains/devices/deviceEvidence";
import { buildDeviceAvailabilityInventoryAnswer, buildRecentChangesAnswer, buildWalletHistoryAnswer, tableBlockForContract } from "../presentation/conversationAnswerPresentation";
import { buildDeviceFailureHistoryAnswer, buildDeviceDiagnosisAnswer, buildDeviceRelationshipsAnswer } from "../domains/devices/deviceConversationAnswers";
import { loadWalletTransactionFacts, loadWalletBalanceFacts } from "../domains/wallet/walletEvidence";
import { loadUtilitySpendingFacts, loadServiceAccountFacts, loadUtilityTariffFacts, loadUtilityPurchaseFacts, UTILITY_SERVICE_KEYS } from "../domains/utilities/utilityEvidence";
import { buildUtilitySpendingAnswer, buildUtilityActiveAnswer, buildElectricityAccountAnswer, buildUtilityTariffAnswer, buildUtilityPurchasesAnswer } from "../domains/utilities/utilityConversationAnswers";
import { isUnresolvedMaintenanceStatus, loadMaintenanceRequestFacts } from "../domains/maintenance/maintenanceEvidence";
import { loadVisitorAccessFacts, requestsPendingVisitorAccess } from "../domains/visitors/visitorEvidence";
import { selectMaintenanceDetailFact, buildMaintenanceDetailAnswer, buildMaintenanceRequestsAnswer, buildOpenMaintenanceRequestsAnswer, buildVisitorAccessAnswer, buildWalletBalanceAnswer } from "../presentation/conversationAnswerPresentation";
import { loadSecurityIncidentFacts } from "../domains/security/securityEvidence";
import { buildSecurityIncidentsAnswer } from "../domains/security/securityConversationAnswers";
import { loadServicesActiveFacts } from "../domains/services/serviceEvidence";
import { buildServicesActiveAnswer } from "../domains/services/serviceConversationAnswers";
import { loadCommunityPostFacts } from "../domains/community/communityEvidence";
import { buildCommunityLatestAnswer, buildCommunitySelectedAnswer, buildCommunityPostPresentation } from "../domains/community/communityConversationAnswers";
import { loadSceneFacts, loadAutomationFacts, loadAutomationRunFacts } from "../domains/automations/sceneAutomationEvidence";
import { buildSceneAutomationReadAnswer, buildAutomationRunsAnswer } from "../domains/automations/sceneAutomationConversationAnswers";
import type { SemanticFrame } from "../contracts/semanticFrame";
import { buildRoomHomeCapabilities } from "../domains/roomHome/roomHomeCapabilities";
import { buildIntelligenceCapabilities } from "../domains/intelligence/intelligenceCapabilities";
import { classifyFreshness as classifyFreshnessBucket, type FreshnessBucket } from "../domains/contributorSummary";
import { supabaseAdmin } from "../../supabase/supabaseClient";
import { cameraAccessActor, canAccessCamera } from "../../modules/cameras/cameraAccess.policy";
import { resolveCameraCurrentStates } from "../../modules/cameras/cameraCurrentStateAuthority";
import { cameraStateExplanation } from "../../modules/cameras/cameraCurrentStatePresentation";

function text(value: unknown) {
  return String(value ?? "").trim();
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

// Wave 6 Slice 12: fact.freshness carries two legitimate shapes across the
// codebase -- (a) an already-classified OyiEvidence bucket literal (e.g.
// runtimeEvidenceForDevice, which runs contracts/freshness.ts's own
// classifier before the fact is built) or (b) a raw ISO observation
// timestamp / domain sentinel ("unknown"/"unavailable"/"historical"), the
// contract every other evidence loader follows (see deviceEvidence.ts's own
// "raw timestamp-or-unknown" comment). Shape (a) must pass through
// unchanged; shape (b) must be classified by age using the existing
// domain-aware classifier, never defaulted to "fresh" just because it looks
// date-shaped -- that silently fabricated freshness regardless of actual age.
const EVIDENCE_FRESHNESS_LITERALS = new Set(["fresh", "stale", "expired", "unknown", "unobservable", "provider_disconnected"]);

function mapFreshnessBucketToEvidenceFreshness(bucket: FreshnessBucket): OyiEvidence["freshness"] {
  switch (bucket) {
    case "fresh": return "fresh";
    case "recent": return "stale";
    case "stale": return "stale";
    case "historical": return "expired";
    case "unavailable": return "unobservable";
    case "unknown":
    default:
      return "unknown";
  }
}

function normalizeFreshness(value: unknown, domain: string): OyiEvidence["freshness"] {
  const raw = text(value).toLowerCase();
  if (EVIDENCE_FRESHNESS_LITERALS.has(raw)) return raw as OyiEvidence["freshness"];
  return mapFreshnessBucketToEvidenceFreshness(classifyFreshnessBucket(domain, value, Date.now()));
}

function privacyForFact(fact: IntelligenceFact): OyiEvidence["privacy_class"] {
  const raw = text((fact as any).privacy_class).toLowerCase();
  if (/financial|wallet|transaction/.test(`${raw} ${fact.domain} ${fact.fact_type}`)) return "financial_sensitive";
  if (/security|credential|access/.test(`${raw} ${fact.domain} ${fact.fact_type}`)) return "security_sensitive";
  if (/resident|home|household|device/.test(raw)) return "household_private";
  return "household_private";
}

export function evidenceFromFact(fact: IntelligenceFact): OyiEvidence {
  return evidenceEnvelope({
    evidence_id: `capability:${fact.fact_id}`,
    domain: fact.domain as OyiDomain,
    type: fact.fact_type,
    object_type: fact.object?.object_type || null,
    object_id: fact.object?.canonical_id || null,
    object_ref: {
      object_type: fact.object?.object_type || null,
      object_id: fact.object?.canonical_id || null,
      label: fact.object?.label || null,
    },
    source: "domain_adapter",
    source_type: fact.source_type as any,
    source_id: fact.source_id || fact.fact_id,
    observed_at: fact.observed_at || fact.occurred_at || null,
    freshness: normalizeFreshness(fact.freshness, fact.domain),
    truth_class: fact.truth_state === "permission_restricted" ? "permission_restricted" : fact.truth_state === "unavailable" ? "unavailable" : "source_record",
    privacy_class: privacyForFact(fact),
    permissions: fact.permissions || [],
    authorised_scope: {
      estate_id: fact.scope?.estate_id || null,
      building_id: (fact.scope as any)?.building_id || null,
      home_id: fact.scope?.home_id || null,
      room_id: fact.scope?.room_id || null,
    },
    confidence: Number(fact.confidence || 0.75),
    payload: { fact },
  });
}

export function factsFromEvidence(evidence: OyiEvidence[]): IntelligenceFact[] {
  return evidence.map((item) => recordOf(item.payload).fact).filter((item): item is IntelligenceFact => Boolean(item && typeof item === "object"));
}

export function targetRecord(context: CapabilityContext) {
  return {
    objectType: context.resolvedTurn.target?.object_type || null,
    objectId: context.resolvedTurn.target?.canonical_id || null,
    objectName: context.resolvedTurn.target?.label || null,
  };
}

export function requestContract(context: CapabilityContext) {
  return resolveIntentContract(context.input, null, targetRecord(context));
}

function capabilityPresentation(primary: CapabilityPresentationPolicy["primary"]): CapabilityPresentationPolicy {
  return { primary, expose_evidence: "summary", allow_internal_ids: false };
}

export function resultPresentation(primary: PresentationPolicy["primary"]): PresentationPolicy {
  return {
    primary,
    allowed_supporting_blocks: primary === "table" ? ["text", "table"] : primary === "list" ? ["text", "list"] : ["text"],
    allowed_action_types: [],
    suppress_awareness: true,
    suppress_context_chips: true,
    suppress_duplicate_status: true,
    snapshot_mode: primary === "table" || primary === "list" ? "current_state_snapshot" : "none",
    auto_navigation: false,
  };
}

export function readRequirement(domain: OyiDomain, evidenceType: string): EvidenceRequirement {
  return { domain, evidence_type: evidenceType, freshness: ["fresh", "stale", "expired", "unknown", "provider_disconnected"], required: true };
}

export const homeScope: ScopeRequirement[] = [{ scope: "home", required: true }];
// Estate-level requirement — used by capabilities whose loaders branch
// scope by surface (home_id for consumer, estate_id for facility), so a
// facility-surface estate-wide read is never rejected for lacking a home_id.
export const estateScope: ScopeRequirement[] = [{ scope: "estate", required: true }];

export type ReadModuleInput = {
  key: string;
  domain: OyiDomain;
  operations: string[];
  supportedSurfaces: CapabilityModule["supported_surfaces"];
  permissions: string[];
  evidenceRequirements: EvidenceRequirement[];
  scopeRequirements?: ScopeRequirement[];
  supports: (frame: SemanticFrame) => boolean;
  collect: (context: CapabilityContext) => Promise<OyiEvidence[]>;
  answer: (context: CapabilityContext, evidence: OyiEvidence[]) => Promise<DomainResult> | DomainResult;
  rolloutStatus?: CapabilityRolloutStatus;
  primary?: CapabilityPresentationPolicy["primary"];
};

export function readModule(input: ReadModuleInput): CapabilityModule {
  return {
    key: input.key,
    domain: input.domain,
    rolloutStatus: input.rolloutStatus || "enabled",
    operations: input.operations,
    supported_surfaces: input.supportedSurfaces,
    scope_requirements: input.scopeRequirements || [],
    permission_requirements: input.permissions,
    risk_class: "read",
    confirmation_policy: "none",
    evidence_requirements: input.evidenceRequirements,
    presentation_policy: capabilityPresentation(input.primary || "text"),
    supports: input.supports,
    async resolve() {
      return { supported: true, reason: null };
    },
    collectEvidence: input.collect,
    buildReadResponse: async (context, evidence) => input.answer(context, evidence),
  };
}

// Sentinel so a mis-flipped rollout_status can be caught at registration
// time (see assertEnabledCapabilityHasAdapter in CapabilityRollout.ts)
// rather than silently advertising a capability whose evidence collector
// never actually loads anything.
function declaredModuleStubCollect(): Promise<OyiEvidence[]> {
  return Promise.resolve([]);
}
(declaredModuleStubCollect as any).__isDeclaredStub = true;

function declaredModule(input: {
  key: string;
  domain: OyiDomain;
  operations: string[];
  supportedSurfaces: CapabilityModule["supported_surfaces"];
  status: CapabilityRolloutStatus;
  permissions?: string[];
  evidence?: EvidenceRequirement[];
  supports?: (frame: SemanticFrame) => boolean;
}) {
  return readModule({
    key: input.key,
    domain: input.domain,
    operations: input.operations,
    supportedSurfaces: input.supportedSurfaces,
    permissions: input.permissions || [],
    evidenceRequirements: input.evidence || [],
    rolloutStatus: input.status,
    supports: input.supports || ((frame) => frame.domain === input.domain),
    collect: declaredModuleStubCollect,
    answer: () => ({ status: "unsupported", answer: `${input.key} is not enabled yet.`, presentation_policy: resultPresentation("text") }),
  });
}

async function deviceInventoryEvidence(context: CapabilityContext) {
  const facts = await loadHomeDeviceInventoryFacts(context.input, context.oisContext);
  return dedupeIntelligenceFacts(facts).map(evidenceFromFact);
}

async function recentDeviceEvidence(context: CapabilityContext) {
  const contract = requestContract(context);
  const facts = await loadRecentDeviceChangeFacts(context.input, context.oisContext, contract, null);
  return dedupeIntelligenceFacts(facts).map(evidenceFromFact);
}

async function facilityCameraEvidence(context: CapabilityContext): Promise<OyiEvidence[]> {
  const estateId = text(context.oisContext?.estate_id || context.actor?.estate_id);
  if (!estateId || !context.actor?.id) return [];
  const accessActor = cameraAccessActor(context.actor, { estate_id: estateId, home_id: null });
  try {
    const { data, error } = await supabaseAdmin.from("facility_cameras")
      .select("id,estate_id,home_id,privacy_scope,metadata,name,location")
      .eq("estate_id", estateId).limit(100);
    if (error) throw error;
    const authorised = (data || []).filter((row: any) => canAccessCamera(row, accessActor).ok);
    const states = await resolveCameraCurrentStates(estateId, authorised.map((row: any) => row.id), accessActor);
    const names = new Map(authorised.map((row: any) => [String(row.id), text(row.name) || "Camera"]));
    return states.map((state) => evidenceFromFact({
      fact_id: `camera-current-state:${state.cameraId}`,
      domain: "cameras", fact_type: "camera_current_state",
      scope: { estate_id: estateId, home_id: null, room_id: null },
      object: { object_type: "camera", canonical_id: state.cameraId, label: names.get(state.cameraId) || "Camera" },
      statement: `${names.get(state.cameraId) || "Camera"}: ${cameraStateExplanation(state)} `,
      value: { overall: state.overall, video_evidence: state.videoEvidence, observed_at: state.observedAt },
      previous_value: null, occurred_at: state.observedAt, observed_at: new Date().toISOString(),
      source_type: "database", source_id: state.cameraId, truth_state: "confirmed",
      confidence: state.overall === "unknown" ? 0.4 : 0.9,
      freshness: state.observedAt || "unknown", privacy_class: "facility_sensitive",
      permissions: ["cameras.view"], evidence: [{ type: "camera_current_state", id: state.cameraId, overall: state.overall }],
    } as IntelligenceFact));
  } catch {
    return [evidenceFromFact({
      fact_id: `camera-current-state-unavailable:${context.resolvedTurn.request_id}`,
      domain: "cameras", fact_type: "camera_current_state",
      scope: { estate_id: estateId, home_id: null, room_id: null },
      object: { object_type: "camera", canonical_id: estateId, label: "Estate cameras" },
      statement: "Camera current-state evidence could not be loaded.", value: null,
      previous_value: null, occurred_at: null, observed_at: new Date().toISOString(),
      source_type: "database", source_id: null, truth_state: "unavailable",
      confidence: 0, freshness: "unavailable", privacy_class: "facility_sensitive",
      permissions: ["cameras.view"], evidence: [{ type: "camera_current_state", status: "unavailable" }],
    } as IntelligenceFact)];
  }
}

function deviceStatusSupports(frame: SemanticFrame) {
  return frame.domain === "devices" && ["inform", "inspect", "list", "summarize", "device.status"].includes(frame.operation);
}

export async function communicationEvidence(context: CapabilityContext, domain: "messages" | "notifications", countsOnly = false): Promise<OyiEvidence[]> {
  const actor = context.actor;
  const home = context.oisContext?.home_id;
  const estate = context.oisContext?.estate_id;
  const permission = domain + ".read";
  const evidenceType = domain === "messages" ? "relationship_context" : "notification_inbox";
  if (!actor?.id || context.oisContext?.actor_id !== actor.id || !home || !estate ||
      context.resolvedTurn.scope.home_id !== home || context.resolvedTurn.scope.estate_id !== estate) return [];
  const fact = (statement: string, available: boolean, counts: Record<string, number> | null = null) => evidenceFromFact({
    fact_id: domain + ":" + context.resolvedTurn.request_id, domain, fact_type: evidenceType,
    scope: { estate_id: estate, home_id: home, room_id: null }, object: null, statement,
    value: counts, previous_value: null, occurred_at: null, observed_at: new Date().toISOString(),
    source_type: "database", source_id: null, truth_state: available ? "confirmed" : "unavailable",
    confidence: available ? 0.95 : 0, freshness: available ? "fresh" : "unavailable",
    permissions: [permission], privacy_class: "resident_private", evidence: [],
  } as IntelligenceFact);
  try {
    const membership = await supabaseAdmin.from("home_memberships").select("id,homes(estate_id)")
      .eq("user_id", actor.id).eq("home_id", home).eq("status", "active").maybeSingle();
    if (membership.error) throw membership.error;
    const joined = (membership.data as any)?.homes;
    if (!membership.data?.id || (Array.isArray(joined) ? joined[0]?.estate_id : joined?.estate_id) !== estate) return [];
    if (domain === "messages") {
      const members = await supabaseAdmin.from("dm_thread_members").select("thread_id,last_read_at")
        .eq("user_id", actor.id).eq("estate_id", estate).eq("home_id", home).eq("is_active", true).limit(201);
      if (members.error) throw members.error;
      const rows = members.data || [];
      if (rows.length > 200) return [fact("There are more than 200 conversations; I cannot verify a complete unread count.", false)];
      if (!rows.length) return [fact("You have no active conversations in this home.", true, { unread: 0, conversations: 0 })];
      const threads = await supabaseAdmin.from("dm_threads").select("id,kind,user_a_id,user_b_id")
        .eq("estate_id", estate).eq("home_id", home).eq("is_archived", false).in("id", rows.map(row=>row.thread_id));
      if (threads.error) throw threads.error;
      const homeMembers=await supabaseAdmin.from("home_memberships").select("user_id").eq("home_id",home).eq("status","active");
      if(homeMembers.error)throw homeMembers.error;
      const homeIds=new Set((homeMembers.data||[]).map(row=>String(row.user_id)));
      const candidates=(threads.data||[]).filter(row=>row.kind==="direct"&&row.user_a_id!==row.user_b_id&&(row.user_a_id===actor.id||row.user_b_id===actor.id));
      const peerFor=(row:typeof candidates[number])=>String(row.user_a_id===actor.id?row.user_b_id:row.user_a_id);
      const facilityIds=await facilityContactIds(estate,Array.from(new Set(candidates.map(peerFor).filter(id=>!homeIds.has(id)))));
      const authorized=new Set<string>();
      for(const thread of candidates){
        const peer=peerFor(thread);
        if(!homeIds.has(peer)&&!facilityIds.has(peer))continue;
        const participants=await supabaseAdmin.from("dm_thread_members").select("user_id").eq("thread_id",thread.id).eq("estate_id",estate).eq("home_id",home).eq("is_active",true);
        if(participants.error)throw participants.error;
        const ids=new Set((participants.data||[]).map(row=>String(row.user_id)));
        if(ids.size===2&&ids.has(actor.id)&&ids.has(peer))authorized.add(thread.id);
      }
      // Group messages are not included until their participant policy is defined.
      const prompt = countsOnly ? "" : context.input.message || "";
      const namedPeer = namedConversationRead(prompt);
      const wantsSummary = /^(?:oyi[,:]?\s*)?(?:please\s+)?summari[sz]e\b/i.test(prompt.trim());
      if (namedPeer) {
        if (!authorized.size) return [fact("No active conversations were found in this home.", true)];
        const direct = await supabaseAdmin.from("dm_threads").select("id,user_a_id,user_b_id")
          .in("id",Array.from(authorized)).eq("estate_id",estate).eq("home_id",home).eq("kind","direct").eq("is_archived",false);
        if (direct.error) throw direct.error;
        const pairs = (direct.data || []).filter(row => row.user_a_id === actor.id || row.user_b_id === actor.id);
        const peerIds = Array.from(new Set(pairs.map(row => row.user_a_id === actor.id ? row.user_b_id : row.user_a_id))).filter(Boolean);
        if (!peerIds.length) return [fact("No matching direct conversation was found in this home.", true)];
        const peers = await supabaseAdmin.from("users").select("id,full_name,username").eq("estate_id",estate).in("id",peerIds);
        if (peers.error) throw peers.error;
        const matched = (peers.data || []).filter(row => [row.full_name,row.username].some(value => String(value || "").trim().toLowerCase() === namedPeer.toLowerCase()));
        if (matched.length !== 1) return [fact("I could not identify exactly one matching conversation. Use the exact resident name or select it in Messages.", true)];
        const peer = matched[0];
        const selected = pairs.filter(row => row.user_a_id === peer.id || row.user_b_id === peer.id);
        if (selected.length !== 1) return [fact("I could not identify exactly one active direct conversation.", true)];
        const history = await supabaseAdmin.from("dm_messages").select("id,body,sender_id,created_at")
          .eq("thread_id",selected[0].id).eq("estate_id",estate).eq("home_id",home).eq("is_hidden",false)
          .in("sender_id",[actor.id,peer.id]).order("created_at",{ascending:false}).order("id",{ascending:false}).limit(10);
        if (history.error) throw history.error;
        const label = String(peer.full_name || peer.username || "Resident").replace(/[\r\n]+/g," ").slice(0,120);
        const messages = history.data || [];
        if (!messages.length) return [fact("No visible messages were found in this conversation.",true)];
        const lines = messages.slice().reverse().map(row => {
          const body = String(row.body || "").replace(/[\r\n]+/g," ").trim();
          const preview = body ? body.slice(0,300) + (body.length > 300 ? "…" : "") : "[No text preview]";
          return (row.sender_id === actor.id ? "You" : label) + ": " + JSON.stringify(preview);
        });
        if(wantsSummary){
          const chronological=messages.slice().reverse();
          const incoming=messages.filter(row=>row.sender_id===peer.id).length;
          const requests=chronological.filter(row=>{
            const body=String(row.body||"").trim();
            return body.includes("?") || /^(?:please\b|could you\b|can you\b|would you\b|kindly\b)/i.test(body);
          });
          const excerpts=(items:typeof messages)=>items.map(row=>{
            const body=String(row.body||"").replace(/[\r\n]+/g," ").trim();
            return (row.sender_id===actor.id?"You":label)+": "+JSON.stringify(body?body.slice(0,300)+(body.length>300?"…":""):"[No text preview]");
          }).join("\n");
          const latest=chronological.slice(-3);
          return [fact("Conversation summary with "+label+" — based on the latest "+messages.length+" visible message(s), not the full history.\n"+
            incoming+" incoming, "+(messages.length-incoming)+" outgoing.\n"+
            "Recent discussion (direct excerpts):\n"+excerpts(latest)+"\n"+
            (requests.length?"Possible questions or requests (up to three; completion not inferred):\n"+excerpts(requests.slice(-3)):"No explicit question or request matched in this sample.")+
            "\nNothing was marked as read or sent.",true)];
        }
        return [fact("Recent conversation with " + label + " (up to ten messages, chronological excerpts; not a complete history):\n" + lines.join("\n") + "\nNothing was marked as read.",true)];
      }
      // Only explicit recent/latest inbox reads retrieve message content.
      // Keep the existing unread-count path unchanged.
      if (/\b(?:recent|latest) messages?\b/i.test(prompt) && !/\b(?:unread|new|how many)\b/i.test(prompt)) {
        if (!authorized.size) return [fact("You have no active conversations in this home.", true)];
        const recent = await supabaseAdmin.from("dm_messages").select("id,thread_id,body,sender_id,created_at")
          .in("thread_id", Array.from(authorized)).eq("estate_id", estate).eq("home_id", home)
          .eq("is_hidden", false).neq("sender_id", actor.id)
          .order("created_at", {ascending:false}).order("id", {ascending:false}).limit(5);
        if (recent.error) throw recent.error;
        const messages = recent.data || [];
        if (!messages.length) return [fact("No incoming messages were found in your active home conversations.", true)];
        const senderIds = Array.from(new Set(messages.map(row => row.sender_id)));
        const senders = await supabaseAdmin.from("users").select("id,full_name,username").eq("estate_id", estate).in("id", senderIds);
        if (senders.error) throw senders.error;
        const names = new Map((senders.data || []).map(row => [row.id, String(row.full_name || row.username || "Resident").replace(/[\r\n]+/g," ").slice(0,120)]));
        const lines = messages.map((row,i) => {
          const body = String(row.body || "").replace(/[\r\n]+/g," ").trim();
          const preview = body ? body.slice(0,300) + (body.length > 300 ? "…" : "") : "[No text preview; open Messages to view]";
          return (i+1) + ". " + (names.get(row.sender_id) || "Sender unavailable") + ": " + JSON.stringify(preview);
        });
        const summary=fact("Latest incoming messages (up to five, newest first):\n" + lines.join("\n") + "\nNothing was marked as read.", true);
        const refs=messages.map(row=>evidenceFromFact({
          ...factsFromEvidence([summary])[0],fact_id:"message-ref:"+row.id,
          object:{object_type:"direct_message",canonical_id:String(row.id),label:names.get(row.sender_id)||"Sender unavailable"},
          statement:"Incoming message reference",value:null,occurred_at:row.created_at
        }));
        return [summary,...refs];
      }
      let unread = 0, unreadThreads = 0;
      const scoped = rows.filter(row=>authorized.has(row.thread_id));
      for (let offset=0; offset<scoped.length; offset+=8) {
        const counts = await Promise.all(scoped.slice(offset,offset+8).map(async row=>{
          let q = supabaseAdmin.from("dm_messages").select("id",{count:"exact",head:true})
            .eq("thread_id",row.thread_id).eq("estate_id",estate).eq("home_id",home).eq("is_hidden",false).neq("sender_id",actor.id);
          if (row.last_read_at) q=q.gt("created_at",row.last_read_at);
          const result=await q;
          if(result.error || result.count === null) throw new Error("unread_count_unavailable");
          return result.count;
        }));
        unread += counts.reduce((sum,count)=>sum+count,0);
        unreadThreads += counts.filter(count=>count>0).length;
      }
      return [fact("You have " + unread + " unread message(s) across " + unreadThreads + " conversation(s) in this home. No messages were marked as read.",true,{unread,conversations:unreadThreads})];
    }
    // Keep literal projections separate for PostgREST's type parser and
    // ensure broad Home awareness never retrieves notification content.
    const isUnread = (row: { status: string | null }) =>
      row.status !== "read" && row.status !== "acknowledged" && row.status !== "resolved" && row.status !== "seen";
    if (countsOnly) {
      const result = await supabaseAdmin.from("notifications").select("status,attention_eligible,created_at")
        .eq("user_id",actor.id).eq("estate_id",estate).eq("home_id",home)
        .order("created_at",{ascending:false}).limit(101);
      if (result.error) throw result.error;
      const unread = (result.data || []).slice(0,100).filter(isUnread);
      const attention = unread.filter(row=>row.attention_eligible===true);
      return [fact("In the " + ((result.data||[]).length>100?"latest 100":"available") + " home notification records, " + attention.length + " unread item(s) are flagged for attention.",true,{unread:unread.length,attention:attention.length})];
    }
    const result = await supabaseAdmin.from("notifications").select("id,title,status,attention_eligible,created_at")
      .eq("user_id",actor.id).eq("estate_id",estate).eq("home_id",home)
      .order("created_at",{ascending:false}).limit(101);
    if(result.error) throw result.error;
    const rows=(result.data||[]).slice(0,100);
    const unread=rows.filter(isUnread);
    const attention=unread.filter(row=>row.attention_eligible===true);
    const selected=/\b(?:attention|important|priority)\b/i.test(context.input.message)?attention:/\b(?:unread|new)\b/i.test(context.input.message)?unread:rows;
    const details=selected.slice(0,5).map(row=>String(row.title||"Notification").replace(/[\r\n]+/g," ").slice(0,120)).join("; ");
    return [fact("In the " + ((result.data||[]).length>100?"latest 100":"available") + " home notification records, " + unread.length + " are unread and " + attention.length + " unread items are flagged for attention." + (details?" Recent matching titles: "+details+".":"") + " Account-wide notifications are not included. Nothing was marked as read.",true)];
  } catch {
    return [fact(domain === "messages" ? "Messages are temporarily unavailable; I cannot verify your inbox." : "Notifications are temporarily unavailable; I cannot verify your unread items.",false)];
  }
}

function communicationReadModule(domain: "messages" | "notifications") {
  return readModule({
    key: domain === "messages" ? "messages.unread.read" : "notifications.inbox.read",
    domain, operations: ["list","inspect","inform","summarize"], supportedSurfaces:["consumer"],
    permissions:[domain+".read"], scopeRequirements:[...homeScope,...estateScope],
    evidenceRequirements:[readRequirement(domain,domain==="messages"?"relationship_context":"notification_inbox")],
    supports: frame=>frame.domain===domain && !frame.mutationIntent && ["list","inspect","inform","summarize"].includes(frame.operation)
      && !/\b(?:delete|remove|clear|dismiss|acknowledge|mark|send|reply|archive|mute|unsubscribe)\b/i.test(frame.normalizedText)
      && (domain==="notifications" || Boolean(namedConversationRead(frame.rawText)) || /\b(?:unread|new|recent|latest)\b|\bhow many\b/i.test(frame.normalizedText)),
    collect: context=>communicationEvidence(context,domain),
    answer: (context,evidence)=>{
      const facts=factsFromEvidence(evidence);
      const fact=facts[0];
      const resultSet=domain==="messages"?buildResultSetContext({domain,capabilityKey:"messages.unread.read",operation:"list",facts:facts.filter(f=>f.object?.object_type==="direct_message"),contract:{conversation_request_id:context.resolvedTurn.request_id,thread_id:context.input.thread_id||null,temporal_scope:requestContract(context).temporal_scope},message:context.input.message||""}):null;
      return {status:!fact?"permission_restricted":fact.truth_state==="unavailable"?"unavailable":"answered",answer:fact?.statement||"Select an authorized home to review this information.",presentation_policy:resultPresentation("text"),...(resultSet?{metadata:{result_set:resultSet}}:{})};
    },
    primary:"text",
  });
}

export function buildPhaseBReadCapabilities(): CapabilityModule[] {
  const deviceEvidence = [readRequirement("devices", "device_availability")];
  const activityEvidence = [readRequirement("devices", "execution_history")];
  const walletEvidence = [readRequirement("wallet", "wallet_transaction")];
  return [
    readModule({
      key: "devices.integrations.read",
      domain: "devices",
      operations: ["integrations.status"],
      supportedSurfaces: ["consumer"],
      permissions: ["devices.read"],
      scopeRequirements: [...homeScope, ...estateScope],
      evidenceRequirements: [readRequirement("devices", "integration_status")],
      supports: (frame) => String(frame.operation) === "integrations.status" && !frame.mutationIntent,
      collect: async (context) => {
        const actor = context.actor;
        const home = context.oisContext?.home_id;
        const estate = context.oisContext?.estate_id;
        if (!actor?.id || context.oisContext?.actor_id !== actor.id || !home || !estate ||
            context.resolvedTurn.scope.home_id !== home || context.resolvedTurn.scope.estate_id !== estate) return [];
        const fact = (statement: string, available: boolean, value: unknown) => evidenceFromFact({
          fact_id: "integration-status:" + context.resolvedTurn.request_id,
          domain: "devices", fact_type: "integration_status",
          scope: { estate_id: estate, home_id: home, room_id: null },
          object: null, statement, value, previous_value: null, occurred_at: null,
          observed_at: new Date().toISOString(), source_type: "database",
          source_id: null, truth_state: available ? "confirmed" : "unavailable",
          confidence: available ? 0.9 : 0, freshness: available ? "fresh" : "unavailable",
          permissions: ["devices.read"], privacy_class: "household_private", evidence: [],
        } as IntelligenceFact);
        try {
          const membership = await supabaseAdmin.from("home_memberships").select("id,homes(estate_id)")
            .eq("user_id", actor.id).eq("home_id", home).eq("status", "active").maybeSingle();
          if (membership.error) throw membership.error;
          const joined = (membership.data as any)?.homes;
          if (!membership.data?.id || (Array.isArray(joined) ? joined[0]?.estate_id : joined?.estate_id) !== estate) return [];
          // Do not use the legacy lazy-hydration helper here: a conversational read must not write or infer a household link from an account-wide record.
          const rows = await supabaseAdmin.from("provider_connections")
            .select("provider,status,last_successful_sync_at")
            .eq("owner_user_id", actor.id).eq("home_id", home).eq("estate_id", estate)
            .eq("home_membership_id", membership.data.id).is("disconnected_at", null).limit(100);
          if (rows.error) throw rows.error;
          const labels: Record<string,string> = {tuya:"Tuya / Smart Life",alexa:"Alexa",google_assistant:"Google Assistant",apple_home:"Apple Home",oyi_edge:"Oyi Edge"};
          const details = Object.entries(labels).map(([provider,label]) => {
            const matches = (rows.data || []).filter(row => row.provider === provider);
            if (!matches.length) return label + ": no active home-scoped link verified";
            if (matches.length > 1) return label + ": multiple link records; health unverified";
            const row = matches[0];
            const missing = provider === "tuya" && !(process.env.TUYA_ACCESS_ID && process.env.TUYA_ACCESS_SECRET);
            const sync = row.last_successful_sync_at && Number.isFinite(Date.parse(row.last_successful_sync_at)) ? "; last successful sync " + new Date(row.last_successful_sync_at).toISOString() : "";
            return label + ": " + (missing ? "link recorded; backend credentials missing" : row.status === "degraded" ? "link recorded; degraded" : row.status === "active" ? "link recorded; live reachability unverified" : "link recorded; status unverified") + sync;
          });
          return [fact(details.join(". ") + ". Watch connection requires client-side verification. Provider links do not prove devices are online.", true, null)];
        } catch {
          return [fact("Integration records are temporarily unavailable. I cannot verify which systems are connected.", false, null)];
        }
      },
      answer: (_context, evidence) => {
        const facts = factsFromEvidence(evidence);
        const fact = facts[0];
        return { status: !fact ? "permission_restricted" : fact.truth_state === "unavailable" ? "unavailable" : "answered",
          answer: fact?.statement || "Select an authorized home to review connected systems.",
          presentation_policy: resultPresentation("text") };
      },
      primary: "text",
    }),
    readModule({
      key: "global.capabilities.read",
      domain: "global",
      operations: ["inform", "list"],
      supportedSurfaces: ["consumer", "facility", "office_internal", "public_corporate"],
      permissions: [],
      evidenceRequirements: [],
      supports: (frame) => frame.domain === "global" && /\bwhat can you do|help|capabilit/i.test(frame.normalizedText),
      collect: async () => [],
      answer: () => ({ status: "answered", answer: "Capability listing is generated from the registry.", presentation_policy: resultPresentation("list") }),
      primary: "list",
    }),
    readModule({
      // Estate-level status is not a Consumer Home summary. Reuse the
      // already-governed Facility maintenance and incident evidence loaders;
      // report their bounded coverage instead of claiming all systems healthy.
      key: "facility.overview.read",
      domain: "global",
      operations: ["summarize", "inform", "inspect"],
      supportedSurfaces: ["facility"],
      permissions: ["maintenance.read", "security.read"],
      scopeRequirements: estateScope,
      evidenceRequirements: [readRequirement("maintenance", "maintenance_request"), readRequirement("security", "security_incident")],
      supports: (frame) => !frame.mutationIntent && (
        (/\b(?:estate|building|what needs attention|anything wrong|(?:i should|should i) deal with|what needs my attention)\b/i.test(frame.normalizedText)
          && /\b(?:happening|overview|status|wrong|attention|issues?|deal with)\b/i.test(frame.normalizedText))
        || /^(?:oyi[,:]?\s+)?(?:please\s+)?what (?:operational information can you verify|can you verify) about (?:this|the|my|our) (?:facility|estate)(?: right now)?[?.!]*$/i.test(frame.normalizedText)
      ),
      collect: async (context) => {
        const contract = requestContract(context);
        const [maintenance, incidents] = await Promise.all([
          loadMaintenanceRequestFacts(context.input, context.oisContext, contract),
          loadSecurityIncidentFacts(context.input, context.oisContext, contract),
        ]);
        return [...maintenance, ...incidents].map(evidenceFromFact);
      },
      answer: (_context, evidence) => {
        const facts = factsFromEvidence(evidence);
        const unresolved: IntelligenceFact[] = [];
        const unavailable: string[] = [];
        const sourceReadouts = (["maintenance", "security"] as const).map((domain) => {
          const source = facts.filter((fact) => fact.domain === domain);
          if (source.some((fact) => fact.truth_state === "unavailable")) {
            unavailable.push(domain);
            return `${domain === "maintenance" ? "Maintenance requests" : "Security incidents"}: evidence unavailable.`;
          }
          const confirmed = source.filter((fact) => fact.truth_state === "confirmed");
          const actionable = confirmed.filter((fact) => {
            const status = recordOf(fact.value).status;
            return domain === "maintenance" ? isUnresolvedMaintenanceStatus(status) : /^(?:open|acknowledged|assigned|investigating)$/i.test(text(status));
          });
          unresolved.push(...actionable);
          const label = domain === "maintenance" ? "maintenance request" : "security incident";
          const bound = confirmed.length >= 50 ? " among the latest 50 records reviewed" : "";
          return `${actionable.length} unresolved ${label}${actionable.length === 1 ? "" : "s"}${bound}.`;
        });
        const detail = unresolved.slice(0, 3).map((fact) => fact.statement).join(" ");
        const answer = `${sourceReadouts.join(" ")}${detail ? ` Items to review: ${detail}` : ""} This covers maintenance and security records only, not every estate system.`;
        return { status: unavailable.length ? "unavailable" : unresolved.length ? "answered" : "empty", answer, presentation_policy: resultPresentation("list") };
      },
      primary: "list",
    }),
    readModule({
      key: "facility.cameras.read",
      domain: "cameras",
      operations: ["list", "inspect", "summarize"],
      supportedSurfaces: ["facility"],
      permissions: ["cameras.view"],
      scopeRequirements: estateScope,
      evidenceRequirements: [readRequirement("cameras", "camera_current_state")],
      supports: (frame) => frame.domain === "cameras" || /\bcameras?\b/i.test(frame.normalizedText),
      collect: facilityCameraEvidence,
      answer: (_context, evidence) => {
        const facts = factsFromEvidence(evidence);
        if (facts.some((fact) => fact.truth_state === "unavailable")) return { status: "unavailable", answer: "Camera current-state evidence could not be loaded; I cannot call any camera offline.", presentation_policy: resultPresentation("list") };
        const unavailable = facts.filter((fact) => text(recordOf(fact.value).overall) === "unavailable");
        const unknown = facts.filter((fact) => text(recordOf(fact.value).overall) === "unknown");
        const detail = facts.map((fact) => fact.statement.trim()).join(" ");
        return { status: facts.length ? "answered" : "empty", answer: `${facts.length} accessible camera${facts.length === 1 ? " is" : "s are"} registered. ${unavailable.length} have a recent failed acquisition; ${unknown.length} have unknown current video state. Neither status proves physical disconnection.${detail ? ` ${detail}` : ""}`, presentation_policy: resultPresentation("list") };
      },
      primary: "list",
    }),
    readModule({
      key: "devices.status.read",
      domain: "devices",
      operations: ["inform", "inspect", "list", "device.status"],
      supportedSurfaces: ["consumer", "facility"],
      permissions: ["devices.read"],
      scopeRequirements: homeScope,
      evidenceRequirements: deviceEvidence,
      supports: deviceStatusSupports,
      collect: deviceInventoryEvidence,
      answer: (context, evidence) => {
        const facts = factsFromEvidence(evidence);
        const contract = requestContract(context);
        const answer = buildDeviceAvailabilityInventoryAnswer(facts, contract, context.input.message);
        if (facts.some(fact => fact.fact_type === "device_inventory_unavailable")) return { status: "unavailable", answer, presentation_policy: resultPresentation("text") };
        const block = tableBlockForContract(contract, facts, presentationFactPredicates, context.input.message);
        return { status: facts.length ? "answered" : "empty", answer, blocks: block ? [block as any] : [], presentation_policy: resultPresentation("table") };
      },
      primary: "table",
    }),
    readModule({
      key: "devices.availability.read",
      domain: "devices",
      operations: ["list", "summarize", "device.availability"],
      supportedSurfaces: ["consumer", "facility"],
      permissions: ["devices.read"],
      scopeRequirements: homeScope,
      evidenceRequirements: deviceEvidence,
      supports: (frame) => frame.domain === "devices" && (frame.operation === "device.availability" || /\boffline|online|available|availability|devices?\b/i.test(frame.normalizedText)),
      collect: deviceInventoryEvidence,
      answer: (context, evidence) => {
        const facts = factsFromEvidence(evidence);
        const contract = requestContract(context);
        const answer = buildDeviceAvailabilityInventoryAnswer(facts, contract, context.input.message);
        if (facts.some(fact => fact.fact_type === "device_inventory_unavailable")) return { status: "unavailable", answer, presentation_policy: resultPresentation("text") };
        const block = tableBlockForContract(contract, facts, presentationFactPredicates, context.input.message);
        return { status: facts.length ? "answered" : "empty", answer, blocks: block ? [block as any] : [], presentation_policy: resultPresentation("table") };
      },
      primary: "table",
    }),
    readModule({
      key: "devices.activity.read",
      domain: "devices",
      operations: ["device.activity", "list"],
      supportedSurfaces: ["consumer", "facility"],
      permissions: ["devices.read"],
      scopeRequirements: homeScope,
      evidenceRequirements: activityEvidence,
      supports: (frame) => frame.domain === "devices" && (frame.operation === "device.activity" || /\bactivity|history|what happened|changed|changes\b/i.test(frame.normalizedText)),
      collect: recentDeviceEvidence,
      answer: (context, evidence) => {
        const facts = factsFromEvidence(evidence);
        const contract = requestContract(context);
        const answer = buildRecentChangesAnswer(facts, contract, presentationFactPredicates);
        const block = tableBlockForContract(contract, facts, presentationFactPredicates);
        return { status: facts.length ? "answered" : "empty", answer, blocks: block ? [block as any] : [], presentation_policy: resultPresentation("table") };
      },
      primary: "table",
    }),
    readModule({
      key: "devices.failures.read",
      domain: "devices",
      operations: ["device.failures", "list"],
      supportedSurfaces: ["consumer", "facility"],
      permissions: ["devices.read"],
      scopeRequirements: homeScope,
      evidenceRequirements: activityEvidence,
      supports: (frame) => frame.domain === "devices" && (frame.operation === "device.failures" || /\bfailures?|failed|faults?|offline\b/i.test(frame.normalizedText)),
      collect: async (context) => {
        const evidence = await recentDeviceEvidence(context);
        return evidence.filter((item) => isFailureFact(recordOf(item.payload).fact as IntelligenceFact));
      },
      answer: (context, evidence) => {
        const facts = factsFromEvidence(evidence);
        const contract = requestContract(context);
        return { status: facts.length ? "answered" : "empty", answer: buildDeviceFailureHistoryAnswer(facts, contract, { factAppliesToContract, isFailureFact }), presentation_policy: resultPresentation("list") };
      },
      primary: "list",
    }),
    readModule({
      key: "devices.diagnosis.read",
      domain: "devices",
      operations: ["device.diagnosis", "inspect"],
      supportedSurfaces: ["consumer", "facility"],
      permissions: ["devices.read"],
      scopeRequirements: homeScope,
      evidenceRequirements: activityEvidence,
      supports: (frame) => frame.domain === "devices" && (frame.operation === "device.diagnosis" || /\bdiagnose|why|investigate\b/i.test(frame.normalizedText)),
      collect: recentDeviceEvidence,
      answer: (context, evidence) => {
        const facts = factsFromEvidence(evidence);
        const answer = facts.length
          ? buildRecentChangesAnswer(facts, requestContract(context), presentationFactPredicates)
          : "I do not see enough confirmed device evidence to diagnose this from the authorised scope.";
        return { status: facts.length ? "answered" : "empty", answer, presentation_policy: resultPresentation("text") };
      },
    }),
    readModule({
      key: "devices.relationships.read",
      domain: "devices",
      operations: ["device.relationships", "inspect"],
      supportedSurfaces: ["consumer", "facility"],
      permissions: ["devices.read"],
      scopeRequirements: homeScope,
      evidenceRequirements: deviceEvidence,
      supports: (frame) => frame.domain === "devices" && (frame.operation === "device.relationships" || /\brelationships?|what controls|scenes?|automations?\b/i.test(frame.normalizedText)),
      collect: deviceInventoryEvidence,
      answer: (context, evidence) => {
        const facts = factsFromEvidence(evidence);
        if (!facts.length) return { status: "empty", answer: "I could not load authorised device relationship evidence for this home.", presentation_policy: resultPresentation("text") };
        const rooms = Array.from(new Set(facts.map((fact) => text(recordOf(fact.value).room_name)).filter(Boolean)));
        return {
          status: "answered",
          answer: `${facts.length} authorised device${facts.length === 1 ? "" : "s"} are visible in this home${rooms.length ? ` across ${rooms.slice(0, 5).join(", ")}` : ""}. Scene and automation links remain read-only in this capability.`,
          presentation_policy: resultPresentation("text"),
        };
      },
    }),
    readModule({
      key: "devices.capabilities.read",
      domain: "devices",
      operations: ["inspect", "inform"],
      supportedSurfaces: ["consumer", "facility"],
      permissions: ["devices.read"],
      scopeRequirements: homeScope,
      evidenceRequirements: deviceEvidence,
      supports: (frame) => frame.domain === "devices" && /\bcapabilit|what can|controls?|supports?\b/i.test(frame.normalizedText),
      collect: deviceInventoryEvidence,
      answer: (_context, evidence) => {
        const facts = factsFromEvidence(evidence);
        const families = Array.from(new Set(facts.map((fact) => text(recordOf(fact.value).device_family)).filter(Boolean)));
        return {
          status: facts.length ? "answered" : "empty",
          answer: facts.length
            ? `Oyi can read status, availability, recent activity, failure evidence, and safe relationship metadata for ${facts.length} authorised device${facts.length === 1 ? "" : "s"}${families.length ? ` (${families.slice(0, 6).join(", ")})` : ""}. No device command was sent.`
            : "I could not load authorised device capability evidence for this home.",
          presentation_policy: resultPresentation("text"),
        };
      },
    }),
    readModule({
      key: "wallet.transactions.read",
      domain: "wallet",
      operations: ["wallet.history", "list"],
      supportedSurfaces: ["consumer"],
      permissions: ["wallet.read"],
      scopeRequirements: homeScope,
      evidenceRequirements: walletEvidence,
      supports: (frame) => frame.domain === "wallet" && !frame.mutationIntent && (frame.operation === "wallet.history" || (frame.operation === "list" && !/\b(?:balance|how much (?:do i have|is in|left))\b/i.test(frame.normalizedText) && /\b(?:transactions?|history|wallet)\b/i.test(frame.normalizedText)) || (!/\b(?:balance|how much (?:do i have|is in|left))\b/i.test(frame.normalizedText) && /\b(?:transactions?|history)\b/i.test(frame.normalizedText))),
      collect: async (context) => {
        const facts = await loadWalletTransactionFacts(context.input, context.oisContext, requestContract(context));
        // A utility purchase remains a wallet transaction when presented through wallet history.
        // Keep the result set in the requested domain for ordinal and detail follow-ups.
        return facts.map(fact => evidenceFromFact({ ...fact, domain: "wallet" }));
      },
      answer: (context, evidence) => {
        const facts = factsFromEvidence(evidence);
        if (facts.some((fact) => fact.truth_state === "unavailable")) {
          return {
            status: "unavailable",
            answer: "Wallet transaction evidence is unavailable right now. I did not treat that as an empty wallet history.",
            presentation_policy: resultPresentation("text"),
          };
        }
        const contract = requestContract(context);
        const block = tableBlockForContract(contract, facts, presentationFactPredicates);
        return { status: facts.length ? "answered" : "empty", answer: buildWalletHistoryAnswer(facts), blocks: block ? [block as any] : [], presentation_policy: resultPresentation("table") };
      },
      primary: "table",
    }),
    readModule({
      key: "wallet.balance.read",
      domain: "wallet",
      operations: ["inspect", "inform"],
      supportedSurfaces: ["consumer"],
      permissions: ["wallet.read"],
      scopeRequirements: homeScope,
      evidenceRequirements: [readRequirement("wallet", "wallet_balance")],
      supports: (frame) => frame.domain === "wallet" && !frame.mutationIntent && frame.operation !== "wallet.history" && /\b(?:balance|how much (?:do i have|is in|left))\b/i.test(frame.normalizedText),
      collect: async (context) => {
        const facts = await loadWalletBalanceFacts(context.input, context.oisContext, requestContract(context));
        return facts.map(evidenceFromFact);
      },
      answer: (context, evidence) => {
        const facts = factsFromEvidence(evidence);
        if (facts.some((fact) => fact.truth_state === "unavailable")) {
          return { status: "unavailable", answer: "Wallet balance evidence is unavailable right now. I did not treat that as a zero balance.", presentation_policy: resultPresentation("text") };
        }
        return { status: facts.length ? "answered" : "empty", answer: buildWalletBalanceAnswer(facts), presentation_policy: resultPresentation("text") };
      },
    }),
    readModule({
      key: "utilities.spending.read",
      domain: "utilities",
      operations: ["utilities.spending", "summarize"],
      supportedSurfaces: ["consumer"],
      permissions: ["wallet.read", "services.read"],
      scopeRequirements: homeScope,
      evidenceRequirements: [readRequirement("utilities", "utility_spending")],
      // Excludes explicit "forecast" wording — "forecast my electricity
      // spending" is forward-looking (Programme 3's forecasts.read), not a
      // historical-spend read, even though it shares "spending" vocabulary.
      supports: (frame) => frame.domain === "utilities" && !/\bforecast\b/i.test(frame.normalizedText) && (frame.operation === "utilities.spending" || /\bspent|spending|how much|costs?|paid|payment\b/i.test(frame.normalizedText)),
      collect: async (context) => {
        const facts = await loadUtilitySpendingFacts(context.input, context.oisContext, requestContract(context));
        return facts.map(evidenceFromFact);
      },
      answer: (context, evidence) => {
        const facts = factsFromEvidence(evidence);
        if (facts.some((fact) => fact.truth_state === "unavailable")) {
          return {
            status: "unavailable",
            answer: "Utility spending evidence is unavailable right now. I did not treat that as no spending.",
            presentation_policy: resultPresentation("text"),
          };
        }
        const contract = requestContract(context);
        const block = tableBlockForContract({ ...contract, intent: "wallet_operation", answer_builder: "utility_spending" }, facts, presentationFactPredicates);
        return { status: facts.length ? "answered" : "empty", answer: buildUtilitySpendingAnswer(facts), blocks: block ? [block as any] : [], presentation_policy: resultPresentation("table") };
      },
      primary: "table",
    }),
    readModule({
      key: "utilities.active.read",
      domain: "utilities",
      operations: ["utilities.active", "list", "inspect"],
      supportedSurfaces: ["consumer", "facility"],
      permissions: ["utilities.read"],
      scopeRequirements: estateScope,
      evidenceRequirements: [readRequirement("utilities", "service_account")],
      supports: (frame) => frame.domain === "utilities" && (frame.operation === "utilities.active" || /\bwhich utilit(?:y|ies)|utilit(?:y|ies)\b.*\bactive|enabled|connected\b/i.test(frame.normalizedText)),
      collect: async (context) => {
        const specific = context.input.surface === "consumer" ? consumerElectricityRead(context.input.message || "") : null;
        const facts = await loadServiceAccountFacts(context.input, context.oisContext, requestContract(context), { onlyServiceKeys: specific ? ["utility_token"] : UTILITY_SERVICE_KEYS, domain: "utilities" });
        return facts.map(evidenceFromFact);
      },
      answer: (context, evidence) => {
        const facts = factsFromEvidence(evidence);
        if (facts.some((fact) => fact.truth_state === "unavailable")) {
          return { status: "unavailable", answer: "Utility account evidence is unavailable right now.", presentation_policy: resultPresentation("text") };
        }
        return { status: facts.length ? "answered" : "empty", answer: context.input.surface === "consumer" && consumerElectricityRead(context.input.message || "") ? buildElectricityAccountAnswer(facts, consumerElectricityRead(context.input.message || "") === "bills") : buildUtilityActiveAnswer(facts), presentation_policy: resultPresentation("list") };
      },
      primary: "list",
    }),
    // usage/balance/meter-reading stay disabled: no consumption table is
    // ever queried in this codebase (utility_events has zero call sites),
    // home_service_accounts.balance/outstanding are declared columns that
    // are never written by any code path, and no per-meter reading series
    // exists anywhere. Enabling these would mean answering with data that
    // does not exist. See docs/architecture/OYI_DOMAIN_MATURITY_MATRIX.md.
    declaredModule({ key: "utilities.usage.read", domain: "utilities", operations: ["utilities.usage", "inspect"], supportedSurfaces: ["consumer", "facility"], status: "declared", permissions: ["utilities.read"], evidence: [readRequirement("utilities", "utility_usage")], supports: (frame) => frame.domain === "utilities" && frame.operation === "utilities.usage" }),
    declaredModule({ key: "utilities.balance.read", domain: "utilities", operations: ["utilities.balance", "inspect"], supportedSurfaces: ["consumer"], status: "declared", permissions: ["utilities.read"], evidence: [readRequirement("utilities", "utility_balance")], supports: (frame) => frame.domain === "utilities" && frame.operation === "utilities.balance" }),
    declaredModule({ key: "utilities.meter.read", domain: "utilities", operations: ["utilities.meter", "inspect"], supportedSurfaces: ["consumer", "facility"], status: "declared", permissions: ["utilities.read"], evidence: [readRequirement("utilities", "meter_status")], supports: (frame) => frame.domain === "utilities" && frame.operation === "utilities.meter" }),
    readModule({
      key: "utilities.tariff.read",
      domain: "utilities",
      operations: ["inspect", "inform"],
      supportedSurfaces: ["consumer", "facility"],
      permissions: ["utilities.read"],
      scopeRequirements: estateScope,
      evidenceRequirements: [readRequirement("utilities", "utility_tariff")],
      supports: (frame) => frame.domain === "utilities" && /\btariff|rate|unit cost|per kwh|price per\b/i.test(frame.normalizedText),
      collect: async (context) => {
        const facts = await loadUtilityTariffFacts(context.input, context.oisContext, requestContract(context));
        return facts.map(evidenceFromFact);
      },
      answer: (context, evidence) => {
        const facts = factsFromEvidence(evidence);
        if (facts.some((fact) => fact.truth_state === "unavailable")) {
          return { status: "unavailable", answer: "Tariff evidence is unavailable right now.", presentation_policy: resultPresentation("text") };
        }
        return { status: facts.length ? "answered" : "empty", answer: buildUtilityTariffAnswer(facts), presentation_policy: resultPresentation("text") };
      },
    }),
    readModule({
      // consumer-only: loadUtilityPurchaseFacts returns row-level,
      // home_id-tagged purchase records (with token_reference etc.), which
      // must never flow to a non-owner surface even estate-scoped. Facility
      // gets utility revenue as an estate aggregate through a dedicated
      // financial capability instead, never through this row-level module.
      key: "utilities.purchases.read",
      domain: "utilities",
      operations: ["list", "utilities.history"],
      supportedSurfaces: ["consumer"],
      permissions: ["utilities.read", "wallet.read"],
      scopeRequirements: estateScope,
      evidenceRequirements: [readRequirement("utilities", "utility_purchase")],
      supports: (frame) => frame.domain === "utilities" && /\bbuy|bought|purchase|purchased|vend|vending|token|last (bought|purchase)\b/i.test(frame.normalizedText),
      collect: async (context) => {
        const facts = await loadUtilityPurchaseFacts(context.input, context.oisContext, requestContract(context));
        return facts.map(evidenceFromFact);
      },
      answer: (context, evidence) => {
        const facts = factsFromEvidence(evidence);
        if (facts.some((fact) => fact.truth_state === "unavailable")) {
          return { status: "unavailable", answer: "Utility purchase history is unavailable right now.", presentation_policy: resultPresentation("text") };
        }
        const contract = requestContract(context);
        const block = tableBlockForContract({ ...contract, intent: "wallet_operation", answer_builder: "utility_purchase" }, facts, presentationFactPredicates);
        return { status: facts.length ? "answered" : "empty", answer: buildUtilityPurchasesAnswer(facts), blocks: block ? [block as any] : [], presentation_policy: resultPresentation("table") };
      },
      primary: "table",
    }),
    readModule({
      key: "maintenance.requests.read",
      domain: "maintenance",
      operations: ["list", "inspect", "inform"],
      supportedSurfaces: ["consumer", "facility"],
      permissions: ["maintenance.read"],
      scopeRequirements: estateScope,
      evidenceRequirements: [readRequirement("maintenance", "maintenance_request")],
      supports: (frame) => frame.domain === "maintenance" && !frame.operation.startsWith("maintenance.appointment.") && (frame.operation === "list" || frame.operation === "inspect" || frame.operation === "inform" || /\bmaintenance|repair|fix|broken\b/i.test(frame.normalizedText)),
      collect: async (context) => {
        const facts = await loadMaintenanceRequestFacts(context.input, context.oisContext, requestContract(context));
        return facts.map(evidenceFromFact);
      },
      answer: (context, evidence) => {
        const facts = factsFromEvidence(evidence);
        if (facts.some((fact) => fact.truth_state === "unavailable")) {
          return {
            status: "unavailable",
            answer: "Maintenance request evidence is unavailable right now. I did not treat that as no open requests.",
            presentation_policy: resultPresentation("text"),
          };
        }
        if (context.input.surface === "consumer" && isMaintenanceOpenSelectionQuestion(context.input.message || "")) {
          const open = buildOpenMaintenanceRequestsAnswer(facts);
          const resultSet = open.facts.length ? buildResultSetContext({domain:"maintenance",capabilityKey:"maintenance.requests.read",operation:"inspect",facts:open.facts,contract:{conversation_request_id:context.resolvedTurn.request_id,thread_id:context.input.thread_id || null,temporal_scope:requestContract(context).temporal_scope},message:context.input.message || ""}) : null;
          return { status: open.facts.length ? "answered" : "empty", answer: open.answer, actions:[{action_type:"navigation",label:"View maintenance",route:"/maintenance"}],presentation_policy: {...resultPresentation("text"),allowed_action_types:["navigation"]}, ...(resultSet ? {metadata:{result_set:resultSet}} : {}) };
        }
        const target = targetRecord(context);
        const detail = target.objectType === "maintenance_request" || isMaintenanceLifecycleFollowUp(context.input.message || "") || /\b(technician|electrician|plumber|appointment|visit|assigned|assignee|when|who|status of|reschedul\w*)\b/i.test(context.input.message || "");
        const selected = detail ? selectMaintenanceDetailFact(facts, context.input.message || "", target.objectType === "maintenance_request" ? target.objectId : null) : null;
        const resultSet = selected ? buildResultSetContext({domain:"maintenance",capabilityKey:"maintenance.requests.read",operation:"inspect",facts:[selected],contract:{conversation_request_id:context.resolvedTurn.request_id,thread_id:context.input.thread_id || null,temporal_scope:requestContract(context).temporal_scope},message:context.input.message || ""}) : null;
        const card = buildMaintenanceResponseCard(selected);
        return { status: facts.length ? "answered" : "empty", answer: detail ? buildMaintenanceDetailAnswer(facts, context.input.message || "", target.objectType === "maintenance_request" ? target.objectId : null) : buildMaintenanceRequestsAnswer(facts), ...(card ? {blocks:[card]} : !detail ? {actions:[{action_type:"navigation",label:"View maintenance",route:"/maintenance"}]} : {}), presentation_policy: card ? {...resultPresentation("detail"),allowed_supporting_blocks:["text","maintenance_request"],snapshot_mode:"current_state_snapshot"} : {...resultPresentation(detail ? "text" : "list"),allowed_action_types:detail?[]:["navigation"]}, ...(resultSet ? {metadata:{result_set:resultSet}} : {}) };
      },
      primary: "list",
    }),
    readModule({
      key: "visitors.pending.read",
      domain: "visitors",
      operations: ["list", "inspect"],
      supportedSurfaces: ["consumer", "facility"],
      permissions: ["visitors.read"],
      scopeRequirements: estateScope,
      evidenceRequirements: [readRequirement("visitors", "visitor_access")],
      supports: (frame) => frame.domain === "visitors" && (frame.operation === "list" || frame.operation === "inspect" || /\bvisitors?|visited|visiting|guest|access code|pending arrival\b/i.test(frame.normalizedText)),
      collect: async (context) => {
        const target=targetRecord(context);
        const ordinal=parseVisitorReadTarget(context.input.message)?.kind==="ordinal";
        const validOrdinal=!ordinal||context.verifiedVisitorReferenceId===target.objectId;
        const facts = await loadVisitorAccessFacts(context.input, context.oisContext, requestContract(context), { pendingConsumerOnly: requestsPendingVisitorAccess(context.input.message),targetType: validOrdinal?target.objectType:null,targetId:validOrdinal?target.objectId:null });
        return facts.map(evidenceFromFact);
      },
      answer: (context, evidence) => {
        const facts = factsFromEvidence(evidence);
        if (facts.some((fact) => fact.truth_state === "unavailable")) {
          return {
            status: "unavailable",
            answer: "Visitor access evidence is unavailable right now. I did not treat that as no visitors on file.",
            presentation_policy: resultPresentation("text"),
          };
        }
        if (context.input.surface === "consumer" && requestsPendingVisitorAccess(context.input.message)) {
          const count = facts.length;
          const answer = count === 0 ? "You have no pending visitor requests for this home." : count === 1
            ? "You have 1 pending visitor request for this home."
            : `You have ${count === 50 ? "at least " : ""}${count} pending visitor requests for this home.`;
          return { status: count ? "answered" : "empty", answer, presentation_policy: resultPresentation("list") };
        }
        const request=parseVisitorReadTarget(context.input.message);
        const target=context.resolvedTurn.target;
        const exactTarget=!isExplicitVisitorList(context.input.message)&&!!target&&isVisitorObjectType(target.object_type)&&request?.kind!=="named"&&request?.kind!=="latest"&&(request?.kind!=="ordinal"||context.verifiedVisitorReferenceId===target.canonical_id);
        const available=facts.filter(fact=>fact.truth_state==="confirmed"&&fact.fact_type==="visitor_access");
        const explicitDetail=Boolean(request)||exactTarget;
        function setFor(selected:IntelligenceFact[],operation:string){
          return buildResultSetContext({domain:"visitors",capabilityKey:"visitors.pending.read",operation,facts:selected,contract:{conversation_request_id:context.resolvedTurn.request_id,thread_id:context.input.thread_id||null,temporal_scope:requestContract(context).temporal_scope},message:context.input.message||""});
        }
        if(explicitDetail){
          let matches:IntelligenceFact[]=[];
          if(request?.kind==="named")matches=available.filter(f=>String(f.object?.label||"").trim().toLocaleLowerCase()===request.name.toLocaleLowerCase());
          else if(request?.kind==="latest"){
            const first=available[0];
            matches=first?available.filter(f=>f.occurred_at===first.occurred_at):[];
            if(!first?.occurred_at)matches=[];
          } else if(exactTarget)matches=available.filter(f=>f.object?.canonical_id===target!.canonical_id);
          // Ordinals require a checked stored result-set reference from the
          // orchestrator. Never select an unseen fresh list by position.
          // Selected/detail prompts without an exact reference or name never
          // pick an arbitrary pass, even when the list has only one item.
          if(matches.length!==1)return {status:"answered",answer:matches.length>1?"More than one visitor pass matches. Please select the exact pass in Visitors.": "I could not confirm the specific visitor pass in your active scope. Select it in Visitors or provide its full name.",presentation_policy:resultPresentation("text")};
          const fact=matches[0],value=fact.value as Record<string,unknown>;
          const card=visitorCard({id:fact.object?.canonical_id,estate_id:fact.scope.estate_id,home_id:fact.scope.home_id,visitor_name:value.visitor_name,status:value.recorded_status,expires_at:value.expires_at});
          const resultSet=setFor([fact],"inspect");
          if(card){
            // A direct question about arrival, departure or status deserves a
            // spoken/text answer too. General details use the live card.
            const prompt=String(context.input.message||"");
            const asksStatus=/\b(arriv\w*|enter\w*|leave|left|depart\w*|check(?:ed)? (?:in|out)|approved|denied|expired)\b/i.test(prompt)||/^(?:what|is|has|did|was)\b.*\bstatus\b/i.test(prompt);
            const state=String(value.status||"unknown");
            const statusLabel=({"active":"awaiting approval","pending":"awaiting approval","approved":"approved","entered":"checked in","exited":"checked out","denied":"denied","rejected":"denied","expired":"expired"} as Record<string,string>)[state]||"unverified";
            const observed=`${value.visitor_name}'s recorded pass status is ${statusLabel}.`;
            const answer=context.input.surface==="consumer"?(asksStatus?observed:request?.kind==="latest"?`The latest visitor pass is for ${value.visitor_name}.`:"Here is the visitor pass.")+" Open the pass for current details.":observed;
            return {status:"answered",answer,blocks:[card],presentation_policy:{...resultPresentation("detail"),allowed_supporting_blocks:["text","visitor_pass"],snapshot_mode:"current_state_snapshot"},...(resultSet?{metadata:{result_set:resultSet}}:{})};
          }
          return {status:"unavailable",answer:"The selected visitor pass could not be presented safely. Open Visitors for current status.",presentation_policy:resultPresentation("text")};
        }
        // Number the visible list in its exact sorted order so later ordinal
        // references refer to something the resident actually saw.
        const listed=available.slice(0,20),resultSet=setFor(listed,"list");
        const statusLabel=(value:unknown)=>({"active":"Awaiting approval","pending":"Awaiting approval","approved":"Approved","entered":"Checked in","exited":"Checked out","denied":"Denied","rejected":"Denied","expired":"Expired"} as Record<string,string>)[String(value||"").toLowerCase()]||"Status unverified";
        const rows=listed.map((fact,i)=>({number:i+1,visitor:fact.object?.label||"Visitor",status:statusLabel((fact.value as any)?.status)}));
        const table=rows.length?{type:"table",title:"Visitor access",columns:[{key:"number",label:"#"},{key:"visitor",label:"Visitor"},{key:"status",label:"Status"}],rows,total_count:available.length}:null;
        return {status:facts.length?"answered":"empty",answer:buildVisitorAccessAnswer(facts)+(available.length>listed.length?` Showing the first ${listed.length} records.`:""),...(table?{blocks:[table]}:{}),presentation_policy:resultPresentation(table?"table":"list"),...(resultSet?{metadata:{result_set:resultSet}}:{})};
      },
      primary: "list",
    }),
    readModule({
      key: "security.incidents.read",
      domain: "security",
      operations: ["list", "inspect"],
      supportedSurfaces: ["consumer", "facility"],
      permissions: ["security.read"],
      scopeRequirements: estateScope,
      evidenceRequirements: [readRequirement("security", "security_incident")],
      supports: (frame) => frame.domain === "security" && (frame.operation === "list" || frame.operation === "inspect" || /\bsecurity|incident|alert|unresolved|failed access\b/i.test(frame.normalizedText)),
      collect: async (context) => {
        const facts = await loadSecurityIncidentFacts(context.input, context.oisContext, requestContract(context));
        return facts.map(evidenceFromFact);
      },
      answer: (context, evidence) => {
        const facts = factsFromEvidence(evidence);
        if (facts.some((fact) => fact.truth_state === "unavailable")) {
          return { status: "unavailable", answer: "Security incident evidence is unavailable right now. I did not treat that as no incidents.", presentation_policy: resultPresentation("text") };
        }
        return { status: facts.length ? "answered" : "empty", answer: buildSecurityIncidentsAnswer(facts), presentation_policy: resultPresentation("list") };
      },
      primary: "list",
    }),
    readModule({
      key: "services.active.read",
      domain: "services",
      operations: ["list", "inspect"],
      supportedSurfaces: ["consumer"],
      permissions: ["services.read"],
      scopeRequirements: homeScope,
      evidenceRequirements: [readRequirement("services", "service_account")],
      supports: (frame) => frame.domain === "services" && (frame.operation === "list" || frame.operation === "inspect" || /\bservices?\b/i.test(frame.normalizedText)),
      collect: async (context) => {
        const facts = await loadServicesActiveFacts(context.input, context.oisContext, requestContract(context));
        return facts.map(evidenceFromFact);
      },
      answer: (context, evidence) => {
        const facts = factsFromEvidence(evidence);
        if (facts.some((fact) => fact.truth_state === "unavailable")) {
          return { status: "unavailable", answer: "Service account evidence is unavailable right now.", presentation_policy: resultPresentation("text") };
        }
        return { status: facts.length ? "answered" : "empty", answer: buildServicesActiveAnswer(facts), presentation_policy: resultPresentation("list") };
      },
      primary: "list",
    }),
    readModule({
      key: "community.latest.read",
      domain: "community",
      operations: ["list", "inspect"],
      supportedSurfaces: ["consumer", "facility"],
      permissions: ["community.read"],
      scopeRequirements: estateScope,
      evidenceRequirements: [readRequirement("community", "community_post")],
      supports: (frame) => frame.domain === "community" && (frame.operation === "list" || frame.operation === "inspect" || /\bcommunity|announcement|notice|update\b/i.test(frame.normalizedText)),
      collect: async (context) => {
        const facts = await loadCommunityPostFacts(context.input, context.oisContext, requestContract(context));
        return facts.map(evidenceFromFact);
      },
      answer: (context, evidence) => {
        const facts = factsFromEvidence(evidence);
        if (facts.some((fact) => fact.truth_state === "unavailable")) {
          return { status: "unavailable", answer: "Community updates are unavailable right now. I did not treat that as no announcements.", presentation_policy: resultPresentation("text") };
        }
        const prompt=context.input.message || "";
        const presentation=buildCommunityPostPresentation(facts,prompt,{naturalExcerpt:context.input.surface==="consumer"});
        if(presentation.blocks.length){
          const resultSet=buildResultSetContext({domain:"community",capabilityKey:"community.latest.read",operation:presentation.facts.length===1?"inspect":"list",facts:presentation.facts,contract:{conversation_request_id:context.resolvedTurn.request_id,thread_id:context.input.thread_id || null,temporal_scope:requestContract(context).temporal_scope},message:prompt});
          return {status:"answered",answer:presentation.answer || "Community updates",blocks:presentation.blocks,presentation_policy:{...resultPresentation("list"),allowed_supporting_blocks:["text","list","community_post"]},metadata:{result_set:resultSet}};
        }
        const selected=/\b(summarize|summarise|summary|replies|comments|responses)\b/i.test(prompt)||requestContract(context).target?.object_type==="community_post"&&Boolean(requestContract(context).target?.canonical_id);
        return { status: presentation.facts.length ? "answered" : "empty", answer: selected ? buildCommunitySelectedAnswer(presentation.facts,prompt) : presentation.facts.length===0&&facts.length>0 ? "No matching community posts were found in the available records." : buildCommunityLatestAnswer(facts), presentation_policy: resultPresentation("text") };
      },
      primary: "list",
    }),
    communicationReadModule("messages"),
    communicationReadModule("notifications"),
    readModule({
      key: "scenes.list.read",
      domain: "scenes",
      operations: ["list", "inspect"],
      supportedSurfaces: ["consumer"],
      permissions: ["scenes.read"],
      scopeRequirements: homeScope,
      evidenceRequirements: [readRequirement("scenes", "route_contract")],
      supports: (frame) => frame.domain === "scenes" && (frame.operation === "list" || frame.operation === "inspect" || /\bscenes?\b/i.test(frame.normalizedText)),
      collect: async (context) => {
        const facts = await loadSceneFacts(context.input, context.oisContext, requestContract(context));
        return facts.map(evidenceFromFact);
      },
      answer: (context, evidence) => {
        const facts = factsFromEvidence(evidence);
        if (facts.some((fact) => fact.truth_state === "unavailable")) {
          return { status: "unavailable", answer: "Scene evidence is unavailable right now.", presentation_policy: resultPresentation("text") };
        }
        return { status: facts.length ? "answered" : "empty", answer: buildSceneAutomationReadAnswer(facts.map((fact) => fact.value as Record<string, unknown>), "scenes"), presentation_policy: resultPresentation("list") };
      },
      primary: "list",
    }),
    readModule({
      key: "facility.automations.approvals.read",
      domain: "automations",
      operations: ["list", "inspect", "inform"],
      supportedSurfaces: ["facility"],
      permissions: [], // Workspace read requires authentication and the operator's own estate, not one action permission.
      scopeRequirements: estateScope,
      evidenceRequirements: [readRequirement("automations", "facility_pending_automation_approvals")],
      supports: (frame) => !frame.mutationIntent && facilityAutomationApprovalsIntent(frame.normalizedText),
      collect: async (context) => [evidenceFromFact(await loadFacilityAutomationApprovals(context))],
      answer: (_context, evidence) => {
        const fact = factsFromEvidence(evidence)[0];
        return {
          status: !fact || fact.truth_state === "unavailable" ? "unavailable" : (fact.value as { count: number }).count === 0 ? "empty" : "answered",
          answer: fact?.statement || "The pending Facility automation approval count is unavailable.",
          presentation_policy: resultPresentation("text"),
        };
      },
      primary: "text",
    }),
    readModule({
      key: "facility.automations.list.read",
      domain: "automations",
      operations: ["list", "inspect", "inform"],
      supportedSurfaces: ["facility"],
      permissions: ["devices.read"],
      scopeRequirements: estateScope,
      evidenceRequirements: [readRequirement("automations", "facility_automation_rule")],
      supports: (frame) => !frame.mutationIntent && Boolean(facilityAutomationInventoryIntent(frame.normalizedText)),
      collect: async (context) => (await loadFacilityAutomationInventory(context)).map(evidenceFromFact),
      answer: (context, evidence) => ({
        ...buildFacilityAutomationInventoryAnswer(factsFromEvidence(evidence), facilityAutomationInventoryIntent(context.resolvedTurn.semantic_frame.normalizedText) ?? "all"),
        presentation_policy: resultPresentation("list"),
      }),
      primary: "list",
    }),
    readModule({
      key: "automations.list.read",
      domain: "automations",
      operations: ["list", "inspect"],
      supportedSurfaces: ["consumer"],
      permissions: ["automations.read"],
      scopeRequirements: homeScope,
      evidenceRequirements: [readRequirement("automations", "route_contract")],
      // Explicitly excludes run/failure phrasing so it never shadows the
      // more specific automations.runs.read (e.g. "which automations
      // failed recently?" must answer from run/error evidence, not the
      // automation definition list) — mirrors the utilities.spending vs
      // utilities.active mutual-exclusion pattern already used elsewhere.
      supports: (frame) => frame.domain === "automations" && !/\brun|ran|last run|failed|failure|history\b/i.test(frame.normalizedText) && (frame.operation === "list" || frame.operation === "inspect" || /\bautomations?\b/i.test(frame.normalizedText)),
      collect: async (context) => {
        const facts = await loadAutomationFacts(context.input, context.oisContext, requestContract(context));
        return facts.map(evidenceFromFact);
      },
      answer: (context, evidence) => {
        const facts = factsFromEvidence(evidence);
        if (facts.some((fact) => fact.truth_state === "unavailable")) {
          return { status: "unavailable", answer: "Automation evidence is unavailable right now.", presentation_policy: resultPresentation("text") };
        }
        return { status: facts.length ? "answered" : "empty", answer: buildSceneAutomationReadAnswer(facts.map((fact) => fact.value as Record<string, unknown>), "automations"), presentation_policy: resultPresentation("list") };
      },
      primary: "list",
    }),
    readModule({
      key: "automations.runs.read",
      domain: "automations",
      operations: ["list", "inspect"],
      supportedSurfaces: ["consumer"],
      permissions: ["automations.read"],
      scopeRequirements: homeScope,
      evidenceRequirements: [readRequirement("automations", "automation_run")],
      supports: (frame) => frame.domain === "automations" && /\brun|ran|last run|history|failed|failure\b/i.test(frame.normalizedText),
      collect: async (context) => {
        const facts = await loadAutomationRunFacts(context.input, context.oisContext, requestContract(context));
        return facts.map(evidenceFromFact);
      },
      answer: (context, evidence) => {
        const facts = factsFromEvidence(evidence);
        if (facts.some((fact) => fact.truth_state === "unavailable")) {
          return { status: "unavailable", answer: "Automation run history is unavailable right now. I did not treat that as no runs.", presentation_policy: resultPresentation("text") };
        }
        return { status: facts.length ? "answered" : "empty", answer: buildAutomationRunsAnswer(facts), presentation_policy: resultPresentation("list") };
      },
      primary: "list",
    }),
    readModule({
      key: "facility.reports.operational.read",
      domain: "reports",
      operations: ["summarize"],
      supportedSurfaces: ["facility"],
      permissions: ["support.read"],
      scopeRequirements: estateScope,
      evidenceRequirements: [readRequirement("reports", "facility_period_count")],
      supports: (frame) => !frame.mutationIntent && frame.domain === "reports" && Boolean(facilityOperationalReportIntent(frame.normalizedText)),
      collect: async (context) => (await loadFacilityOperationalReport(context)).map(evidenceFromFact),
      answer: (_context, evidence) => ({
        ...buildFacilityOperationalReportAnswer(factsFromEvidence(evidence)),
        presentation_policy: resultPresentation("table"),
      }),
    }),
    declaredModule({ key: "reports.period_summary.read", domain: "reports", operations: ["summarize", "inspect"], supportedSurfaces: ["consumer", "facility"], status: "shadow", permissions: [], evidence: [readRequirement("reports", "cross_domain_summary")] }),
    // home.summary.read / rooms.inventory.read were declared/shadow stubs —
    // promoted to real Room/Home Intelligence capabilities (Programme 2),
    // see domains/roomHome/roomHomeCapabilities.ts.
    ...buildRoomHomeCapabilities(),
    // Programme 3 — anomaly/prediction/forecast/recommendation reads. See
    // domains/intelligence/intelligenceCapabilities.ts.
    ...buildIntelligenceCapabilities(),
  ];
}
