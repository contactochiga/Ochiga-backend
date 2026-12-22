import {createCipheriv,createHash,randomBytes} from "node:crypto";
import type {VoiceInstallSession} from "./productionVoiceInstallAuthority";
export type VoiceMaterialEnvelope={algorithm:"A256GCM";keyId:string;nonce:string;tag:string;ciphertext:string};
const DIGEST=/^[a-f0-9]{64}$/;
const KEY_ID=/^[A-Za-z0-9_-]{1,40}$/;
const B64=/^[A-Za-z0-9_-]{43}$/;
const sha=(v:Buffer)=>createHash("sha256").update(v).digest("hex");
export type VoiceMaterialPurpose="apple-app-attest-receipt"|"apns-production-token";
export function productionVoiceMaterialAad(purpose:VoiceMaterialPurpose,s:VoiceInstallSession,digest:string){
 return Buffer.from(JSON.stringify(["oyi-production-voice-material-v1",purpose,s.actorId,s.sessionId,s.estateId,s.homeId,s.installationId,s.surface,digest]));
}
/** Dedicated purpose-only AES-256-GCM key supplied by operator-managed
 * configuration. Do not use auth, sandbox, APNs signing or other keys.
 * No plaintext, envelope or key is emitted to logs. */
export function createProductionVoiceMaterialSealer(env:NodeJS.ProcessEnv){
 const id=env.OYI_PRODUCTION_VOICE_MATERIAL_KEY_ID,encoded=env.OYI_PRODUCTION_VOICE_MATERIAL_KEY_BASE64URL;
 if(!id||!KEY_ID.test(id)||!encoded||!B64.test(encoded))return null;
 const key=Buffer.from(encoded,"base64url");
 if(key.length!==32||key.toString("base64url")!==encoded)return null;
 return {
   seal(purpose:VoiceMaterialPurpose,s:VoiceInstallSession,digest:string,value:Buffer):VoiceMaterialEnvelope|null{
     if(!DIGEST.test(digest)||sha(value)!==digest||!value.length||
        value.length>(purpose==="apple-app-attest-receipt"?64*1024:256))return null;
     try{
       const nonce=randomBytes(12),cipher=createCipheriv("aes-256-gcm",key,nonce);
       cipher.setAAD(productionVoiceMaterialAad(purpose,s,digest));
       const ciphertext=Buffer.concat([cipher.update(value),cipher.final()]);
       return {algorithm:"A256GCM",keyId:id,nonce:nonce.toString("base64url"),tag:cipher.getAuthTag().toString("base64url"),ciphertext:ciphertext.toString("base64url")};
     }catch{return null;}
   }
 };
}
