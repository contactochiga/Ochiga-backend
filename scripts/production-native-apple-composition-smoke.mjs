import assert from "node:assert/strict";
import {createProductionNativeAppleComposition as factory} from "../dist/services/internalCalls/productionNativeAppleComposition.js";
const id=n=>"01234567-0000-4000-a000-"+String(n).padStart(12,"0");
const session={actorId:id(1),sessionId:id(2),expiresAt:Date.now()+60000};
const input={installationId:id(3),challengeId:id(4),keyId:"A".repeat(44),assertion:Buffer.alloc(64,1).toString("base64"),voipToken:"ab".repeat(32)};
const nonce="X".repeat(43),teamIdentifier="ABCDEFGHIJ";
const row={nonce,expires_at:new Date(Date.now()+45000).toISOString(),key_id:input.keyId,key_spki:"fixture",assertion_counter:1};
let current=true,claimed=false,calls=0;
const options={env:{OYI_PRODUCTION_NATIVE_VOICE_ENROLLMENT:"true"},teamIdentifier,currentSession:async()=>session,
  sessionIsCurrent:async()=>current,
  registry:{load:async()=>row,consumeVerifiedAssertion:async()=>{if(claimed)return null;claimed=true;return id(5);}},
  apple:{verifyAssertion(args){
    calls++;
    assert.equal(args.bundleIdentifier,"com.ochiga.oyios");
    assert.equal(args.teamIdentifier,teamIdentifier);
    assert.equal(args.signCount,1);
    assert.deepEqual(args.payload.split("\n"),["oyi-production-voip-register-v1","com.ochiga.oyios","production",
      input.challengeId,nonce,session.actorId,session.sessionId,input.installationId,input.keyId,input.voipToken]);
    return {signCount:2};
  }}};
assert.equal(await factory({...options,env:{}})(input),false);
assert.equal(await factory({...options,currentSession:async()=>null})(input),false);
assert.equal(calls,0);
assert.equal(await factory({...options,apple:{verifyAssertion(){return {signCount:1};}}})(input),false);
assert.equal(await factory({...options,apple:{verifyAssertion(){current=false;return {signCount:2};}}})(input),false);
current=true;
assert.deepEqual((await Promise.all([factory(options)(input),factory(options)(input)])).sort(),[false,true]);
assert.equal(calls,2);
console.log("Unmounted App Attest composition: exact transcript, verified counter, default off and revocation passed.");
