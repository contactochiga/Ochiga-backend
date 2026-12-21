// Internal contract only. Never mount with a fixture verifier or untrusted actor.
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
type Session={actorId:string;sessionId:string;expiresAt:number};
type Lease={actorId:string;sessionId:string;installationId:string;challengeId:string;expiresAt:number};
type Proof={challengeId:string;installationId:string;keyId:string;assertion:string;voipToken:string};
type Verified={environment:"production";bundleId:"com.ochiga.oyios";counter:number;keyId:string};
type Ports={
  sessionIsCurrent(session:Session):Promise<boolean>;
  // Return only a server-owned challenge bound to the exact actor/session/install.
  lease(session:Session,challengeId:string,installationId:string):Promise<Lease|null>;
  // Verify an assertion against an already verified Apple production App Attest
  // key, challenge nonce, app identity and canonical token-binding transcript.
  verifyAppleAssertion(lease:Lease,proof:Proof):Promise<Verified|null>;
  // One transaction: verify still-current authority and active attested key;
  // consume lease, advance monotonic counter, rotate token generation. Do not
  // transfer active installations across accounts without an explicit revoke.
  compareAndRegister(lease:Lease,proof:Proof,verified:Verified):Promise<boolean>;
};
export async function admitProductionNativeVoice(session:Session,proof:Proof,env:NodeJS.ProcessEnv,ports:Ports,now=Date.now) {
  if(env.OYI_PRODUCTION_NATIVE_VOICE_ENROLLMENT!=="true")return false;
  const s={...session},p={...proof};
  const valid=()=>Number.isSafeInteger(s.expiresAt)&&s.expiresAt>now();
  if(![s.actorId,s.sessionId,p.installationId,p.challengeId].every(id=>UUID.test(id))||!valid()||
     !/^[A-Za-z0-9+/=]{32,128}$/.test(p.keyId)||!/^[A-Za-z0-9+/=]{32,4096}$/.test(p.assertion)||
     !/^(?:[0-9a-f]{2}){16,128}$/.test(p.voipToken))return false;
  try{
    if(!await ports.sessionIsCurrent(s))return false;
    const l=await ports.lease(s,p.challengeId,p.installationId);
    if(!l||l.actorId!==s.actorId||l.sessionId!==s.sessionId||l.challengeId!==p.challengeId||
       l.installationId!==p.installationId||!Number.isSafeInteger(l.expiresAt)||
       l.expiresAt<=now()||l.expiresAt>Math.min(s.expiresAt,now()+60_000))return false;
    const v=await ports.verifyAppleAssertion(l,p);
    if(!v||v.environment!=="production"||v.bundleId!=="com.ochiga.oyios"||v.keyId!==p.keyId||
       !Number.isInteger(v.counter)||v.counter<1||v.counter>0xffffffff||!valid()||l.expiresAt<=now()||
       !await ports.sessionIsCurrent(s)||l.expiresAt<=now()||!valid()||
       env.OYI_PRODUCTION_NATIVE_VOICE_ENROLLMENT!=="true")return false;
    return await ports.compareAndRegister(l,p,v)===true;
  }catch{return false;}
}
