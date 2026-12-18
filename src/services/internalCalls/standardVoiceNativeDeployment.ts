import {createHash,createPrivateKey,sign} from "node:crypto";
import {closeSync,constants,fstatSync,openSync,readFileSync} from "node:fs";
import {createNativeForegroundVerifier} from "./standardVoiceNativeForeground";
import {APP_JWT_SECRET} from "../../config/env";
import {supabaseAdmin} from "../../supabase/supabaseClient";
import {parseThreadVoiceDeviceCanary} from "./threadVoiceAuthority";
import {createNativeVoiceActorAssertions} from "./standardVoiceNativeActorAssertion";
import {sandboxVoipHttp2} from "./standardVoiceSandboxApns";
import {logger} from "../../observability/logger";

// Explicit dedicated deployment secret slots; never read or fall back to
// ordinary Push credentials, arbitrary path, or the app signing key.
type FileFailure = "path_mismatch" | "missing" | "symlink" | "not_readable" | "not_regular" | "unsafe_mode" | "size" | "io";
type SecretFile = { bytes: Buffer } | { reason: FileFailure };

function secretFile(requested:string|undefined,expected:string,max:number):SecretFile {
  if(requested!==expected)return {reason:"path_mismatch"};
  let fd:number|undefined;
  try {
    fd=openSync(expected,constants.O_RDONLY|constants.O_NOFOLLOW);
    const stat=fstatSync(fd);
    if(!stat.isFile())return {reason:"not_regular"};
    if((stat.mode&0o022)!==0)return {reason:"unsafe_mode"};
    if(stat.size<1||stat.size>max)return {reason:"size"};
    const bytes=readFileSync(fd);
    if(bytes.length>0&&bytes.length<=max)return {bytes};
    bytes.fill(0);
    return {reason:"size"};
  } catch(error) {
    const code=(error as NodeJS.ErrnoException).code;
    return {reason:code==="ENOENT"?"missing":code==="ELOOP"?"symlink":
      code==="EACCES"||code==="EPERM"?"not_readable":"io"};
  } finally {
    if(fd!==undefined)closeSync(fd);
  }
}

const encode=(v:unknown)=>Buffer.from(JSON.stringify(v)).toString("base64url");
export function nativeVoiceDeploymentOptions(env:NodeJS.ProcessEnv) {
  if(env.OYI_NATIVE_VOIP_SANDBOX_ENABLED!=="true")return null;
  const reject=(stage:"scope"|"config"|"installation_pin"|"assertion_file"|"apns_file"|"assertion_format"|"apns_format",reason?:FileFailure)=>{
    logger.warn("private_native_voice_startup_blocked",{stage,reason});
    return null;
  };
  const gate=parseThreadVoiceDeviceCanary(env);
  if(!gate)return reject("scope");
  const keyId=env.OYI_VOIP_APNS_SANDBOX_KEY_ID??"",teamId=env.OYI_VOIP_APNS_SANDBOX_TEAM_ID??"";
  const spki=env.OYI_VOIP_SANDBOX_INSTALLATION_SPKI_BASE64URL??"";
  if(!/^[A-Z0-9]{10}$/.test(keyId)||!/^[A-Z0-9]{10}$/.test(teamId)||!/^[A-Za-z0-9_-]{100,160}$/.test(spki)||!APP_JWT_SECRET)return reject("config");
  const pinnedPublicKeySpki=Buffer.from(spki,"base64url");
  if(pinnedPublicKeySpki.toString("base64url")!==spki ||
      createHash("sha256").update(pinnedPublicKeySpki).digest("hex")!==env.OYI_VOIP_SANDBOX_INSTALLATION_SPKI_SHA256)return reject("installation_pin");
  try{
    const assertKey=secretFile(env.OYI_VOIP_SANDBOX_ASSERTION_SECRET_FILE,"/etc/secrets/oyi_voip_assertion",128);
    if("reason" in assertKey)return reject("assertion_file",assertKey.reason);
    const secret=assertKey.bytes.toString("ascii").trim();
    assertKey.bytes.fill(0);
    if(!/^[A-Za-z0-9_-]{43}$/.test(secret))return reject("assertion_format");
    const assertionKey=Buffer.from(secret,"base64url");
    if(assertionKey.toString("base64url")!==secret){assertionKey.fill(0);return reject("assertion_format");}
    const actorAssertions=createNativeVoiceActorAssertions({keyId:env.OYI_VOIP_SANDBOX_ASSERTION_KEY_ID??"",key:assertionKey});
    assertionKey.fill(0);
    if(!actorAssertions)return reject("assertion_format");
    const apnsKey=secretFile(env.OYI_VOIP_APNS_SANDBOX_PRIVATE_KEY_FILE,"/etc/secrets/oyi_voip_apns.p8",8192);
    if("reason" in apnsKey)return reject("apns_file",apnsKey.reason);
    let signingKey:ReturnType<typeof createPrivateKey>;
    try{signingKey=createPrivateKey(apnsKey.bytes);}
    catch{return reject("apns_format");}
    finally{apnsKey.bytes.fill(0);}
    if(signingKey.asymmetricKeyType!=="ec"||signingKey.asymmetricKeyDetails?.namedCurve!=="prime256v1")return reject("apns_format");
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
  }catch{return reject("config");}
}
