/** Explicit telemetry reads only. Do not infer consumption from purchase history. */
export type UtilityTelemetryOperation="utilities.usage"|"utilities.balance"|"utilities.meter";
export function utilityTelemetryIntent(raw:string):UtilityTelemetryOperation|null{
 const text=raw.trim().replace(/^(?:oyi[,:]?\s*)?(?:please\s+)?/i,"");
 if(!/^(?:what|how much|how many|show|check|tell me|is|are|do i have|can you (?:show|check|tell me))\b/i.test(text))return null;
 if(/\b(?:and then|then|buy|purchase|vend|pay|recharge|top up|fund|transfer|turn|switch|reset|disconnect|reconnect|activate|forecast|predict|tariff|rate|cost|spend|spent|paid|payment|wallet|transaction)\b/i.test(text))return null;
 if(!/\b(?:utilities?|electricity|power|water|gas|internet|meter|kwh|electricity units|power units)\b/i.test(text))return null;
 if(/\b(?:balance|credit|remaining|left|available units|units available)\b/i.test(text))return "utilities.balance";
 if(/\b(?:usage|consumption|consumed|used|using|use)\b/i.test(text))return "utilities.usage";
 if(/\bmeter\b/i.test(text))return "utilities.meter";
 return null;
}
export function utilityTelemetryUnavailable(operation:UtilityTelemetryOperation):string{
 switch(operation){
  case "utilities.usage":return "I do not have verified consumption readings for this request. Purchased units and payments are not measurements of usage. I can help you review recorded utility purchases or spending instead.";
  case "utilities.balance":return "I cannot verify the current utility balance or remaining meter units. Purchase history does not establish the remaining credit. You can review recorded purchases in Utilities.";
  case "utilities.meter":return "I do not have verified live meter readings or connectivity information for this request. A linked utility account does not establish the meter's current state.";
 }
}
