import { createHmac, timingSafeEqual } from "node:crypto";
import type { NativePilotSession } from "./standardVoiceNativeGeneration";

const ISSUER="oyi-native-voice-sandbox";
const AUDIENCE="oyi-sandbox-voice-only";
const TYPE="oyi-native-voice-v1";
const MAX_MS=10*60_000;
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const KID=/^[A-Za-z0-9_-]{1,32}$/;
const BASE64=/^[A-Za-z0-9_-]+$/;
const encode=(v:unknown)=>Buffer.from(JSON.stringify(v),"utf8").toString("base64url");

export type NativeActorAssertion={actorId:string;sessionId:string;installationId:string;expires:number};

/** Dedicated pilot signer. No environment, persistence or generic auth imports. */
export function createNativeVoiceActorAssertions(input:{keyId:string;key:Buffer},now=Date.now) {
  if(!KID.test(input.keyId)||!Buffer.isBuffer(input.key)||input.key.byteLength<32||input.key.byteLength>128)return null;
  const key=Buffer.from(input.key),kid=input.keyId;
  let active=true;
  const mac=(data:string)=>createHmac("sha256",key).update(data).digest();
  const exactHeader=encode({alg:"HS256",typ:TYPE,kid});
  return {
    issue(session:NativePilotSession,installationId:string){
      const iat=now();
      if(!active||!UUID.test(session.actorId)||!UUID.test(session.sessionId)||!UUID.test(installationId)||
        !Number.isSafeInteger(iat)||!Number.isSafeInteger(session.expires)||session.expires<=iat||session.expires-iat>MAX_MS)return null;
      const body=encode({iss:ISSUER,aud:AUDIENCE,sub:session.actorId,sid:session.sessionId,install:installationId,
        iatMs:iat,expMs:session.expires});
      const data=exactHeader+"."+body;
      return data+"."+mac(data).toString("base64url");
    },
    verify(token:string):NativeActorAssertion|null {
      if(!active||typeof token!=="string"||token.length>2048)return null;
      const parts=token.split(".");
      if(parts.length!==3||parts[0]!==exactHeader||parts.some(x=>!BASE64.test(x)))return null;
      const signature=Buffer.from(parts[2],"base64url");
      if(signature.length!==32||signature.toString("base64url")!==parts[2]||!timingSafeEqual(signature,mac(parts[0]+"."+parts[1])))return null;
      const bytes=Buffer.from(parts[1],"base64url");
      if(bytes.toString("base64url")!==parts[1])return null;
      try{
        const p=JSON.parse(bytes.toString("utf8"));
        if(!p||typeof p!=="object"||Array.isArray(p)||Object.keys(p).length!==7||p.iss!==ISSUER||p.aud!==AUDIENCE||
          typeof p.sub!=="string"||!UUID.test(p.sub)||typeof p.sid!=="string"||!UUID.test(p.sid)||
          typeof p.install!=="string"||!UUID.test(p.install)||
          !Number.isSafeInteger(p.iatMs)||!Number.isSafeInteger(p.expMs)||p.iatMs>now()||p.expMs<=now()||
          p.expMs<=p.iatMs||p.expMs-p.iatMs>MAX_MS)return null;
        return {actorId:p.sub,sessionId:p.sid,installationId:p.install,expires:p.expMs};
      }catch{return null;}
    },
    close(){active=false;key.fill(0);},
  };
}
