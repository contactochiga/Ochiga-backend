import {createHash,createPrivateKey,sign} from "node:crypto";
import {closeSync,constants,fstatSync,openSync,readFileSync} from "node:fs";
import {createNativeForegroundVerifier} from "./standardVoiceNativeForeground";
import {APP_JWT_SECRET} from "../../config/env";
import {supabaseAdmin} from "../../supabase/supabaseClient";
import {parseThreadVoiceDeviceCanary} from "./threadVoiceAuthority";
import {createNativeVoiceActorAssertions} from "./standardVoiceNativeActorAssertion";
import {sandboxVoipHttp2} from "./standardVoiceSandboxApns";

// Explicit dedicated deployment secret slots; never read or fall back to
// ordinary Push credentials, arbitrary path, or the app signing key.
function secretFile(requested:string|undefined,expected:string,max:number) {
  if(requested!==expected)return null;
  const fd=openSync(expected,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{
    const stat=fstatSync(fd);
    if(!stat.isFile()||stat.size<1||stat.size>max||(stat.mode&0o022)!==0)return null;
    const bytes=readFileSync(fd);
    return bytes.length<=max ? bytes : null;
  }finally{closeSync(fd);}
}

const encode=(v:unknown)=>Buffer.from(JSON.stringify(v)).toString("base64url");
export function nativeVoiceDeploymentOptions(env:NodeJS.ProcessEnv) {
  const gate=parseThreadVoiceDeviceCanary(env);
  if(!gate||env.OYI_NATIVE_VOIP_SANDBOX_ENABLED!=="true")return null;
  const keyId=env.OYI_VOIP_APNS_SANDBOX_KEY_ID??"",teamId=env.OYI_VOIP_APNS_SANDBOX_TEAM_ID??"";
  const spki=env.OYI_VOIP_SANDBOX_INSTALLATION_SPKI_BASE64URL??"";
  if(!/^[A-Z0-9]{10}$/.test(keyId)||!/^[A-Z0-9]{10}$/.test(teamId)||!/^[A-Za-z0-9_-]{100,160}$/.test(spki)||!APP_JWT_SECRET)return null;
  const pinnedPublicKeySpki=Buffer.from(spki,"base64url");
  if(pinnedPublicKeySpki.toString("base64url")!==spki ||
      createHash("sha256").update(pinnedPublicKeySpki).digest("hex")!==env.OYI_VOIP_SANDBOX_INSTALLATION_SPKI_SHA256)return null;
  try{
    const assertKey=secretFile(env.OYI_VOIP_SANDBOX_ASSERTION_SECRET_FILE,"/etc/secrets/oyi_voip_assertion",128);
    const apnsKey=secretFile(env.OYI_VOIP_APNS_SANDBOX_PRIVATE_KEY_FILE,"/etc/secrets/oyi_voip_apns.p8",8192);
    if(!assertKey||!apnsKey)return null;
    const secret=assertKey.toString("ascii").trim();
    assertKey.fill(0);
    if(!/^[A-Za-z0-9_-]{43}$/.test(secret))return null;
    const assertionKey=Buffer.from(secret,"base64url");
    if(assertionKey.toString("base64url")!==secret)return null;
    const actorAssertions=createNativeVoiceActorAssertions({keyId:env.OYI_VOIP_SANDBOX_ASSERTION_KEY_ID??"",key:assertionKey});
    const signingKey=createPrivateKey(apnsKey);apnsKey.fill(0);
    if(!actorAssertions||signingKey.asymmetricKeyType!=="ec"||signingKey.asymmetricKeyDetails?.namedCurve!=="prime256v1")return null;
    let cached:{issued:number;token:string}|undefined;
    return {
      actorAssertions,pinnedPublicKeySpki,
      verifyConsumerBearer:createNativeForegroundVerifier({
        appJwtKey:APP_JWT_SECRET,residentActorId:gate.residentActorId,deadline:gate.expires,
        async accountIsCurrent(id,signal){
          const {data,error}=await supabaseAdmin.from("users").select("id").eq("id",id).abortSignal(signal).maybeSingle();
          return !error&&data?.id===id;
        }
      }),
      async consumeApprovedVoucher(scope:Omit<typeof gate,"expires">&{installationId:string},bootstrap:string){
        const {data,error}=await supabaseAdmin.rpc("consume_native_voice_sandbox_voucher",{
          p_digest:createHash("sha256").update(bootstrap).digest("hex"),
          p_thread_id:scope.threadId,p_estate_id:scope.estateId,p_home_id:scope.homeId,
          p_facility_actor_id:scope.facilityActorId,p_resident_actor_id:scope.residentActorId,p_installation_id:scope.installationId
        });
        return !error&&data===true;
      },
      apns:{
        async providerToken(){
          const now=Math.floor(Date.now()/1000);
          if(cached && now>=cached.issued && now-cached.issued<2400)return cached.token;
          const claims=encode({alg:"ES256",kid:keyId})+"."+encode({iss:teamId,iat:now});
          const signature=sign("sha256",Buffer.from(claims),{key:signingKey,dsaEncoding:"ieee-p1363"}).toString("base64url");
          cached={issued:now,token:claims+"."+signature};
          return cached.token;
        },
        send:sandboxVoipHttp2
      }
    };
  }catch{return null;}
}
