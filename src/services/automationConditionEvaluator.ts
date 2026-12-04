// Event conditions must fail closed when evidence is missing or unverified.
import { evaluateScheduledAutomationCondition } from "./scheduledAutomationConditions";

export type AutomationCondition =
  | { type: "severity_at_least"; severity: "info" | "attention" | "warning" | "critical" }
  | { type: "field_threshold"; field: string; op: "gte" | "lte"; value: number }
  | { type: "time_window"; start: string; end: string; timezone?: string }
  | { type: "building_occupied"; building_id: string; occupied: boolean }
  | { type: "indoor_sensor_threshold"; home_id: string; metric: "temperature" | "humidity"; op: "gte" | "lte"; value: number };

export type FiringEvent = {
  estate_id: string | null;
  home_id: string | null;
  severity: string | null;
  metadata: { payload?: Record<string, unknown> | null } | null;
  occurred_at: string;
};


const SEVERITY_RANK: Record<string, number> = { info: 0, attention: 1, warning: 2, critical: 3 };
const rank=(value:unknown):number|null=>typeof value==="string" && Object.prototype.hasOwnProperty.call(SEVERITY_RANK,value)?SEVERITY_RANK[value]:null;
export async function evaluateAutomationConditions(conditions: AutomationCondition[], event: FiringEvent): Promise<{ ok: boolean; reason?: string }> {
  const deny=(reason:string)=>({ok:false,reason});
  if(!Array.isArray(conditions)) return deny("Invalid condition list");
  for (const condition of conditions) {
    if(!condition || typeof condition!=="object" || Array.isArray(condition)) return deny("Invalid condition");
    if (condition.type === "severity_at_least") {
      const actual=rank(event.severity), required=rank(condition.severity);
      if(actual===null || required===null || actual<required) return deny("Severity evidence missing or below requirement");
      continue;
    }
    if (condition.type === "field_threshold") {
      const payload=event.metadata?.payload;
      const value=payload && Object.prototype.hasOwnProperty.call(payload,condition.field)?payload[condition.field]:undefined;
      if(typeof condition.field!=="string" || !condition.field || typeof value!=="number" || !Number.isFinite(value) || typeof condition.value!=="number" || !Number.isFinite(condition.value) || !["gte","lte"].includes(condition.op)) return deny("Invalid or missing numeric threshold evidence");
      if(!(condition.op==="gte"?value>=condition.value:value<=condition.value)) return deny("Field threshold not met");
      continue;
    }
    if (condition.type === "time_window") {
      const decision=evaluateScheduledAutomationCondition(condition,new Date(event.occurred_at));
      if(!decision.ok) return deny(decision.reason);
      continue;
    }
    if (condition.type === "building_occupied") return deny("Verified physical occupancy evidence is not available; membership does not establish presence");
    if (condition.type === "indoor_sensor_threshold") return deny("Verified scoped and fresh indoor sensor evidence is not yet supported");
    return deny("Unsupported condition");
  }
  return {ok:true};
}
