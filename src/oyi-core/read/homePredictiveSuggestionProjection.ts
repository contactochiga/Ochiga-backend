import type { OperationalPrediction } from "../contracts/intelligence";
import type { HomeSuggestion } from "./homeSuggestionProjection";

const rules:Record<string,{domain:string;permission:string;label:string;prompt:string}> = {
 device_reliability_risk:{domain:"device",permission:"devices.read",label:"Review possible device reliability issues",prompt:"Show device reliability predictions"},
 maintenance_sla_risk:{domain:"maintenance",permission:"maintenance.read",label:"Review possible maintenance delays",prompt:"Show maintenance risk predictions"},
 automation_failure_risk:{domain:"automation",permission:"automations.read",label:"Review possible automation failures",prompt:"Show automation reliability predictions"},
 security_review_needed:{domain:"security",permission:"security.read",label:"Review security patterns",prompt:"Show security incident patterns"},
};
export function projectPredictiveSuggestions(predictions:OperationalPrediction[],scope:{estateId:string;homeId:string},permissions:readonly string[],now=Date.now()):HomeSuggestion[]{
 return predictions.flatMap(p=>{
  const rule=rules[p.prediction_type], expiry=Date.parse(p.expires_at||""),generated=Date.parse(p.generated_at);
  if(!rule||!permissions.includes(rule.permission)||p.scope.estate_id!==scope.estateId||p.scope.home_id!==scope.homeId||
     p.status!=="active"||!Number.isFinite(p.confidence)||p.confidence<0.65||p.confidence>1||
     !["warning","critical"].includes(p.severity)||!p.evidence_ids?.length||
     !Number.isFinite(expiry)||expiry<=now||!Number.isFinite(generated)||generated>now||now-generated>24*3600000)return [];
  return [{id:"prediction:"+p.prediction_id,domain:rule.domain,label:rule.label,prompt:rule.prompt,urgency:"review",expires_at:new Date(Math.min(expiry,now+60000)).toISOString()}];
 });
}
