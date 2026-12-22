import {createHash,createPrivateKey} from "node:crypto";
import {productionVoiceRuntimeGate} from "./productionVoiceRuntimeGate";
import {secretFile} from "./standardVoiceNativeDeployment";
import {createProductionVoipProviderTokenSigner,productionVoipHttp2} from "./productionVoiceDelivery";
export function productionVoiceRuntimeDeployment(env:NodeJS.ProcessEnv){
 if(!productionVoiceRuntimeGate(env))return null;
 const keyId=env.OYI_PRODUCTION_VOICE_APNS_KEY_ID||"",teamId=env.OYI_PRODUCTION_VOICE_APNS_TEAM_ID||"",app=env.OYI_PRODUCTION_VOICE_CONSUMER_APP_ID||"",pin=env.OYI_PRODUCTION_VOICE_APNS_KEY_SHA256||"";
 if(!/^[A-Z0-9]{10}$/.test(keyId)||!/^[A-Z0-9]{10}$/.test(teamId)||!app.startsWith(teamId+".")||!/^[A-Z0-9]{10}\.[A-Za-z0-9.-]{1,200}$/.test(app)||!/^[a-f0-9]{64}$/.test(pin))return null;
 const result=secretFile(env.OYI_PRODUCTION_VOICE_APNS_KEY_FILE,"/etc/secrets/oyi_voip_production_apns.p8",8192,env);
 if("reason" in result)return null;
 try{
  if(createHash("sha256").update(result.bytes.toString("utf8").replace(/\r\n/g,"\n").trim()).digest("hex")!==pin)return null;
  const providerToken=createProductionVoipProviderTokenSigner({keyId,teamId,key:createPrivateKey(result.bytes)});
  const topic=app.slice(11)+".voip";
  return providerToken?{providerToken,send:(request:Parameters<typeof productionVoipHttp2>[1],signal:AbortSignal)=>productionVoipHttp2(topic,request,signal)}:null;
 }catch{return null;}finally{result.bytes.fill(0);}
}
