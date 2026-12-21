import {logger} from "../../observability/logger";
import type { Server, Socket } from "socket.io";
import { CONSUMER_APP_URL, FACILITY_APP_URL } from "../../config/publicUrls";
import { requireStandardVoiceRelay } from "./standardVoiceRelay";
import { getCommunicationRtcConfig } from "../communications/communicationsRtcConfig";
import { integratedThreadVoiceEnabled, parseThreadVoiceDeviceCanary, threadVoiceEnabled } from "./threadVoiceAuthority";
import { authorizeThreadVoiceFromStore } from "./threadVoiceAuthorityStore";
import { persistStandardVoiceHistory } from "./threadVoiceHistoryStore";
import { ThreadVoiceRuntime, type ThreadVoiceRuntimePorts } from "./threadVoiceRuntime";
import { nativeVoiceDeploymentOptions } from "./standardVoiceNativeDeployment";
import { resolvePrivateNativeVoiceIdentity } from "./privateNativeVoiceIdentityStore";
import { createStandardNativeComposition } from "./standardVoiceNativeComposition";
import { attachThreadVoiceV1, standardThreadVoicePacket } from "./threadVoiceV1";

const nativeConsumerOrigins = new Set(["capacitor://localhost","ionic://localhost","http://localhost","https://localhost"]);
function configuredOrigin(value:string):string|null {
  try {const url=new URL(value);return url.origin===value ? value : null;} catch{return null;}
}
export function standardVoiceSurfaceFromTrustedOrigin(origin:unknown, env:NodeJS.ProcessEnv=process.env): "facility"|"consumer"|null {
  if(typeof origin!=="string") return null;
  const facility=configuredOrigin(FACILITY_APP_URL || "https://facility.getoyi.com");
  const consumer=configuredOrigin(CONSUMER_APP_URL || "https://app.getoyi.com");
  if(facility===consumer) return null;
  if(origin===facility || (env.NODE_ENV!=="production" && origin==="http://localhost:3001")) return "facility";
  if(origin===consumer || nativeConsumerOrigins.has(origin) || (env.NODE_ENV!=="production" && origin==="http://localhost:3000")) return "consumer";
  return null;
}

export function createThreadVoiceSocketRegistrar(io:Server, options: {
  env?:NodeJS.ProcessEnv; testPorts?:Omit<ThreadVoiceRuntimePorts,"publish">;
} = {}) {
  const env=options.env || process.env;
  if(options.testPorts && env.NODE_ENV==="production") throw new Error("Cannot substitute voice runtime ports in production");
  if(!integratedThreadVoiceEnabled(env)) {
    if(env.OYI_NATIVE_VOIP_SANDBOX_ENABLED==="true") {
      const reason=!threadVoiceEnabled(env)?"verified_voice_off":
        env.OYI_VERIFIED_THREAD_VOICE_TOPOLOGY!=="single-instance"?"topology":
        env.OYI_INTERNAL_CALL_PILOT_ENABLED==="true"?"legacy_pilot":
        !parseThreadVoiceDeviceCanary(env)?"scope":"unavailable";
      logger.warn("private_native_voice_startup_blocked",{stage:"authority_gate",reason});
    }
    return {
      native:null,
      attach: (_socket:Socket) => null,
      close: () => {},
    };
  }
  const nativeOptions=options.testPorts ? null : nativeVoiceDeploymentOptions(env);
  let native:ReturnType<typeof createStandardNativeComposition>=null;
  const authority=options.testPorts?.authorize??authorizeThreadVoiceFromStore;
  const runtime=new ThreadVoiceRuntime({
    ...(options.testPorts || {authorize:authorizeThreadVoiceFromStore, iceConfig:async () => requireStandardVoiceRelay(await getCommunicationRtcConfig()), persist:persistStandardVoiceHistory}),
    diagnostic:options.testPorts?.diagnostic ?? (event=>{
      // Deliberately avoid the ambient request logger: it adds identity fields.
      console.info(JSON.stringify({message:"private_thread_voice_diagnostic",...event}));
    }),
    wakeNative:socketId=>native?.wake(socketId)??Promise.resolve(null),
    publish:(socketId,event,body)=>{
      if(socketId.startsWith("voice-native:")){native?.dispatchEvent(socketId,event,body);return;}
      if(typeof body.threadId!=="string" || typeof body.homeId!=="string") return;
      const packet=standardThreadVoicePacket(event,{threadId:body.threadId,homeId:body.homeId},body);
      if(packet) io.sockets.sockets.get(socketId)?.emit(packet.event,packet.body);
    },
  },env);
  if(nativeOptions){
    native=createStandardNativeComposition(env,{...nativeOptions,authorize:authority,runtime,callerIdentity:resolvePrivateNativeVoiceIdentity});
    if(!native)logger.warn("private_native_voice_startup_blocked",{stage:"composition"});
  }
  return {
    native,
    attach:(socket:Socket)=>{
      const surface=standardVoiceSurfaceFromTrustedOrigin(socket.handshake.headers.origin,env);
      const actorId=String(socket.data.user?.id||"");
      const expires=Number(socket.data.authenticatedTokenExpiresAt);
      if(!surface||!actorId||!Number.isFinite(expires)||expires<=Date.now())return null;
      // Never use the JWT's default role/home. A dedicated fresh socket may
      // nominate an exact thread; runtime resolves memberships. If the usual
      // app already selected verified context, enforce that too.
      const binding=attachThreadVoiceV1(socket,runtime,()=>{
        if(Date.now()>=expires || socket.data.user?.id!==actorId)return null;
        const active=socket.data.active_scope as {estate_id?:string|null;home_id?:string|null}|undefined;
        return {actorId,surface,estateId:active?.estate_id,homeId:active?.home_id};
      });
      const expiry=setTimeout(()=>binding.close(),Math.min(2_147_000_000,expires-Date.now()));
      expiry.unref?.();
      socket.on("disconnect",()=>clearTimeout(expiry));
      return binding;
    },
    close:()=>{native?.close();runtime.close();},
  };
}
