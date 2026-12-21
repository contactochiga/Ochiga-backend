import { createHash, createPublicKey, randomBytes, randomUUID, timingSafeEqual, verify } from "node:crypto";
import { integratedThreadVoiceEnabled, parseThreadVoiceDeviceCanary } from "./threadVoiceAuthority";
import type { NativeInstallation, StandardVoiceNativeRendezvous } from "./standardVoiceNativeRendezvous";

const ID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const PIN=/^[a-f0-9]{64}$/;
const TOKEN=/^(?:[a-f0-9]{2}){16,128}$/;
const B64URL=/^[A-Za-z0-9_-]+$/;
const DOMAIN="oyi-native-voip-register-v1";
const CHALLENGE_TTL=60_000;
const RETRY_MS=2_000;
type NativeSession = {actorId:string;sessionId:string;expires:number};
type Challenge = {session:NativeSession;installationId:string;challengeId:string;challenge:string;expires:number};
type Enroll = {installationId:string;challengeId:string;publicKeySpki:string;signature:string;token:string};
type Registration = Pick<StandardVoiceNativeRendezvous,"register"|"remove">;
type Ports = {
  // Trusted future admission adapter: resolve a current, revocable Consumer
  // session by server-derived generation. Ordinary app JWT alone is not proof.
  sessionIsCurrent(session:NativeSession):Promise<boolean>;
  rendezvous:Registration;
};
const same=(a:NativeSession,b:NativeSession)=>a.actorId===b.actorId&&a.sessionId===b.sessionId&&a.expires===b.expires;
function decode(x:unknown,max:number) {
  if(typeof x!=="string"||x.length>max||!B64URL.test(x)) return null;
  const bytes=Buffer.from(x,"base64url");
  return bytes.toString("base64url")===x ? bytes : null;
}

export class StandardVoiceInstallProof {
  private challenge?:Challenge;
  private verified?:{session:NativeSession;proof:NativeInstallation;voipDigest:Buffer};
  private alertChallenge?:Challenge;
  private alert?:{owner:NonNullable<StandardVoiceInstallProof["verified"]>;token:string};
  private lastAlertChallenge=-Infinity;
  private alertRegistering=false;
  private inFlight=false;
  private lastStart=-Infinity;
  private generation=0;
  constructor(private readonly env:NodeJS.ProcessEnv,private readonly ports:Ports,private readonly now=Date.now) {}

  private gate(session:NativeSession,installationId:string) {
    const now=this.now();
    const gate=parseThreadVoiceDeviceCanary(this.env,now);
    return this.env.OYI_NATIVE_VOIP_SANDBOX_ENABLED==="true" && integratedThreadVoiceEnabled(this.env) &&
      gate && gate.residentActorId===session.actorId && ID.test(session.sessionId) &&
      Number.isSafeInteger(session.expires) && session.expires>now && ID.test(installationId) &&
      installationId===this.env.OYI_VOIP_SANDBOX_INSTALLATION_ID &&
      PIN.test(this.env.OYI_VOIP_SANDBOX_INSTALLATION_SPKI_SHA256??"") ? gate : null;
  }

  async issue(trustedSession:NativeSession,installationId:string) {
    const session={...trustedSession}, gate=this.gate(session,installationId), now=this.now();
    if(!gate || this.inFlight || this.challenge && this.challenge.expires>now || now-this.lastStart<RETRY_MS) return null;
    const expires=Math.min(now+CHALLENGE_TTL,session.expires,gate.expires);
    const challenge:Challenge={session,installationId,challengeId:randomUUID(),challenge:randomBytes(32).toString("base64url"),expires};
    this.lastStart=now;this.inFlight=true;
    const gen=this.generation;
    try{
      if(!await this.ports.sessionIsCurrent(session) || gen!==this.generation ||
          !this.gate(session,installationId) || this.now()>=expires) return null;
      this.challenge=challenge;
      return {challengeId:challenge.challengeId,challenge:challenge.challenge,expiresAt:new Date(expires).toISOString()};
    }finally{this.inFlight=false;}
  }

  async register(trustedSession:NativeSession,input:Enroll) {
    const session={...trustedSession}, candidate={...input};
    const c=this.challenge;
    if(!c || this.inFlight || !this.gate(session,candidate.installationId) || !same(session,c.session) ||
       c.installationId!==candidate.installationId || c.challengeId!==candidate.challengeId || c.expires<=this.now()) return null;
    this.challenge=undefined; // Single attempt under the pinned process, including bad signatures.
    const spki=decode(candidate.publicKeySpki,160), sig=decode(candidate.signature,100);
    if(!spki || !sig || typeof candidate.token!=="string" || !TOKEN.test(candidate.token)) return null;
    const pin=Buffer.from(this.env.OYI_VOIP_SANDBOX_INSTALLATION_SPKI_SHA256!,"hex");
    if(!timingSafeEqual(createHash("sha256").update(spki).digest(),pin)) return null;
    try{
      const key=createPublicKey({key:spki,type:"spki",format:"der"});
      if(key.asymmetricKeyType!=="ec" || key.asymmetricKeyDetails?.namedCurve!=="prime256v1" ||
         !Buffer.from(key.export({type:"spki",format:"der"})).equals(spki)) return null;
      const transcript=[DOMAIN,c.challengeId,c.challenge,c.installationId,candidate.token].join("\n");
      if(!verify("sha256",Buffer.from(transcript,"utf8"),{key,dsaEncoding:"der"},sig)) return null;
    }catch{return null;}

    const proof:NativeInstallation={actorId:session.actorId,sessionId:session.sessionId,installationId:c.installationId,sandbox:true};
    const gen=this.generation;this.inFlight=true;
    const previous=this.verified;
    try {
      if(!await this.ports.sessionIsCurrent(session) || gen!==this.generation ||
         !this.gate(session,c.installationId) || this.now()>=c.expires) return null;
      if(previous && !same(previous.session,session)) this.ports.rendezvous.remove(previous.proof);
      this.alert=undefined; this.alertChallenge=undefined;
      this.verified={session,proof,voipDigest:createHash("sha256").update(candidate.token).digest()};
      const registered=await this.ports.rendezvous.register(proof,candidate.token);
      const gate=this.gate(session,c.installationId);
      if(!registered || gen!==this.generation || !gate || this.now()>=c.expires){
        if(gen===this.generation) this.verified=undefined;
        if(registered || previous&&same(previous.session,session)) this.ports.rendezvous.remove(proof);
        return null;
      }
      return {ok:true as const,expiresAt:new Date(Math.min(gate.expires,session.expires)).toISOString()};
    }catch(error){
      if(gen===this.generation) this.verified=undefined;
      this.ports.rendezvous.remove(proof);throw error;
    }finally{this.inFlight=false;}
  }

  private alertAllowed(session:NativeSession,installationId:string){
    const owner=this.verified;
    return this.env.OYI_PRIVATE_MISSED_VOICE_ALERT_ENABLED==="true"&&owner&&same(owner.session,session)&&
      owner.proof.installationId===installationId&&!!this.gate(session,installationId) ? owner : null;
  }

  // Dormant; connect only to the existing dedicated native auth (never
  // Consumer JWT or generic /push registration). No raw token in the result.
  async issueOrdinarySandboxAlert(session:NativeSession,installationId:string) {
    const owner=this.alertAllowed(session,installationId),now=this.now();
    if(!owner||this.alertRegistering||this.alertChallenge&&this.alertChallenge.expires>now||now-this.lastAlertChallenge<RETRY_MS)return null;
    this.lastAlertChallenge=now;
    if(!await this.ports.sessionIsCurrent(session)||this.alertAllowed(session,installationId)!==owner)return null;
    const expires=Math.min(session.expires,now+CHALLENGE_TTL);
    if(expires<=this.now())return null;
    const c={session:{...session},installationId,challengeId:randomUUID(),challenge:randomBytes(32).toString("base64url"),expires};
    this.alertChallenge=c;
    return {challengeId:c.challengeId,challenge:c.challenge,expiresAt:new Date(expires).toISOString()};
  }

  async registerOrdinarySandboxAlert(session:NativeSession,input:Enroll) {
    const candidate={...input};
    const owner=this.alertAllowed(session,candidate.installationId),c=this.alertChallenge;
    if(!owner||this.alertRegistering||!c||!same(c.session,session)||c.installationId!==candidate.installationId||
       c.challengeId!==candidate.challengeId||c.expires<=this.now())return false;
    this.alertChallenge=undefined;
    const spki=decode(candidate.publicKeySpki,160),sig=decode(candidate.signature,100);
    if(!spki||!sig||!TOKEN.test(candidate.token)||timingSafeEqual(owner.voipDigest,createHash("sha256").update(candidate.token).digest()))return false;
    if(createHash("sha256").update(spki).digest("hex")!==this.env.OYI_VOIP_SANDBOX_INSTALLATION_SPKI_SHA256)return false;
    try{
      const key=createPublicKey({key:spki,type:"spki",format:"der"});
      if(key.asymmetricKeyType!=="ec"||key.asymmetricKeyDetails?.namedCurve!=="prime256v1"||
         !Buffer.from(key.export({type:"spki",format:"der"})).equals(spki))return false;
      const transcript=["oyi-native-apns-alert-register-v1",c.challengeId,c.challenge,c.installationId,
        "com.ochiga.oyios","sandbox",candidate.token].join("\n");
      if(!verify("sha256",Buffer.from(transcript,"utf8"),{key,dsaEncoding:"der"},sig))return false;
    }catch{return false;}
    this.alertRegistering=true;
    try{
      if(!await this.ports.sessionIsCurrent(session)||this.alertAllowed(session,c.installationId)!==owner||this.now()>=c.expires)return false;
      this.alert={owner,token:candidate.token};
      return true;
    }finally{this.alertRegistering=false;}
  }

  // Trusted sender only. Revalidate using the same short generation as the
  // exact native handoff. Never expose raw token to JSON, queue, or log sink.
  async ordinarySandboxAlertBinding(proof:NativeInstallation){
    const bound=this.alert;
    if(!bound||!await this.verifyRegistered(proof)||this.alert!==bound||
      this.alertAllowed(bound.owner.session,proof.installationId)!==bound.owner||
      !same(bound.owner.session,{...bound.owner.session,actorId:proof.actorId,sessionId:proof.sessionId}))return null;
    return {kind:"ordinary_apns_alert" as const,topic:"com.ochiga.oyios" as const,environment:"sandbox" as const,
      actorId:proof.actorId,installationId:proof.installationId,activeUntil:bound.owner.session.expires};
  }

  registeredUntil(){
    const v=this.verified;
    return v && this.gate(v.session,v.proof.installationId) ? v.session.expires : null;
  }

  // Inject this into the existing rendezvous port; fresh session checks happen
  // both when issuing a wake and when attempting native answer redemption.
  async verifyRegistered(proof:NativeInstallation) {
    const v=this.verified;
    return !!v && proof.sandbox===true && v.proof.actorId===proof.actorId &&
      v.proof.sessionId===proof.sessionId && v.proof.installationId===proof.installationId &&
      !!this.gate(v.session,proof.installationId) && await this.ports.sessionIsCurrent(v.session) &&
      this.verified===v && !!this.gate(v.session,proof.installationId);
  }

  // Trusted auth generation revocation (never exposed as a token-only endpoint).
  revoke(session:NativeSession) {
    if(this.challenge && same(this.challenge.session,session)) this.challenge=undefined;
    if(this.alertChallenge&&same(this.alertChallenge.session,session))this.alertChallenge=undefined;
    if(this.alert&&same(this.alert.owner.session,session))this.alert=undefined;
    if(this.verified && same(this.verified.session,session)){
      this.ports.rendezvous.remove(this.verified.proof);
      this.verified=undefined;
    }
    this.generation++; // Fail closed for a concurrent enrollment.
  }
}
