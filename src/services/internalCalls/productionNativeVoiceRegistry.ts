import {createHash,randomBytes,randomUUID} from "node:crypto";

type Scope={installationId:string;actorId:string;sessionId:string};
type Rpc=(functionName:string,params:Record<string,unknown>)=>PromiseLike<{data:unknown;error:unknown}>;
const fields=(s:Scope)=>({p_install:s.installationId,p_actor:s.actorId,p_session:s.sessionId});
/** Trusted service adapter. It neither verifies Apple assertions nor exposes
 * a caller-controlled RPC proxy. No raw token crosses the database boundary. */
export function productionNativeVoiceRegistry(rpc:Rpc){
  async function written(name:string,params:Record<string,unknown>){
    const r=await rpc(name,params);
    return !r.error&&r.data===true;
  }
  return {
    seedVerifiedInstall(s:Scope,keyId:string,keySpki:string,expiresAt:string){
      return written("seed_prod_native_voice_install",{...fields(s),p_key:keyId,p_spki:keySpki,p_exp:expiresAt});
    },
    async issue(s:Scope){
      const id=randomUUID(),nonce=randomBytes(32).toString("base64url");
      return await written("issue_prod_native_voice_challenge",{...fields(s),p_id:id,p_nonce:nonce}) ? {id,nonce} : null;
    },
    async load(s:Scope,id:string){
      const r=await rpc("load_prod_native_voice_challenge",{...fields(s),p_id:id});
      return !r.error&&Array.isArray(r.data)&&r.data.length===1?r.data[0]:null;
    },
    async consumeVerifiedAssertion(s:Scope,id:string,nonce:string,keyId:string,counter:number,ordinaryVoipToken:string){
      const generation=randomUUID();
      return await written("register_prod_native_voice_assertion",{...fields(s),p_id:id,p_nonce:nonce,p_key:keyId,p_counter:counter,
        p_generation:generation,p_token_digest:createHash("sha256").update(ordinaryVoipToken).digest("hex")}) ? generation : null;
    },
    revoke(s:Scope){return written("revoke_prod_native_voice_install",fields(s));}
  };
}
