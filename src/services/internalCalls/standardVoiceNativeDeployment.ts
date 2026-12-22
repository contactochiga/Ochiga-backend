import {createHash,createPrivateKey,sign,timingSafeEqual} from "node:crypto";
import {closeSync,constants,fstatSync,lstatSync,openSync,readlinkSync,readSync,realpathSync,type Stats} from "node:fs";
import {dirname,resolve} from "node:path";
import {createNativeForegroundVerifier} from "./standardVoiceNativeForeground";
import {APP_JWT_SECRET} from "../../config/env";
import {supabaseAdmin} from "../../supabase/supabaseClient";
import {parseThreadVoiceDeviceCanary} from "./threadVoiceAuthority";
import {createNativeVoiceActorAssertions} from "./standardVoiceNativeActorAssertion";
import {sandboxVoipHttp2} from "./standardVoiceSandboxApns";
import {logger} from "../../observability/logger";

// Explicit dedicated deployment secret slots; never read or fall back to
// ordinary Push credentials, arbitrary path, or the app signing key.
type FileFailure = "path_mismatch" | "missing" | "symlink" | "untrusted_mount" | "file_pin_mismatch" | "not_readable" | "not_regular" | "unsafe_mode" | "size" | "io";
type SecretFile = { bytes: Buffer } | { reason: FileFailure };

function managedRootPath(path:string):{path:string;stat:Stats}|null {
  // Walk every component, including symlink destinations. realpath alone
  // would hide intermediate links owned by another user or writable dirs.
  const root=lstatSync("/");
  if(!root.isDirectory()||root.uid!==0||(root.mode&0o022)!==0)return null;
  let parts=path.split("/").filter(Boolean), dir="/", links=0;
  while(parts.length){
    const component=parts.shift()!;
    const current=resolve(dir,component);
    const stat=lstatSync(current);
    if(stat.uid!==0)return null;
    if(stat.isSymbolicLink()){
      if(++links>8)return null;
      const to=resolve(dir,readlinkSync(current),...parts);
      parts=to.split("/").filter(Boolean);
      dir="/";
      continue;
    }
    if((stat.mode&0o022)!==0)return null;
    if(parts.length){
      if(!stat.isDirectory())return null;
      dir=current;
    }else{
      return stat.isFile()?{path:current,stat}:null;
    }
  }
  return null;
}

const privateVoiceSecretSlots = new Map([
  ["/etc/secrets/oyi_voip_assertion","OYI_VOIP_SANDBOX_ASSERTION_FILE_SHA256"],
  ["/etc/secrets/oyi_voip_apns.p8","OYI_VOIP_APNS_SANDBOX_PRIVATE_KEY_FILE_SHA256"],
  ["/etc/secrets/oyi_voip_production_apns.p8","OYI_PRODUCTION_VOICE_APNS_KEY_SHA256"],
]);

export function secretFile(requested:string|undefined,expected:string,max:number,env:NodeJS.ProcessEnv):SecretFile {
  const pinName=privateVoiceSecretSlots.get(expected);
  if(requested!==expected||!pinName)return {reason:"path_mismatch"};
  let contentPin:Buffer|undefined;
  let untrustedLayout=false;
  let fd:number|undefined;
  let working:Buffer|undefined;
  try {
    const openFlags=constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK;
    let expectedStat:Stats|undefined;
    try {
      fd=openSync(expected,openFlags);
    } catch(error) {
      if((error as NodeJS.ErrnoException).code!=="ELOOP"||env.RENDER!=="true"||process.platform!=="linux")throw error;
      // Render supplies these two exact slots through managed links. Don't
      // accept environment-selected paths or links through writable locations.
      if(dirname(expected)!=="/etc/secrets"||!lstatSync(expected).isSymbolicLink())return {reason:"untrusted_mount"};
      const pin=env[pinName];
      if(pin!==undefined){
        if(!/^[a-f0-9]{64}$/.test(pin))return {reason:"file_pin_mismatch"};
        contentPin=Buffer.from(pin,"hex");
      }
      const trusted=managedRootPath(expected);
      if(trusted){
        expectedStat=trusted.stat;
        fd=openSync(trusted.path,openFlags);
      }else{
        // A managed Render link may traverse a platform-owned location whose
        // metadata does not match our normal root-owned layout. Only the two
        // fixed slots can use this branch, and only with an operator pin of
        // the original file. Unknown content never reaches either key parser.
        if(!contentPin)return {reason:"untrusted_mount"};
        untrustedLayout=true;
        const real=realpathSync(expected);
        if(real===expected||!real.startsWith("/"))return {reason:"untrusted_mount"};
        const source=lstatSync(real);
        if(!source.isFile())return {reason:"not_regular"};
        expectedStat=source;
        fd=openSync(real,openFlags);
      }
    }
    const stat=fstatSync(fd);
    if(!stat.isFile())return {reason:"not_regular"};
    if((stat.mode&0o022)!==0)return {reason:"unsafe_mode"};
    if(expectedStat&&((!untrustedLayout&&stat.uid!==0)||stat.dev!==expectedStat.dev||stat.ino!==expectedStat.ino))return {reason:"untrusted_mount"};
    if(stat.size<1||stat.size>max)return {reason:"size"};
    working=Buffer.alloc(max+1);
    let size=0;
    while(size<working.length){
      const n=readSync(fd,working,size,working.length-size,size);
      if(n===0)break;
      size+=n;
    }
    if(size<1||size>max)return {reason:"size"};
    if(!contentPin)return {bytes:Buffer.from(working.subarray(0,size))};
    // Render's editor can normalize final newlines; fingerprint the exact
    // key text with CRLF normalized and outer whitespace removed.
    const verified=Buffer.from(working.subarray(0,size).toString("utf8").replace(/\r\n/g,"\n").trim(),"utf8");
    if(!timingSafeEqual(createHash("sha256").update(verified).digest(),contentPin)){
      verified.fill(0);
      return {reason:"file_pin_mismatch"};
    }
    return {bytes:verified};
  } catch(error) {
    const code=(error as NodeJS.ErrnoException).code;
    return {reason:code==="ENOENT"?"missing":code==="ELOOP"?"symlink":
      code==="EACCES"||code==="EPERM"?"not_readable":"io"};
  } finally {
    working?.fill(0);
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
    const assertKey=secretFile(env.OYI_VOIP_SANDBOX_ASSERTION_SECRET_FILE,"/etc/secrets/oyi_voip_assertion",128,env);
    if("reason" in assertKey)return reject("assertion_file",assertKey.reason);
    const secret=assertKey.bytes.toString("ascii").trim();
    assertKey.bytes.fill(0);
    if(!/^[A-Za-z0-9_-]{43}$/.test(secret))return reject("assertion_format");
    const assertionKey=Buffer.from(secret,"base64url");
    if(assertionKey.toString("base64url")!==secret){assertionKey.fill(0);return reject("assertion_format");}
    const actorAssertions=createNativeVoiceActorAssertions({keyId:env.OYI_VOIP_SANDBOX_ASSERTION_KEY_ID??"",key:assertionKey});
    assertionKey.fill(0);
    if(!actorAssertions)return reject("assertion_format");
    const apnsKey=secretFile(env.OYI_VOIP_APNS_SANDBOX_PRIVATE_KEY_FILE,"/etc/secrets/oyi_voip_apns.p8",8192,env);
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
