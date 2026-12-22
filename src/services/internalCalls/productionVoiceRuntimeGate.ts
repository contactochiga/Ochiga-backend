import {integratedThreadVoiceEnabled,parseThreadVoiceDeviceCanary} from "./threadVoiceAuthority";
export function productionVoiceRuntimeGate(env:NodeJS.ProcessEnv,now=Date.now()){
 return env.OYI_PRODUCTION_VOICE_RUNTIME_HANDOFF_ENABLED==="true"&&env.OYI_PRODUCTION_VOICE_NATIVE_DELIVERY_ENABLED==="true"&&
 env.OYI_PRODUCTION_VOICE_DELIVERY_LEASE_ENABLED==="true"&&env.OYI_PRODUCTION_VOICE_NATIVE_PERMIT_ENABLED==="true"&&env.OYI_PRODUCTION_VOICE_LATE_BIND_ENABLED==="true"&&
 env.OYI_PRODUCTION_VOICE_ENROLLMENT_HTTP_ENABLED==="true"&&env.OYI_PRODUCTION_VOICE_APP_ATTEST_VERIFIER_ENABLED==="true"&&
 env.OYI_PRODUCTION_VOICE_INSTALL_AUTHORITY_ENABLED==="true"&&env.OYI_PRODUCTION_VOICE_LOGIN_AUTHORITY_ENABLED==="true"&&
 env.OYI_NATIVE_VOIP_SANDBOX_ENABLED!=="true"&&integratedThreadVoiceEnabled(env)&&parseThreadVoiceDeviceCanary(env,now)||null;
}
