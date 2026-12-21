import {randomBytes,randomUUID} from "node:crypto";
import {verifyProductionAttestedKey} from "./productionNativeAppleComposition";

type Session={actorId:string;sessionId:string;expiresAt:number};
type RPC=(name:string,params:Record<string,unknown>)=>PromiseLike<{data:unknown;error:unknown}>;
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
/** Unmounted pre-install service. Resolver must be authoritative and session
 * scoped; never accept actor, app identity or lease nonce from the request. */
export function nativeProductionPreinstall(ports:{
  env:NodeJS.ProcessEnv;rpc:RPC;apple:Parameters<typeof verifyProductionAttestedKey>[0];teamIdentifier:string;
  authenticatedSession():Promise<Session|null>;sessionIsCurrent(session:Session):Promise<boolean>;
}){
  const enabled=()=>ports.env.OYI_PRODUCTION_NATIVE_VOICE_ENROLLMENT==="true";
  const current=async(s:Session)=>enabled()&&Number.isSafeInteger(s.expiresAt)&&s.expiresAt>Date.now()&&
    s.expiresAt<=Date.now()+600000&&await ports.sessionIsCurrent(s)&&s.expiresAt>Date.now()&&enabled();
  const args=(s:Session,install:string,id:string)=>({p_install:install,p_actor:s.actorId,p_session:s.sessionId,p_id:id});
  return {
    async issue(installationId:string){
      try{
        if(!enabled()||!UUID.test(installationId))return null;
        const s=await ports.authenticatedSession();
        if(!s||!await current(s))return null;
        const id=randomUUID(),nonce=randomBytes(32).toString("base64url");
        const r=await ports.rpc("issue_prod_native_voice_preinstall",{...args(s,installationId,id),p_nonce:nonce,
          p_session_expires:new Date(s.expiresAt).toISOString()});
        return !r.error&&r.data===true&&enabled()?{challengeId:id,nonce}:null;
      }catch{return null;}
    },
    async finish(installationId:string,challengeId:string,keyId:string,attestation:string){
      try{
        if(!enabled()||!UUID.test(installationId)||!UUID.test(challengeId))return false;
        const s=await ports.authenticatedSession();
        if(!s||!await current(s))return false;
        const fields=args(s,installationId,challengeId);
        const r=await ports.rpc("load_prod_native_voice_preinstall",fields);
        const c=!r.error&&Array.isArray(r.data)&&r.data.length===1?r.data[0]:null;
        if(!c||typeof c.nonce!=="string"||!/^[A-Za-z0-9_-]{43}$/.test(c.nonce)||
          !(Date.parse(c.expires_at)>Date.now()))return false;
        const verified=verifyProductionAttestedKey(ports.apple,ports.teamIdentifier,Buffer.from(c.nonce,"base64url"),keyId,attestation);
        if(!verified||!await current(s))return false;
        const done=await ports.rpc("finish_prod_native_voice_preinstall",{...fields,p_nonce:c.nonce,
          p_key:verified.keyId,p_spki:verified.publicKey,p_session_expires:new Date(s.expiresAt).toISOString()});
        return !done.error&&done.data===true;
      }catch{return false;}
    },
  };
}
