import {admitProductionNativeVoice} from "./productionNativeVoiceAdmission";
import type {productionNativeVoiceRegistry} from "./productionNativeVoiceRegistry";

type Registry=ReturnType<typeof productionNativeVoiceRegistry>;
type Session={actorId:string;sessionId:string;expiresAt:number};
type Input={installationId:string;challengeId:string;keyId:string;assertion:string;voipToken:string};
type Apple={
  verifyAssertion(input:{assertion:Uint8Array;payload:string;publicKey:string;bundleIdentifier:string;
    teamIdentifier:string;signCount:number}):{signCount:number};
};
type AppleAttestation={
  verifyAttestation(input:{attestation:Uint8Array;challenge:Uint8Array;keyId:string;bundleIdentifier:string;
    teamIdentifier:string;allowDevelopmentEnvironment:false}):{environment:"production"|"development";keyId:string;publicKey:string};
};
/** Side-effect free verification of a server-held, already scoped challenge.
 * A separate durable transaction must consume the initial attestation lease
 * before this verified key can be used to seed an installation. */
export function verifyProductionAttestedKey(apple:AppleAttestation,teamIdentifier:string,
  expectedChallenge:Uint8Array,keyId:string,attestation:string) {
  if(!/^[A-Z0-9]{10}$/.test(teamIdentifier)||expectedChallenge.byteLength!==32||keyId.length>128||
    attestation.length>24000)return null;
  const bytes=decode(attestation);
  if(!bytes)return null;
  try{
    const result=apple.verifyAttestation({attestation:bytes,challenge:expectedChallenge,keyId,bundleIdentifier,
      teamIdentifier,allowDevelopmentEnvironment:false});
    if(result.environment!=="production"||result.keyId!==keyId||typeof result.publicKey!=="string"||
      !result.publicKey.startsWith("-----BEGIN PUBLIC KEY-----")||result.publicKey.length>512)return null;
    return {keyId,publicKey:result.publicKey};
  }catch{return null;}
}
const bundleIdentifier="com.ochiga.oyios";
const decode=(value:string)=>{
  if(!/^[A-Za-z0-9+/]+={0,2}$/.test(value))return null;
  const bytes=Buffer.from(value,"base64");
  return bytes.toString("base64")===value?bytes:null;
};

/** Unmounted composition for already Apple-attested keys. The trusted session
 * resolver must check authoritative revocation, never construct from raw JSON.
 * The App Attest module is injected; fixtures cannot activate a live route. */
export function createProductionNativeAppleComposition(options:{
  env:NodeJS.ProcessEnv;apple:Apple;registry:Registry;teamIdentifier:string;
  currentSession:()=>Promise<Session|null>;
  sessionIsCurrent:(s:Session)=>Promise<boolean>;
}){
  if(!/^[A-Z0-9]{10}$/.test(options.teamIdentifier))return null;
  return async(input:Input)=>{
    if(options.env.OYI_PRODUCTION_NATIVE_VOICE_ENROLLMENT!=="true")return false;
    const s=await options.currentSession();
    if(!s)return false;
    const scope={actorId:s.actorId,sessionId:s.sessionId,installationId:input.installationId};
    let leaseRow:{nonce:string;expires_at:string;key_id:string;key_spki:string;assertion_counter:number}|undefined;
    return admitProductionNativeVoice(s,input,options.env,{
      sessionIsCurrent:options.sessionIsCurrent,
      lease:async(_session,id)=>{
        const row=await options.registry.load(scope,id);
        if(!row||typeof row.nonce!=="string"||!/^[A-Za-z0-9_-]{43}$/.test(row.nonce)||
          row.key_id!==input.keyId||typeof row.key_spki!=="string"||
          !Number.isInteger(row.assertion_counter)||row.assertion_counter<0)return null;
        leaseRow=row;
        return {...scope,challengeId:id,expiresAt:Date.parse(row.expires_at)};
      },
      verifyAppleAssertion:async(l,p)=>{
        const row=leaseRow,bytes=decode(p.assertion);
        if(!row||!bytes)return null;
        // Fixed transcript order; bind token and actor/session to prevent reuse
        // even when an attacker possesses a challenge for another operation.
        const payload=["oyi-production-voip-register-v1",bundleIdentifier,"production",l.challengeId,row.nonce,
          l.actorId,l.sessionId,l.installationId,p.keyId,p.voipToken].join("\n");
        const {signCount}=options.apple.verifyAssertion({assertion:bytes,payload,publicKey:row.key_spki,bundleIdentifier,
          teamIdentifier:options.teamIdentifier,signCount:row.assertion_counter});
        if(!(signCount>row.assertion_counter))return null;
        return {environment:"production",bundleId:bundleIdentifier,counter:signCount,keyId:p.keyId};
      },
      compareAndRegister:async(l,p,v)=>!!leaseRow&&!!await options.registry.consumeVerifiedAssertion(scope,l.challengeId,
        leaseRow.nonce,v.keyId,v.counter,p.voipToken)
    });
  };
}
