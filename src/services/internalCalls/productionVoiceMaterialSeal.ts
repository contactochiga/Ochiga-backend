import {createCipheriv,createDecipheriv,createHash,randomBytes} from "node:crypto";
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

/** Trusted sender only. Requires an exact ciphertext envelope, dedicated
 * matching key ID, authenticated scope/purpose and plaintext digest. No
 * decryption route and no generic secret fallback. */
export function openProductionVoiceToken(env:NodeJS.ProcessEnv,s:VoiceInstallSession,digest:string,e:VoiceMaterialEnvelope):Buffer|null{
 const id=env.OYI_PRODUCTION_VOICE_MATERIAL_KEY_ID,encoded=env.OYI_PRODUCTION_VOICE_MATERIAL_KEY_BASE64URL;
 if(!id||!KEY_ID.test(id)||!encoded||!B64.test(encoded)||!DIGEST.test(digest)||
 !e||Object.keys(e).sort().join(",")!=="algorithm,ciphertext,keyId,nonce,tag"||e.algorithm!=="A256GCM"||e.keyId!==id)return null;
 function decode(value:unknown,len:number,max:number){if(typeof value!=="string"||value.length>max||! /^[A-Za-z0-9_-]+$/.test(value))return null;const b=Buffer.from(value,"base64url");return b.toString("base64url")===value&&(!len||b.length===len)?b:null;}
 const key=decode(encoded,32,43),nonce=decode(e.nonce,12,16),tag=decode(e.tag,16,22),ciphertext=decode(e.ciphertext,0,350);
 if(!key||!nonce||!tag||!ciphertext||!ciphertext.length||ciphertext.length>256)return null;
 let plaintext:Buffer|undefined;
 try{
   const d=createDecipheriv("aes-256-gcm",key,nonce);d.setAAD(productionVoiceMaterialAad("apns-production-token",s,digest));d.setAuthTag(tag);
   plaintext=Buffer.concat([d.update(ciphertext),d.final()]);
   if(!/^(?:[a-f0-9]{2}){16,128}$/.test(plaintext.toString("utf8"))||sha(plaintext)!==digest){plaintext.fill(0);return null;}
   return plaintext;
 }catch{plaintext?.fill(0);return null;}finally{key.fill(0);}
}
