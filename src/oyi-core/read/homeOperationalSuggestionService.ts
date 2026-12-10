import type { OisContext } from "../../types/oisContext";
import type { CanonicalConversationRequest, IntelligenceFact } from "../contracts/canonicalConversation";
import { resolveIntentContract } from "../runtime/canonicalTurnResolution";
import { loadMaintenanceRequestFacts } from "../domains/maintenance/maintenanceEvidence";
import { loadVisitorAccessFacts } from "../domains/visitors/visitorEvidence";
import { loadSecurityIncidentFacts } from "../domains/security/securityEvidence";
import { loadHomeDeviceInventoryFacts } from "../domains/devices/deviceEvidence";
import { loadServiceAccountFacts, UTILITY_SERVICE_KEYS } from "../domains/utilities/utilityEvidence";
import { loadWalletTransactionFacts } from "../domains/wallet/walletEvidence";
import { loadAutomationFacts } from "../domains/automations/sceneAutomationEvidence";
import { loadCommunityPostFacts } from "../domains/community/communityEvidence";
import { projectOperationalSuggestions } from "./homeOperationalSuggestionProjection";

export async function readHomeOperationalSuggestions(context:OisContext){
 if(context.surface!=="consumer"||!context.actor_id||!context.estate_id||!context.home_id)return {suggestions:[],partial:true};
 const scope={estateId:context.estate_id,homeId:context.home_id};
 const input:CanonicalConversationRequest={surface:"consumer",message:"What needs my attention?",estate_id:scope.estateId,home_id:scope.homeId,module:"home"};
 const contract=resolveIntentContract(input,null,{});
 const tasks:Array<{permission:string;load:()=>Promise<IntelligenceFact[]>}>=[
 {permission:"maintenance.read",load:()=>loadMaintenanceRequestFacts(input,context,contract)},
 {permission:"visitors.read",load:()=>loadVisitorAccessFacts(input,context,contract)},
 {permission:"security.read",load:()=>loadSecurityIncidentFacts(input,context,contract)},
 {permission:"devices.read",load:()=>loadHomeDeviceInventoryFacts(input,context)},
 {permission:"utilities.read",load:()=>loadServiceAccountFacts(input,context,contract,{domain:"utilities",onlyServiceKeys:UTILITY_SERVICE_KEYS})},
 {permission:"wallet.read",load:()=>loadWalletTransactionFacts(input,context,contract)},
 {permission:"automations.read",load:()=>loadAutomationFacts(input,context,contract)},
 {permission:"community.read",load:()=>loadCommunityPostFacts(input,context,contract)},
 ];
 const allowed=tasks.filter(t=>context.permissions.includes(t.permission));
 const outcomes=await Promise.allSettled(allowed.map(t=>t.load()));
 const facts=outcomes.flatMap(o=>o.status==="fulfilled"?o.value:[]);
 const partial=outcomes.some(o=>o.status==="rejected")||facts.some(f=>f.truth_state==="unavailable");
 return {suggestions:projectOperationalSuggestions(facts,scope,context.permissions),partial};
}
