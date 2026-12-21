import assert from "node:assert/strict";
import {createHash,generateKeyPairSync,sign} from "node:crypto";
import {StandardVoiceInstallProof} from "../dist/services/internalCalls/standardVoiceInstallProof.js";
import {StandardVoiceNativeRendezvous} from "../dist/services/internalCalls/standardVoiceNativeRendezvous.js";
const id=n=>`01234567-0000-4000-8000-${String(n).padStart(12,"0")}`;
const [threadId,estateId,homeId,facility,resident,sessionId,installationId,callId]=Array.from({length:8},(_,i)=>id(i+1));
let now=Date.now(), valid=true;
const {publicKey,privateKey}=generateKeyPairSync("ec",{namedCurve:"prime256v1"});
const {privateKey:wrong}=generateKeyPairSync("ec",{namedCurve:"prime256v1"});
const spki=publicKey.export({type:"spki",format:"der"});
const token="ab".repeat(32);
const env={NODE_ENV:"production",OYI_NATIVE_VOIP_SANDBOX_ENABLED:"true",OYI_VERIFIED_THREAD_VOICE_ENABLED:"true",OYI_VERIFIED_THREAD_VOICE_TOPOLOGY:"single-instance",
  OYI_VERIFIED_THREAD_VOICE_DEVICE_CANARY:[threadId,estateId,homeId,facility,resident,new Date(now+240_000).toISOString()].join(","),
  OYI_VOIP_SANDBOX_INSTALLATION_ID:installationId,OYI_VOIP_SANDBOX_INSTALLATION_SPKI_SHA256:createHash("sha256").update(spki).digest("hex")};
const session={actorId:resident,sessionId,expires:now+120_000};
const proof={actorId:resident,sessionId,installationId,sandbox:true};
const scope={threadId,estateId,homeId,actorId:facility,peerId:resident,surface:"facility"};
let enrollment;
const rendezvous=new StandardVoiceNativeRendezvous(env,{verifyInstallation:p=>enrollment.verifyRegistered(p),verifyRinging:async()=>true},()=>now);
enrollment=new StandardVoiceInstallProof(env,{sessionIsCurrent:async s=>valid&&s.sessionId===sessionId,rendezvous},()=>now);
const signed=(c,secret=privateKey,signedToken=token)=>({
  installationId,challengeId:c.challengeId,publicKeySpki:spki.toString("base64url"),token,
  signature:sign("sha256",Buffer.from(["oyi-native-voip-register-v1",c.challengeId,c.challenge,installationId,signedToken].join("\n")),secret).toString("base64url")
});
assert.equal(await enrollment.issue({...session,actorId:facility},installationId),null);
assert.equal(await enrollment.issue(session,id(55)),null);
assert.equal(await enrollment.verifyRegistered(proof),false);
const c=await enrollment.issue(session,installationId);
assert.equal(await enrollment.issue(session,installationId),null,"bounded to one active challenge");
assert.equal(await enrollment.register({...session,sessionId:id(99)},signed(c)),null,"challenge bound to current session");
assert.equal(await enrollment.register(session,signed(c,wrong)),null,"pinned signer required");
assert.equal(await enrollment.register(session,signed(c)),null,"bad attempt consumed challenge");
now+=2100;
const c2=await enrollment.issue(session,installationId);
assert.equal(await enrollment.register(session,signed(c2,privateKey,"dc".repeat(32))),null,"proof must bind token bytes");
now+=2100;
const c3=await enrollment.issue(session,installationId);
assert.deepEqual(await enrollment.register(session,signed(c3)),{ok:true,expiresAt:new Date(session.expires).toISOString()});
assert.equal(await enrollment.register(session,signed(c3)),null);
assert.equal(await enrollment.verifyRegistered(proof),true);
assert.equal(await enrollment.issueOrdinarySandboxAlert(session,installationId),null,"off by default");
env.OYI_PRIVATE_MISSED_VOICE_ALERT_ENABLED="true";
const alertToken="cd".repeat(32);
const alertSigned=(challenge,value=alertToken,secret=privateKey)=>({
  installationId,challengeId:challenge.challengeId,publicKeySpki:spki.toString("base64url"),token:value,
  signature:sign("sha256",Buffer.from(["oyi-native-apns-alert-register-v1",challenge.challengeId,challenge.challenge,
    installationId,"com.ochiga.oyios","sandbox",value].join("\n")),secret).toString("base64url")
});
assert.equal(await enrollment.issueOrdinarySandboxAlert(session,id(999)),null);
const alert1=await enrollment.issueOrdinarySandboxAlert(session,installationId);
assert.equal(await enrollment.registerOrdinarySandboxAlert(session,alertSigned(alert1,token)),false,"PushKit token reuse denied");
now+=2100;
const alert2=await enrollment.issueOrdinarySandboxAlert(session,installationId);
assert.equal(await enrollment.registerOrdinarySandboxAlert(session,alertSigned(alert2,alertToken,wrong)),false);
assert.equal(await enrollment.registerOrdinarySandboxAlert(session,alertSigned(alert2)),false,"replay denied");
now+=2100;
const alert3=await enrollment.issueOrdinarySandboxAlert(session,installationId);
assert.equal(await enrollment.registerOrdinarySandboxAlert(session,alertSigned(alert3)),true);
assert.deepEqual(await enrollment.ordinarySandboxAlertBinding(proof),{kind:"ordinary_apns_alert",topic:"com.ochiga.oyios",
  environment:"sandbox",actorId:resident,installationId,activeUntil:session.expires});
assert.equal(await enrollment.ordinarySandboxAlertBinding({...proof,actorId:facility}),null);
const packet=await rendezvous.issue(scope,callId,now+15_000);
assert.equal(packet.payload.callId,callId);
valid=false;
assert.equal(await enrollment.verifyRegistered(proof),false);
assert.equal(await rendezvous.redeemAndAttach(proof,callId,packet.payload.handoff,()=>true),null);
enrollment.revoke(session);
valid=true;
assert.equal(await enrollment.ordinarySandboxAlertBinding(proof),null);
assert.equal(await enrollment.verifyRegistered(proof),false);
now+=2100;
const expired=await enrollment.issue(session,installationId);
now+=60_001;
assert.equal(await enrollment.register(session,signed(expired)),null);
env.OYI_NATIVE_VOIP_SANDBOX_ENABLED="false";
assert.equal(await enrollment.issue(session,installationId),null);
console.log("Pinned P-256 install enrollment passed scope, session, token signature, expiry, replay, revocation and rendezvous fixtures.");
