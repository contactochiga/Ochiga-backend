import type { CapabilityService } from "./CapabilityService";
import type { CanonicalConversationRequestContext } from "../contracts/conversation";
import type { DomainResult } from "../contracts/domainResult";

const DOMAIN_LABELS: Record<string, string> = {
  devices: "device status and availability",
  wallet: "wallet transaction history",
  utilities: "utility spending",
  global: "Oyi capability help",
  crm: "leads and opportunities",
  office_reports: "reports awaiting approval",
  office_development: "development project status",
  corporate_company: "what Ochiga does",
  corporate_development: "Ochiga's current developments",
  corporate_oyi: "what Oyi is",
  corporate_private: "Ochiga Private",
  corporate_partnerships: "partnering with Ochiga",
  corporate_opportunity: "a land, development or partnership opportunity you'd like to discuss",
};

// Consumer descriptions are keyed by enabled executable capabilities, not the
// descriptive domain registry. Unknown capabilities are omitted from prose
// until they have a reviewed resident-facing label.
const CONSUMER_LABELS: Record<string,string> = {
  "devices.integrations.read": "connected device integrations",
  "devices.status.read": "device status",
  "devices.availability.read": "device status and availability",
  "devices.activity.read": "device activity",
  "devices.failures.read": "device failures",
  "devices.diagnosis.read": "device diagnosis",
  "devices.relationships.read": "device relationships",
  "devices.capabilities.read": "supported device controls",
  "devices.power.control": "device power control",
  "wallet.transactions.read": "wallet transaction history",
  "wallet.balance.read": "wallet balance",
  "utilities.spending.read": "utility spending",
  "utilities.active.read": "registered utility accounts",
  "utilities.tariff.read": "utility tariffs",
  "utilities.purchases.read": "utility purchase history",
  "maintenance.requests.read": "maintenance requests and updates",
  "visitors.pending.read": "visitor records",
  "security.incidents.read": "security incidents",
  "services.active.read": "registered services",
  "community.latest.read": "community posts and notices",
  "messages.unread.read": "unread messages, recent messages and direct conversation summaries",
  "notifications.inbox.read": "notification inbox and attention items",
  "scenes.list.read": "scene inventory",
  "automations.list.read": "automation inventory",
  "automations.runs.read": "automation run history",
  "messages.send": "send messages in existing authorized conversations",
  "notifications.acknowledge": "mark reviewed notifications as read"
};

const CONSUMER_OPERATIONS: Record<string,string> = {
  "visitor.create":"create visitor passes",
  "visitor.approve":"approve visitor access",
  "visitor.deny":"deny visitor access",
  "visitor.revoke":"revoke visitor access",
  "visitor.extend":"extend visitor access",
  "automation.create":"create supported automations",
  "automation.edit":"edit supported automations",
  "automation.pause":"pause automations",
  "automation.resume":"resume automations",
  "automation.test":"test automations",
  "automation.delete":"delete automations",
  "scene.create":"create supported scenes",
  "scene.run":"run supported scenes",
  "scene.delete":"delete scenes",
  "community.post.publish":"publish community posts",
  "community.comment.create":"comment on community posts",
  "community.reaction.like":"like community posts",
  "maintenance.request.create":"submit maintenance requests",
  "messages.send":"send messages in existing authorized conversations",
};

function consumerLines(capabilities: ReturnType<CapabilityService["listForActor"]>): string[] {
  const groups = new Map<string,Set<string>>();
  for (const capability of capabilities) {
    if (capability.domain === "global") continue;
    const policy=capability.confirmation_policy;
    const group=capability.risk_class==="read"?"Read and explain":
      policy==="handoff_required"||capability.risk_class==="secure_handoff_only"?"Secure handoff":
      policy==="explicit_confirmation"||policy==="secure_review"||policy==="review"?"Prepare for your review or confirmation":"Other supported actions";
    const labels=CONSUMER_LABELS[capability.key]?[CONSUMER_LABELS[capability.key]]:
      capability.operations.map(operation=>CONSUMER_OPERATIONS[operation]).filter(Boolean);
    if (!labels.length) continue;
    const items=groups.get(group)||new Set<string>();
    labels.forEach(label=>items.add(label));groups.set(group,items);
  }
  return ["Read and explain","Prepare for your review or confirmation","Secure handoff","Other supported actions"].flatMap(group=>{
    const items=groups.get(group);return items?.size?[group+":",...Array.from(items,label=>"• "+label)]:[];
  });
}

export function buildCapabilityAdvertisingResult(input: {
  service: CapabilityService;
  context: CanonicalConversationRequestContext;
}): DomainResult {
  const capabilities = input.service.listForActor({
    actor: input.context.actor,
    oisContext: input.context.oisContext,
    surface: input.context.input.surface,
  });
  const domains = Array.from(new Set(capabilities.map((capability) => capability.domain).filter((domain) => domain !== "global")));
  if (!domains.length) {
    return {
      status: "empty",
      answer: "I do not have any enabled read capabilities for this surface and scope yet.",
      presentation_policy: { primary: "list", allowed_supporting_blocks: ["text"], allowed_action_types: [], suppress_awareness: true, suppress_context_chips: true, suppress_duplicate_status: true, snapshot_mode: "none", auto_navigation: false },
      metadata: { capabilities },
    };
  }
  const lines = input.context.input.surface === "consumer" ? consumerLines(capabilities) : domains.map((domain) => `• ${DOMAIN_LABELS[domain] || domain}`);
  const surface = input.context.input.surface;
  const scopeLine = surface === "office_internal"
    ? "I’ll only offer information that’s available and authorised for your Office role."
    : surface === "public_corporate"
    ? "I’ll only share information that’s public — nothing private or operational."
    : "I’ll only offer actions and information that are available and authorised for your home.";
  return {
    status: "answered",
    answer: [
      "Here is what I can safely help with right now:",
      ...(lines.length ? lines : ["No reviewed capability descriptions are available for this scope yet."]),
      ...(surface === "consumer" ? ["Availability depends on the selected home, permissions and connected systems. A confirmation is not proof of execution."] : []),
      scopeLine,
    ].join("\n"),
    presentation_policy: { primary: "list", allowed_supporting_blocks: ["text", "list"], allowed_action_types: [], suppress_awareness: true, suppress_context_chips: true, suppress_duplicate_status: true, snapshot_mode: "none", auto_navigation: false },
    metadata: { capabilities },
  };
}
