import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { integratedThreadVoiceEnabled, parseThreadVoiceDeviceCanary } from "./threadVoiceAuthority";

const MAX_MS=10*60_000;
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const SECRET=/^[A-Za-z0-9_-]{43}$/;
const digest=(s:string)=>createHash("sha256").update(s).digest();

type Scope={threadId:string;estateId:string;homeId:string;facilityActorId:string;residentActorId:string;installationId:string};
export type NativePilotSession={actorId:string;sessionId:string;expires:number};
type Voucher={scope:Scope; hash:Buffer; expires:number; consumed:boolean};
type Grant={scope:Scope;session:NativePilotSession;secretHash:Buffer};

type Ports={
  // Explicit tester/operator authorization from a trusted control path.
  approvePilot(scope:Scope):Promise<boolean>;
  // An external operator allowlist must check and atomically consume the exact
  // voucher for this scope, including across a process restart.
  consumeConfiguredVoucher?(scope:Scope,bootstrap:string):Promise<boolean>;
  // Recheck active canonical thread + both current memberships/denials.
  scopeIsCurrent(scope:Scope):Promise<boolean>;
  // Revoke installed registration and pending wake/seat when appropriate.
  onRevoke(session:NativePilotSession):void;
};

/** Unmounted single-process control-plane unit. Not a bearer refresh API. */
export class StandardVoiceNativeGeneration {
  private voucher?:Voucher;
  private grant?:Grant;
  private issuing=false;
  private epoch=0;

  constructor(private readonly env:NodeJS.ProcessEnv,private readonly ports:Ports,private readonly now=Date.now) {}

  private scope() {
    const gate=parseThreadVoiceDeviceCanary(this.env,this.now());
    const install=this.env.OYI_VOIP_SANDBOX_INSTALLATION_ID??"";
    return this.env.OYI_NATIVE_VOIP_SANDBOX_ENABLED==="true" && integratedThreadVoiceEnabled(this.env) &&
      gate && UUID.test(install) ? {...gate,installationId:install} : null;
  }

  private still(s:Scope) {
    const c=this.scope();
    return c && c.threadId===s.threadId && c.estateId===s.estateId && c.homeId===s.homeId && c.facilityActorId===s.facilityActorId &&
      c.residentActorId===s.residentActorId && c.installationId===s.installationId;
  }

  async mintApproved() {
    const scope=this.scope(), now=this.now();
    if(!scope || this.issuing || this.voucher && this.voucher.expires>now || this.grant && this.grant.session.expires>now) return null;
    // Expired grants cannot keep the old install/seat bound for a new pilot.
    if(this.grant) this.revoke();
    const epoch=this.epoch;
    this.issuing=true;
    try{
      if(!await this.ports.approvePilot(scope) || !await this.ports.scopeIsCurrent(scope) ||
         this.epoch!==epoch || !this.still(scope)) return null;
      const expires=Math.min(scope.expires,this.now()+MAX_MS);
      if(expires<=this.now())return null;
      const bootstrap=randomBytes(32).toString("base64url");
      this.voucher={scope,hash:digest(bootstrap),expires,consumed:false};
      return {bootstrap,expiresAt:new Date(expires).toISOString()};
    }finally{this.issuing=false;}
  }

  async exchange(authenticatedActorId:string,installationId:string,bootstrap:string) {
    if(this.ports.consumeConfiguredVoucher) {
      const scope=this.scope();
      if(!scope || this.issuing || this.grant && this.grant.session.expires>this.now() ||
        scope.residentActorId!==authenticatedActorId || scope.installationId!==installationId || !SECRET.test(bootstrap))return null;
      if(this.grant)this.revoke();
      const epoch=this.epoch;
      this.issuing=true;
      try{
        if(!await this.ports.scopeIsCurrent(scope)||this.epoch!==epoch||!this.still(scope)||
          !await this.ports.consumeConfiguredVoucher(scope,bootstrap)||this.epoch!==epoch||!this.still(scope))return null;
        const expires=Math.min(scope.expires,this.now()+MAX_MS);
        if(expires<=this.now())return null;
        const nativeToken=randomBytes(32).toString("base64url");
        const session={actorId:authenticatedActorId,sessionId:randomUUID(),expires};
        this.grant={scope,session,secretHash:digest(nativeToken)};
        return {session:{...session},nativeToken};
      }finally{this.issuing=false;}
    }
    const v=this.voucher;
    if(!v || !this.still(v.scope) || v.consumed || v.expires<=this.now() ||
      v.scope.residentActorId!==authenticatedActorId || v.scope.installationId!==installationId ||
      !SECRET.test(bootstrap) || !timingSafeEqual(v.hash,digest(bootstrap))) return null;
    v.consumed=true;
    const epoch=this.epoch;
    if(!await this.ports.scopeIsCurrent(v.scope) || this.epoch!==epoch || this.voucher!==v ||
       v.expires<=this.now() || !this.still(v.scope)) return null;
    // Independent secret, not deduced from or recoverable with the Oyi JWT.
    const nativeToken=randomBytes(32).toString("base64url");
    const session={actorId:authenticatedActorId,sessionId:randomUUID(),expires:v.expires};
    this.grant={scope:v.scope,session,secretHash:digest(nativeToken)};
    return {session:{...session},nativeToken};
  }

  async authenticate(authenticatedActorId:string, installationId:string, nativeToken:string) {
    const g=this.grant;
    if(!g || !SECRET.test(nativeToken) || authenticatedActorId!==g.session.actorId || installationId!==g.scope.installationId ||
      !timingSafeEqual(g.secretHash,digest(nativeToken)) || !await this.isCurrent(g.session)) return null;
    return this.grant===g ? {...g.session} : null;
  }

  async isCurrent(session:NativePilotSession) {
    const g=this.grant;
    if(!g || !this.still(g.scope) || g.session.actorId!==session.actorId ||
      g.session.sessionId!==session.sessionId || g.session.expires!==session.expires || g.session.expires<=this.now()) return false;
    if(!await this.ports.scopeIsCurrent(g.scope)){ if(this.grant===g)this.revoke(); return false; }
    return this.grant===g && g.session.expires>this.now() && !!this.still(g.scope);
  }

  revokeCurrent(session:NativePilotSession) {
    if(!this.grant||this.grant.session.sessionId!==session.sessionId||
       this.grant.session.actorId!==session.actorId||this.grant.session.expires!==session.expires)return false;
    this.revoke();
    return true;
  }

  revoke() {
    const g=this.grant;
    this.epoch++;
    this.voucher=undefined;
    this.grant=undefined;
    if(g) this.ports.onRevoke({...g.session});
  }
}
