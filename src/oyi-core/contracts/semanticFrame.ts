import type { OyiDomain } from "../runtime/languageUnderstanding";

export type SemanticOperation =
  | "memory.recall"
  | "plan.review"
  | "integrations.status"
  | "visitor.create"
  | "visitor.approve"
  | "visitor.deny"
  | "visitor.revoke"
  | "visitor.extend"
  | "scene.create"
  | "scene.edit"
  | "scene.run"
  | "scene.delete"
  | "automation.suggest"
  | "automation.create"
  | "automation.edit"
  | "automation.pause"
  | "automation.resume"
  | "automation.test"
  | "automation.delete"
  | "facility.occupancy"
  | "communications.unread_counts"
  | "facility.assets.inventory"
  | "notifications.acknowledge"
  | "messages.send"
  | "community.post.create"
  | "community.comment.create"
  | "community.reaction.like"
  | "inform"
  | "summarize"
  | "list"
  | "inspect"
  | "navigate"
  | "compose"
  | "clarify"
  | "approve"
  | "reject"
  | "cancel"
  | "maintenance.request.create"
  | "maintenance.review.verify"
  | "maintenance.review.reopen"
  | "maintenance.appointment.confirm"
  | "maintenance.appointment.reschedule"
  | "maintenance.appointment.cancel"
  | "maintenance.appointment.propose"
  | "device.power.on"
  | "device.power.off"
  | "device.availability"
  | "device.status"
  | "device.activity"
  | "device.failures"
  | "device.diagnosis"
  | "device.relationships"
  | "wallet.history"
  | "utilities.spending"
  | "utilities.active"
  | "utilities.usage"
  | "utilities.balance"
  | "utilities.meter";

export type SemanticEntity = {
  type: "device" | "room" | "wallet" | "utility" | "visitor" | "maintenance" | "message" | "scene" | "automation" | "camera" | "unknown";
  text: string;
  normalizedText: string;
  confidence: number;
};

export type SemanticConstraint = {
  type: "room" | "channel" | "temporal" | "scope" | "domain";
  text: string;
  normalizedText: string;
  confidence: number;
};

export type SemanticFrame = {
  rawText: string;
  normalizedText: string;
  operation: SemanticOperation;
  domain: OyiDomain | null;
  primaryEntity: SemanticEntity | null;
  constraints: SemanticConstraint[];
  temporalScope: {
    mode: "current" | "recent" | "today" | "yesterday" | "current_month" | "range" | "history";
    from: string | null;
    to: string | null;
  } | null;
  references: Array<{ phrase: string; kind: "pronoun" | "same_target" | "other_candidate" | "candidate_reply"; confidence: number }>;
  confidence: number;
  ambiguity: {
    required: boolean;
    reason: string | null;
    candidates: Array<Record<string, unknown>>;
  };
  corrections: Array<{ original: string; normalized: string; confidence: number }>;
  mutationIntent: boolean;
};
