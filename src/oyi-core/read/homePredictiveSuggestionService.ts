import type { OisContext } from "../../types/oisContext";
import type { CanonicalConversationRequest } from "../contracts/canonicalConversation";
import { resolveIntentContract } from "../runtime/canonicalTurnResolution";
import { PREDICTION_PROVIDERS } from "../domains/intelligence/predictionProviders";
import { projectPredictiveSuggestions } from "./homePredictiveSuggestionProjection";

const permissions:Record<string,string>={"device.reliability":"devices.read","maintenance.risk":"maintenance.read","automation.reliability":"automations.read","security.pattern":"security.read"};
export async function readHomePredictiveSuggestions(context:OisContext){
 if(context.surface!=="consumer"||!context.actor_id||!context.estate_id||!context.home_id)return {suggestions:[],partial:true};
 const scope={estateId:context.estate_id,homeId:context.home_id};
 const input:CanonicalConversationRequest={surface:"consumer",message:"What needs my attention?",estate_id:scope.estateId,home_id:scope.homeId,module:"home"};
 const contract=resolveIntentContract(input,null,{});
 const allowed=PREDICTION_PROVIDERS.filter(p=>permissions[p.id]&&context.permissions.includes(permissions[p.id]));
 const outcomes=await Promise.allSettled(allowed.map(p=>p.evaluate({input,oisContext:context,contract,scope:{estate_id:scope.estateId,home_id:scope.homeId,room_id:null}})));
 const predictions=outcomes.flatMap(o=>o.status==="fulfilled"&&o.value.data_quality==="sufficient"?o.value.predictions:[]);
 const partial=outcomes.some(o=>o.status==="rejected"||o.value.data_quality!=="sufficient");
 console.info(JSON.stringify({message:"home_predictive_coverage",providers:outcomes.map((o,i)=>({provider:allowed[i].id,quality:o.status==="fulfilled"?o.value.data_quality:"rejected",candidates:o.status==="fulfilled"?o.value.predictions.length:0})),partial}));
 return {suggestions:projectPredictiveSuggestions(predictions,scope,context.permissions),partial};
}
