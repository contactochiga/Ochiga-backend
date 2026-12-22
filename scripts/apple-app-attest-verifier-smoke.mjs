import assert from "node:assert/strict";
import {createHash,randomBytes,generateKeyPairSync,sign,X509Certificate,createDecipheriv,verify} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {verifyAppleAppAttestation,verifyAppleAppAssertion,appleAppAttestRegistrationClientHash}=require("../dist/services/internalCalls/appleAppAttestVerifier.js");
const sha=x=>createHash("sha256").update(x).digest();
const dir=mkdtempSync(join(tmpdir(),"oyi-attest-fixture-"));
const openssl=(args)=>execFileSync("openssl",args,{cwd:dir,stdio:["ignore","pipe","pipe"]});
const key=()=>generateKeyPairSync("ec",{namedCurve:"prime256v1"});
const derName=(f)=>new X509Certificate(readFileSync(join(dir,f))).raw;
const header=(m,n)=>n<24?Buffer.from([(m<<5)|n]):n<256?Buffer.from([(m<<5)|24,n]):n<65536?Buffer.from([(m<<5)|25,n>>8,n&255]):Buffer.from([(m<<5)|26,n>>>24,n>>>16&255,n>>>8&255,n&255]);
const enc=v=>{
 if(Buffer.isBuffer(v))return Buffer.concat([header(2,v.length),v]);
 if(typeof v==="string"){const b=Buffer.from(v);return Buffer.concat([header(3,b.length),b]);}
 if(typeof v==="number")return v>=0?header(0,v):header(1,-1-v);
 if(Array.isArray(v))return Buffer.concat([header(4,v.length),...v.map(enc)]);
 if(v instanceof Map)return Buffer.concat([header(5,v.size),...[...v].flatMap(([k,x])=>[enc(k),enc(x)])]);
 throw Error("fixture CBOR");
};
const m=o=>new Map(Object.entries(o));
const appId="ABCDEFGHIJ.com.fixture.oyi";
const challenge=appleAppAttestRegistrationClientHash("12".repeat(32),"34".repeat(32));
const leafKey=key(),j=leafKey.publicKey.export({format:"jwk"}),x=Buffer.from(j.x,"base64url"),y=Buffer.from(j.y,"base64url");
const point=Buffer.concat([Buffer.from([4]),x,y]),keyId=sha(point).toString("base64");
const ext=m({apple_validation_category_01:Buffer.from([4,0,0,0]),apple_bundle_version_01:"100"});
const attestedAuth=Buffer.concat([sha(appId),Buffer.from([0x40]),Buffer.alloc(4),Buffer.from("appattest"),Buffer.alloc(7),Buffer.from([0,32]),sha(point),enc(new Map([[1,2],[3,-7],[-1,1],[-2,x],[-3,y]])),enc(ext)]);
const nonce=sha(Buffer.concat([attestedAuth,challenge]));
function writeKey(name,k){writeFileSync(join(dir,name),k.privateKey.export({format:"pem",type:"pkcs8"}),{mode:0o600});}
try{
 writeKey("root.key",key());writeKey("intermediate.key",key());writeKey("leaf.key",leafKey);
 writeFileSync(join(dir,"ca.cnf"),"basicConstraints=critical,CA:TRUE,pathlen:1\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid\n");
 writeFileSync(join(dir,"leaf.cnf"),"basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid\n1.2.840.113635.100.8.2=DER:3024A1220420"+nonce.toString("hex")+"\n");
 openssl(["req","-new","-x509","-key","root.key","-subj","/CN=Synthetic App Attest Root","-out","root.pem","-days","2","-addext","basicConstraints=critical,CA:TRUE,pathlen:2","-addext","keyUsage=critical,keyCertSign,cRLSign"]);
 openssl(["req","-new","-key","intermediate.key","-subj","/CN=Synthetic Intermediate","-out","intermediate.csr"]);
 openssl(["x509","-req","-in","intermediate.csr","-CA","root.pem","-CAkey","root.key","-set_serial","2","-out","intermediate.pem","-days","2","-extfile","ca.cnf"]);
 openssl(["req","-new","-key","leaf.key","-subj","/CN=Synthetic App Attest Device","-out","leaf.csr"]);
 openssl(["x509","-req","-in","leaf.csr","-CA","intermediate.pem","-CAkey","intermediate.key","-set_serial","3","-out","leaf.pem","-days","2","-extfile","leaf.cnf"]);
 const root=derName("root.pem"),intermediate=derName("intermediate.pem"),leaf=derName("leaf.pem");
 const receipt=Buffer.from("synthetic-receipt-not-apple");
 const object=enc(m({fmt:"apple-appattest",attStmt:m({x5c:[leaf,intermediate],receipt}),authData:attestedAuth}));
 const policy={appId,rootCertificate:root,rootSha256:sha(root).toString("hex"),allowedValidationCategories:[4],allowedBundleVersions:["100"],
 verifyCertificatePath:async input=>{
   assert.deepEqual(input.root,root);assert.deepEqual(input.leaf,leaf);assert.deepEqual(input.intermediates,[intermediate]);
   return openssl(["verify","-trusted","root.pem","-untrusted","intermediate.pem","leaf.pem"]).toString().includes("OK");
 },
 verifyReceipt:async input=>input.receipt.equals(receipt)&&input.appId===appId&&input.keyId===keyId};
 const input={attestation:object,keyId,clientDataHash:challenge};
 const proof=await verifyAppleAppAttestation(input,policy);assert.ok(proof);
 assert.equal(proof.keyDigest,sha(point).toString("hex"));assert.equal(proof.counter,0);
 for(const patch of [{keyId:Buffer.alloc(32).toString("base64")},{clientDataHash:Buffer.alloc(32)},{attestation:Buffer.concat([object,Buffer.from([0])])},{attestation:object.subarray(0,object.length-1)}])
   assert.equal(await verifyAppleAppAttestation({...input,...patch},policy),null);
 for(const patch of [{rootSha256:"00".repeat(32)},{appId:"ABCDEFGHIJ.com.other"},{allowedValidationCategories:[2]},{allowedBundleVersions:["101"]},{verifyCertificatePath:async()=>false},{verifyReceipt:async()=>false}])
   assert.equal(await verifyAppleAppAttestation(input,{...policy,...patch}),null);
 const assertionHash=appleAppAttestRegistrationClientHash("56".repeat(32),"78".repeat(32));
 const auth=Buffer.concat([sha(appId),Buffer.from([0x80]),Buffer.from([0,0,0,1]),enc(ext)]);
 const sig=sign("sha256",Buffer.concat([auth,assertionHash]),leafKey.privateKey);
 const assertion=enc(m({signature:sig,authenticatorData:auth}));
 const assertionInput={assertion,clientDataHash:assertionHash,publicKeySpki:proof.publicKeySpki,previousCounter:0};
 assert.deepEqual(verifyAppleAppAssertion(assertionInput,policy),{counter:1});
 assert.equal(verifyAppleAppAssertion({...assertionInput,previousCounter:1},policy),null);
 assert.equal(verifyAppleAppAssertion({...assertionInput,clientDataHash:challenge},policy),null);
 assert.equal(verifyAppleAppAssertion(assertionInput,{...policy,allowedBundleVersions:["101"]}),null);
 assert.equal(verifyAppleAppAssertion({...assertionInput,publicKeySpki:Buffer.from(key().publicKey.export({type:"spki",format:"der"}))},policy),null);
 // A correctly signed legacy/authData without category/version is still denied
 // by this strict, not-yet-enabled candidate policy.
 const legacy=auth.subarray(0,37);legacy[32]=0;
 const legacySig=sign("sha256",Buffer.concat([legacy,assertionHash]),leafKey.privateKey);
 assert.equal(verifyAppleAppAssertion({...assertionInput,assertion:enc(m({signature:legacySig,authenticatorData:legacy}))},policy),null);
 // Persistent adapter test: real disposable SQL registry + verified synthetic
 // attestation and assertions, not a boolean fake verifier.
 const {PGlite}=await import(process.env.PGLITE_MODULE||"@electric-sql/pglite");
 const db=new PGlite();
 try{
 const id=n=>"a7740000-0000-4000-8000-"+String(n).padStart(12,"0");
 const [actor,estate,home,staff,thread,install,otherInstall,sessionId,secondSessionId,thirdSessionId]=[1,2,3,4,5,6,7,8,9,10].map(id);
 await db.exec(`create role anon;create role authenticated;create role service_role;
 create table users(id uuid primary key,account_status text,password_hash text,role text,permission_scopes text[]);
 create table homes(id uuid primary key,estate_id uuid);
 create table estate_memberships(user_id uuid,estate_id uuid,role text,status text,permissions jsonb);
 create table home_memberships(user_id uuid,home_id uuid,role text,status text,permissions jsonb);
 create table dm_threads(id uuid primary key,estate_id uuid,home_id uuid,user_a_id uuid,user_b_id uuid,kind text,is_archived boolean);
 create table maintenance_requests(id uuid primary key,estate_id uuid,home_id uuid,resident_id uuid,assigned_to text,status text);
 create table maintenance_communication_bindings(request_id uuid,assignment_id uuid,thread_id uuid,estate_id uuid,home_id uuid,resident_id uuid,technician_id uuid,revoked_at timestamptz,opened_at timestamptz);`);
 await db.query("insert into users(id,account_status) values($1,'active'),($2,'active')",[actor,staff]);
 await db.query("insert into homes values($1,$2)",[home,estate]);
 await db.query("insert into estate_memberships values($1,$2,'resident','active','{}')",[actor,estate]);
 await db.query("insert into home_memberships values($1,$2,'resident','active','{}')",[actor,home]);
 for(const name of ["20261222130000_production_voice_install_authority.sql","20261222132000_production_voice_app_attest_keys.sql","20261222133000_production_voice_encrypted_install_material.sql","20261222134000_production_voice_delivery_authority.sql","20261222135000_production_voice_native_permit.sql","20261222140000_production_voice_interactive_generation.sql","20261222141000_production_voice_delivery_lease.sql","20261222142000_production_voice_handoff_seat.sql"])await db.exec(readFileSync(new URL("../supabase/migrations/"+name,import.meta.url),"utf8"));
 await db.exec("set role authenticated");await assert.rejects(db.query("select * from production_voice_app_attest_keys"));await assert.rejects(db.query("select public.read_production_voice_attest_key('{}','x')"));
 await db.exec("reset role;set role service_role");
 const params={read_production_voice_handoff_seat:["sid","i","k","t"],issue_production_voice_delivery_lease:["p","k","spki","r","v"],read_production_voice_renewal:["r","i"],renew_production_voice_delivery_lease:["p","r","n","k","att"],revoke_production_voice_delivery_receipt:["v","i"],production_voice_delivery_lease_current:["p","k"],lookup_leased_production_voice_delivery_seats:["a","e","h","s","preferred"],claim_leased_production_voice_delivery:["p","k","t","c","th","caller","deadline","job","assignment"],start_production_voice_interactive_generation:["g","a","ex"],bind_production_voice_interactive_generation:["g","a","p","ex"],revoke_production_voice_interactive_generation:["g","a"],issue_production_voice_native_permit:["p","i","d","n","k","spki"],read_production_voice_native_permit:["i","d","n","installation"],consume_production_voice_native_permit:["p","i","d","n","k","credential"],read_production_voice_native_credential:["d","installation"],consume_production_voice_native_nonce:["p","i","d","n"],start_production_voice_session:["p","expires"],revoke_production_voice_session:["p"],read_production_voice_attest_key:["p","app"],store_production_voice_attest_key:["p","app","k","spki","r"],advance_production_voice_attest_counter:["p","app","k","prior","next_counter"],current_production_voice_session:["p"],issue_production_voice_challenge:["p","c","n"],consume_production_voice_challenge:["p","c","n"],retain_production_voice_receipt:["p","app","k","r","e"],finalize_production_voice_install_with_token:["p","c","k","t","att","e"],verify_production_voice_install:["p","k","t"],lookup_production_voice_delivery_seats:["a","e","h","s","preferred"],claim_production_voice_delivery:["p","k","t","c","th","caller","deadline","job","assignment"],invalidate_production_voice_delivery_token:["p","k","t"]};
 const rpc=async(name,args)=>{try{assert.ok(params[name]);const r=await db.query("select public."+name+"("+params[name].map((_,i)=>"$"+(i+1)).join(",")+") result",params[name].map(k=>["p","e"].includes(k)&&typeof args[k]==="object"?JSON.stringify(args[k]):args[k]));const result=r.rows[0].result;return {data:result instanceof Date?result.toISOString():result,error:null};}catch(error){return {data:null,error};}};
 const session={actorId:actor,estateId:estate,homeId:home,installationId:install,sessionId,surface:"consumer",expires:Date.now()+3600000};
 const other={...session,installationId:otherInstall,sessionId:secondSessionId};
 const start=async s=>assert.equal((await rpc("start_production_voice_session",{p:s,expires:new Date(s.expires).toISOString()})).data,true);
 await start(session);await start(other);
 const env={NODE_ENV:"production",OYI_PRODUCTION_VOICE_INSTALL_AUTHORITY_ENABLED:"true",OYI_VERIFIED_THREAD_VOICE_ENABLED:"true",OYI_VERIFIED_THREAD_VOICE_TOPOLOGY:"single-instance",OYI_INTERNAL_CALL_PILOT_ENABLED:"false",OYI_VERIFIED_THREAD_VOICE_DEVICE_CANARY:[thread,estate,home,staff,actor,new Date(Date.now()+60000).toISOString()].join(",")};
 const {createProductionVoiceAppleAttestVerifier}=require("../dist/services/internalCalls/productionVoiceAppleAttestAdapter.js");
 const verifier=createProductionVoiceAppleAttestVerifier({env,rpc,policyForSurface:()=>policy});
 const attInput={session,transcriptDigest:"12".repeat(32),publicKeyDigest:"34".repeat(32),attestation:{kind:"attestation",keyId,object:object.toString("base64url")}};
 assert.equal(await verifier(attInput),null);env.OYI_PRODUCTION_VOICE_APP_ATTEST_VERIFIER_ENABLED="true";
 assert.equal(await verifier({...attInput,publicKeyDigest:"00".repeat(32)}),null);
 assert.equal((await verifier(attInput))?.attestedKeyDigest,proof.keyDigest);
 assert.equal(await verifier(attInput),null);
 assert.equal(await verifier({...attInput,session:other}),null,"one Apple key cannot bind another installation");
 const assInput={session,transcriptDigest:"56".repeat(32),publicKeyDigest:"78".repeat(32),attestation:{kind:"assertion",keyId,object:assertion.toString("base64url")}};
 const concurrent=await Promise.all([verifier(assInput),verifier(assInput)]);
 assert.equal(concurrent.filter(Boolean).length,1,"durable counter CAS");
 assert.equal(await verifier(assInput),null);
 assert.equal(await verifier({...assInput,session:{...session,homeId:id(99)}}),null);
 assert.equal((await rpc("revoke_production_voice_session",{p:session})).data,true);
 assert.equal(await verifier(assInput),null);
 const resumed={...session,sessionId:thirdSessionId};await start(resumed);
 const auth2=Buffer.concat([sha(appId),Buffer.from([0x80]),Buffer.from([0,0,0,2]),enc(ext)]);
 const sig2=sign("sha256",Buffer.concat([auth2,assertionHash]),leafKey.privateKey);
 const a2=enc(m({signature:sig2,authenticatorData:auth2}));
 const next={...assInput,session:resumed,attestation:{kind:"assertion",keyId,object:a2.toString("base64url")}};
 assert.equal(await verifier({...assInput,session:resumed}),null,"counter survives logout/login");
 assert.equal((await verifier(next))?.attestedKeyDigest,proof.keyDigest);
 // Actual HTTP route with signed generation, synthetic signed Apple chain,
 // durable receipt/token ciphertext, and exact scope. No live APNs.
 const {createProductionVoiceEnrollmentRouter}=require("../dist/routes/productionVoiceEnrollment.js");
 const {productionVoiceInstallTranscript}=require("../dist/services/internalCalls/productionVoiceInstallAuthority.js");
 const {productionVoiceMaterialAad}=require("../dist/services/internalCalls/productionVoiceMaterialSeal.js");
 const {createOpenSslPathVerifier}=require("../dist/services/internalCalls/appleAppAttestTrust.js");
 const express=require("express"),jwt=require("jsonwebtoken");
 const secret="synthetic-test-login-issuer-not-real";
 const material=Buffer.alloc(32,0x7a);
 const nativeSession={...session,installationId:id(30),sessionId:id(31),expires:Math.floor(Date.now()/1000)*1000+3600_000};
 await start(nativeSession);
 env.OYI_PRODUCTION_VOICE_LOGIN_AUTHORITY_ENABLED="true";
 env.OYI_PRODUCTION_VOICE_MATERIAL_KEY_ID="fixture-key";
 env.OYI_PRODUCTION_VOICE_MATERIAL_KEY_BASE64URL=material.toString("base64url");
 const receiptForHttp=Buffer.from("synthetic signed receipt retained for HTTP fixture");
 const executable=execFileSync("which",["openssl"]).toString().trim();
 const router=createProductionVoiceEnrollmentRouter({env,appJwtKey:secret,rpc,policyFactory:async(s,retain)=>({
   ...policy,verifyCertificatePath:createOpenSslPathVerifier(executable),
   verifyReceipt:async r=>r.receipt.equals(receiptForHttp)&&r.appId===appId&&await retain(r)
 })});
 const http=express().use("/auth/voice/production",router).listen(0,"127.0.0.1");
 await new Promise(r=>http.once("listening",r));
 try{
 const token=jwt.sign({id:actor,oyiSessionPurpose:"interactive_password_login",oyiVoiceSession:nativeSession},secret,{expiresIn:"2h"});
 const legacy=jwt.sign({id:actor,oyiSessionPurpose:"interactive_password_login"},secret,{expiresIn:"2h"});
 const url="http://127.0.0.1:"+http.address().port+"/auth/voice/production/installations/";
 const post=async(action,body={},bearer=token,installation=nativeSession.installationId,headers={})=>{
  const r=await fetch(url+installation+"/"+action,{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+bearer,...headers},body:JSON.stringify(body)});
  return {status:r.status,body:await r.json()};
 };
 assert.equal((await post("challenge")).status,404);
 env.OYI_PRODUCTION_VOICE_ENROLLMENT_HTTP_ENABLED="true";
 assert.equal((await post("challenge",{},legacy)).status,401);assert.equal((await post("challenge",{},token,id(99))).status,401);
 assert.equal((await post("challenge",{},token,nativeSession.installationId,{origin:"https://example.invalid"})).status,401);
 assert.equal((await post("challenge",{},token,nativeSession.installationId,{"x-oyi-home-id":id(99)})).status,401);
 assert.equal((await post("challenge",{actorId:id(99)})).status,400);
 delete env.OYI_PRODUCTION_VOICE_MATERIAL_KEY_BASE64URL;assert.equal((await post("challenge")).status,503);env.OYI_PRODUCTION_VOICE_MATERIAL_KEY_BASE64URL=material.toString("base64url");
 const challengeResult=await post("challenge");assert.equal(challengeResult.status,200,JSON.stringify(challengeResult));
 const c=challengeResult.body,deviceKey=key(),httpAppleKey=key(),deviceSpki=Buffer.from(deviceKey.publicKey.export({type:"spki",format:"der"}));
 const nativeToken="ab".repeat(32),tokenDigest=sha(nativeToken).toString("hex");
 const transcript=productionVoiceInstallTranscript(nativeSession,c.challengeId,c.challenge,tokenDigest);
 const clientDataHash=appleAppAttestRegistrationClientHash(sha(transcript).toString("hex"),sha(deviceSpki).toString("hex"));
 const jj=httpAppleKey.publicKey.export({format:"jwk"}),xx=Buffer.from(jj.x,"base64url"),yy=Buffer.from(jj.y,"base64url"),pp=Buffer.concat([Buffer.from([4]),xx,yy]),kid=sha(pp).toString("base64");
 const aauth=Buffer.concat([sha(appId),Buffer.from([0x40]),Buffer.alloc(4),Buffer.from("appattest"),Buffer.alloc(7),Buffer.from([0,32]),sha(pp),enc(new Map([[1,2],[3,-7],[-1,1],[-2,xx],[-3,yy]])),enc(ext)]);
 const n=sha(Buffer.concat([aauth,clientDataHash]));
 writeKey("http-leaf.key",httpAppleKey);
 writeFileSync(join(dir,"http-leaf.cnf"),"basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid\n1.2.840.113635.100.8.2=DER:3024A1220420"+n.toString("hex")+"\n");
 openssl(["req","-new","-key","http-leaf.key","-subj","/CN=HTTP Fixture Device","-out","http-leaf.csr"]);
 openssl(["x509","-req","-in","http-leaf.csr","-CA","intermediate.pem","-CAkey","intermediate.key","-set_serial","4","-out","http-leaf.pem","-days","2","-extfile","http-leaf.cnf"]);
 const attObj=enc(m({fmt:"apple-appattest",attStmt:m({x5c:[derName("http-leaf.pem"),intermediate],receipt:receiptForHttp}),authData:aauth}));
 const body={challengeId:c.challengeId,challenge:c.challenge,publicKeySpki:deviceSpki.toString("base64url"),signature:sign("sha256",Buffer.from(transcript),deviceKey.privateKey).toString("base64url"),token:nativeToken,attestation:{kind:"attestation",keyId:kid,object:attObj.toString("base64url")}};
 assert.equal((await post("register",{...body,actorId:id(99)})).status,400);
 const two=await Promise.all([post("register",body),post("register",body)]);
 assert.equal(two.filter(r=>r.status===200).length,1,JSON.stringify(two));
 assert.deepEqual(two.find(r=>r.status===200).body,{registered:true,installationId:nativeSession.installationId});
 assert.equal((await post("register",body)).status,409);
 // Verify durable authenticated encryption and exact AAD; no plaintext or
 // decryption endpoint exists. Only synthetic test owner can inspect rows.
 await assert.rejects(db.query("select * from production_voice_encrypted_tokens"));await db.exec("reset role");
 const storedToken=(await db.query("select * from production_voice_encrypted_tokens where installation_id=$1",[nativeSession.installationId])).rows[0];
 const storedReceipt=(await db.query("select * from production_voice_encrypted_receipts where installation_id=$1",[nativeSession.installationId])).rows[0];
 assert.ok(storedToken&&storedReceipt);assert.equal(storedToken.token_digest,tokenDigest);
 assert.ok(!JSON.stringify(storedToken).includes(nativeToken));assert.ok(!JSON.stringify(storedReceipt).includes(receiptForHttp.toString()));
 const open=(purpose,digest,envelope,scope=nativeSession)=>{const d=createDecipheriv("aes-256-gcm",material,Buffer.from(envelope.nonce,"base64url"));d.setAAD(productionVoiceMaterialAad(purpose,scope,digest));d.setAuthTag(Buffer.from(envelope.tag,"base64url"));return Buffer.concat([d.update(Buffer.from(envelope.ciphertext,"base64url")),d.final()]);};
 assert.equal(open("apns-production-token",tokenDigest,storedToken.envelope).toString(),nativeToken);
 assert.deepEqual(open("apple-app-attest-receipt",storedReceipt.receipt_digest,storedReceipt.envelope),receiptForHttp);
 assert.throws(()=>open("apns-production-token",tokenDigest,storedToken.envelope,{...nativeSession,homeId:id(99)}));
 assert.throws(()=>open("apple-app-attest-receipt",tokenDigest,storedToken.envelope));
 await db.exec("set role service_role");
 env.OYI_PRODUCTION_VOICE_ENROLLMENT_HTTP_ENABLED="false";
 assert.equal((await post("revoke",{},token,id(99))).status,401);
 assert.deepEqual((await post("revoke")).body,{revoked:true});
 env.OYI_PRODUCTION_VOICE_ENROLLMENT_HTTP_ENABLED="true";
 assert.notEqual((await post("challenge")).status,200);
 await db.exec("reset role");
 assert.equal((await db.query("select count(*)::int n from production_voice_encrypted_tokens where installation_id=$1",[nativeSession.installationId])).rows[0].n,0);
 assert.equal((await db.query("select count(*)::int n from production_voice_encrypted_receipts where installation_id=$1",[nativeSession.installationId])).rows[0].n,1);
 await db.exec("set role service_role");
 // Same physical installation, authenticated new login. Use a new
 // one-use assertion with the already attested Apple key, no new pairing
 // or receipt; token is sealed to the replacement session only.
 const renewed={...nativeSession,sessionId:id(32),expires:Math.floor(Date.now()/1000)*1000+3600_000};
 await start(renewed);
 const renewedJwt=jwt.sign({id:actor,oyiSessionPurpose:"interactive_password_login",oyiVoiceSession:renewed},secret,{expiresIn:"2h"});
 const fresh=await post("challenge",{},renewedJwt);assert.equal(fresh.status,200);
 const c2=fresh.body,newToken="cd".repeat(32),newDigest=sha(newToken).toString("hex");
 const nextTranscript=productionVoiceInstallTranscript(renewed,c2.challengeId,c2.challenge,newDigest);
 const nextHash=appleAppAttestRegistrationClientHash(sha(nextTranscript).toString("hex"),sha(deviceSpki).toString("hex"));
 const assertionAuth=Buffer.concat([sha(appId),Buffer.from([0x80]),Buffer.from([0,0,0,1]),enc(ext)]);
 const assertionProof=enc(m({signature:sign("sha256",Buffer.concat([assertionAuth,nextHash]),httpAppleKey.privateKey),authenticatorData:assertionAuth}));
 const renewalBody={challengeId:c2.challengeId,challenge:c2.challenge,publicKeySpki:deviceSpki.toString("base64url"),signature:sign("sha256",Buffer.from(nextTranscript),deviceKey.privateKey).toString("base64url"),token:newToken,attestation:{kind:"assertion",keyId:kid,object:assertionProof.toString("base64url")}};
 assert.equal((await post("register",renewalBody,renewedJwt)).status,200);
 assert.notEqual((await post("register",renewalBody,token)).status,200);
 await db.exec("reset role");
 const renewedToken=(await db.query("select * from production_voice_encrypted_tokens where installation_id=$1",[renewed.installationId])).rows[0];
 assert.equal(renewedToken.session_id,renewed.sessionId);assert.equal(open("apns-production-token",newDigest,renewedToken.envelope,renewed).toString(),newToken);
 assert.throws(()=>open("apns-production-token",newDigest,renewedToken.envelope,nativeSession));
 assert.equal((await db.query("select count(*)::int n from production_voice_encrypted_receipts where installation_id=$1",[renewed.installationId])).rows[0].n,1);
 await db.exec("set role service_role");
 // Production-only delivery candidate uses actual encrypted token and SQL
 // authority records. APNs transport and owner ringing/ticket are test ports.
 await db.exec("reset role");
 await db.query("insert into dm_threads values($1,$2,$3,$4,$5,'direct',false)",[thread,estate,home,actor,staff]);
 await db.exec("set role service_role");
 const {ProductionVoiceDelivery,createProductionVoipProviderTokenSigner,productionVoipHttp2}=require("../dist/services/internalCalls/productionVoiceDelivery.js");
 const signerKey=key(),signer=createProductionVoipProviderTokenSigner({teamId:"ABCDEFGHIJ",keyId:"KLMNOPQRST",key:signerKey.privateKey});
 const providerJwt=await signer(),parts=providerJwt.split(".");
 assert.equal(parts.length,3);assert.deepEqual(JSON.parse(Buffer.from(parts[0],"base64url")),{alg:"ES256",kid:"KLMNOPQRST"});
 assert.equal(verify("sha256",Buffer.from(parts.slice(0,2).join(".")),{key:signerKey.publicKey,dsaEncoding:"ieee-p1363"},Buffer.from(parts[2],"base64url")),true);
 assert.equal(await signer(),providerJwt);
 assert.equal(createProductionVoipProviderTokenSigner({teamId:"bad",keyId:"KLMNOPQRST",key:signerKey.privateKey}),null);
 env.OYI_PRODUCTION_VOICE_CONSUMER_APP_ID=appId;
 const scope={actorId:staff,peerId:actor,estateId:estate,homeId:home,threadId:thread,surface:"facility"};
 let ringing=true,authorized=true,ticketCurrent=true,pushStatus=200,providerCalls=0,sends=[],providerCallback=null;
 const grant={threadId:thread,pair:{estateId:estate,homeId:home,facilityActorId:staff,residentActorId:actor}};
 const call=(n,extras={})=>({scope,callId:id(n),deadline:Date.now()+15000,...extras});
 const handoff=Buffer.alloc(32,5).toString("base64url");
 const deliveryPorts={rpc,authorize:async c=>!authorized?null:{...grant,...(c.maintenance?{maintenance:c.maintenance}:{})},verifyRinging:async()=>ringing,
   verifyWakeTicket:async(c,t,h)=>ticketCurrent&&h===handoff,
   providerToken:async()=>{providerCalls++;if(providerCallback)await providerCallback();return "fixture.candidate.signature";},
   send:async(r,signal)=>{assert.equal(signal.aborted,false);sends.push(r);return {status:pushStatus};}};
 const delivery=new ProductionVoiceDelivery(env,deliveryPorts);
 assert.equal(await delivery.preferNative(call(40)),null);assert.equal(providerCalls,0);
 env.OYI_PRODUCTION_VOICE_NATIVE_DELIVERY_ENABLED="true";env.OYI_PRODUCTION_VOICE_DELIVERY_LEASE_ENABLED="true";env.OYI_NATIVE_VOIP_SANDBOX_ENABLED="true";
 const oldRevocationReceipt=randomBytes(32).toString("base64url"),oldRenewal=randomBytes(32).toString("base64url");
 const fixtureLease=await rpc("issue_production_voice_delivery_lease",{p:renewed,k:sha(deviceSpki).toString("hex"),spki:deviceSpki.toString("base64url"),r:sha(oldRenewal).toString("hex"),v:sha(oldRevocationReceipt).toString("hex")});
 assert.ok(fixtureLease.data,fixtureLease.error?.message);

 assert.equal(await delivery.preferNative(call(40)),null);env.OYI_NATIVE_VOIP_SANDBOX_ENABLED="false";
 const directCall=call(40);
 const lookupProbe=await rpc("lookup_leased_production_voice_delivery_seats",{a:actor,e:estate,h:home,s:"consumer",preferred:null});assert.ok(!lookupProbe.error,lookupProbe.error?.message);assert.equal(lookupProbe.data?.length,1);
 const preferred=await delivery.preferNative(directCall);assert.ok(preferred,"native preference unavailable");assert.equal(preferred.installationId,renewed.installationId);assert.equal(preferred.sessionId,renewed.sessionId);
 // Exact current scope/assignment/ticket are checked independently of token.
 assert.equal(await delivery.preferNative({...directCall,scope:{...scope,homeId:id(99)}}),null);
 assert.equal(await delivery.deliver(directCall,{...preferred,sessionId:id(98)},handoff),"not_available");
 assert.equal(await delivery.deliver(directCall,preferred,Buffer.alloc(32,6).toString("base64url")),"not_available");
 assert.equal(sends.length,0);
 assert.equal(await delivery.deliver(directCall,preferred,handoff),"accepted");assert.equal(sends.length,1);
 assert.equal(sends[0].origin,"https://api.push.apple.com");assert.equal(sends[0].headers["apns-topic"],"com.fixture.oyi.voip");
 assert.equal(sends[0].headers[":path"],"/3/device/"+newToken);
 await assert.rejects(productionVoipHttp2("com.fixture.oyi.voip",{...sends[0],origin:"https://api.sandbox.push.apple.com"},new AbortController().signal));
 await assert.rejects(productionVoipHttp2("com.fixture.oyi.voip",{...sends[0],payload:JSON.stringify({...JSON.parse(sends[0].payload),actor:"forbidden"})},new AbortController().signal));
 assert.deepEqual(Object.keys(JSON.parse(sends[0].payload)).sort(),["aps","callId","expiresAt","handoff","v"].sort());
 assert.equal(await delivery.deliver(directCall,preferred,handoff),"not_available");assert.equal(sends.length,1);
 // Device ambiguity doesn't select arbitrary recipient; even a previous
 // preference must still be unique or explicitly pinned by trusted runtime.
 const ambiguous=new ProductionVoiceDelivery(env,{...deliveryPorts,rpc:async(name,args)=>{
  const r=await rpc(name,args);if(name==="lookup_leased_production_voice_delivery_seats"&&!args.preferred&&Array.isArray(r.data))return {...r,data:[...r.data,...r.data]};return r;
 }});
 assert.equal(await ambiguous.preferNative(call(41)),null);
 assert.equal(await ambiguous.deliver(call(41),preferred,handoff),"not_available");
 assert.ok(await ambiguous.preferNative(call(41,{preferredInstallationId:renewed.installationId})));
 ringing=false;assert.equal(await delivery.preferNative(call(42)),null);ringing=true;
 authorized=false;assert.equal(await delivery.preferNative(call(42)),null);authorized=true;
 // Current maintenance assignment is required by the durable claim even
 // after the independent server authority says yes; reassigned/closed deny.
 await db.exec("reset role");await db.query("update dm_threads set kind='maintenance' where id=$1",[thread]);
 const job=id(50),assignment=id(51);
 await db.query("insert into maintenance_requests values($1,$2,$3,$4,$5,'accepted')",[job,estate,home,actor,staff]);
 await db.query("insert into maintenance_communication_bindings values($1,$2,$3,$4,$5,$6,$7,null,now())",[job,assignment,thread,estate,home,actor,staff]);
 await db.exec("set role service_role");
 const maintCall=call(43,{maintenance:{requestId:job,assignmentId:assignment}}),maintSeat=await delivery.preferNative(maintCall);assert.ok(maintSeat);
 assert.equal(await delivery.deliver(maintCall,maintSeat,handoff),"accepted");assert.equal(sends.length,2);
 await db.exec("reset role");await db.query("update maintenance_requests set status='completed' where id=$1",[job]);await db.exec("set role service_role");
 const afterClose=call(44,{maintenance:{requestId:job,assignmentId:assignment}});
 assert.equal(await delivery.deliver(afterClose,maintSeat,handoff),"not_available");
 await db.exec("reset role");await db.query("update dm_threads set kind='direct' where id=$1",[thread]);await db.exec("set role service_role");
 // Provider signing await may outlive ring/authority; no push follows cancellation.
 providerCallback=async()=>{ticketCurrent=false;};
 const cancelled=call(45),cancelSeat=await delivery.preferNative(cancelled);assert.ok(cancelSeat);
 assert.equal(await delivery.deliver(cancelled,cancelSeat,handoff),"not_available");assert.equal(sends.length,2);
 providerCallback=null;ticketCurrent=true;
 // APNs 410 invalidation affects only exact live token digest.
 assert.equal((await rpc("invalidate_production_voice_delivery_token",{p:renewed,k:preferred.keyDigest,t:"00".repeat(32)})).data,false);
 pushStatus=410;
 const gone=call(46),goneSeat=await delivery.preferNative(gone);assert.ok(goneSeat);
 assert.equal(await delivery.deliver(gone,goneSeat,handoff),"unregistered");assert.equal(await delivery.preferNative(call(47)),null);
 // Bridge: use the existing bound device key, no ordinary JWT on native endpoints.
 env.OYI_PRODUCTION_VOICE_NATIVE_PERMIT_ENABLED="true";
 const permitUrl=url.replace(/installations\/$/,"permit");
 const callPermit=async(body,bearer=renewedJwt,path="",extra={origin:"capacitor://localhost"})=>{
   const r=await fetch(permitUrl+path,{method:"POST",headers:{"content-type":"application/json",...(bearer?{authorization:"Bearer "+bearer}:{}),...extra},body:JSON.stringify(body)});
   return {status:r.status,body:await r.json()};
 };
 const nonce=randomBytes(32).toString("base64url"),hint={v:1,installationId:renewed.installationId,nonce,publicKeySpki:deviceSpki.toString("base64url")};
 assert.equal((await callPermit(hint,legacy)).status,401);
 assert.equal((await callPermit({...hint,installationId:id(99)})).status,400);
 assert.equal((await callPermit({...hint,publicKeySpki:Buffer.from(key().publicKey.export({type:"spki",format:"der"})).toString("base64url")})).status,409);
 const permitResult=await callPermit(hint);assert.equal(permitResult.status,200,JSON.stringify(permitResult));
 assert.equal((await callPermit(hint)).status,409);
 const {permitId,permit}=permitResult.body;
 const consumeBody={permitId,permit,installationId:renewed.installationId,nonce,signature:sign("sha256",Buffer.from(["oyi-production-voice-permit-consume-v1",permitId,permit,renewed.installationId,nonce,sha(deviceSpki).toString("hex")].join("\n")),deviceKey.privateKey).toString("base64url")};
 assert.equal((await callPermit({...consumeBody,nonce:randomBytes(32).toString("base64url")},null,"/consume",{})).status,409);
 assert.equal((await callPermit(consumeBody,null,"/consume")).status,400);
 const results=await Promise.all([callPermit(consumeBody,null,"/consume",{}),callPermit(consumeBody,null,"/consume",{})]);assert.equal(results.filter(r=>r.status===200).length,1,JSON.stringify(results));
 const credential=results.find(r=>r.status===200).body.credential;
 assert.equal((await post("challenge",{},renewedJwt)).status,401);
 await new Promise(r=>setTimeout(r,2100));
 const proofNonce=randomBytes(32).toString("base64url");
 const nativeHeaders={authorization:"OyiVoice "+credential,"x-oyi-voice-nonce":proofNonce,"x-oyi-voice-signature":sign("sha256",Buffer.from(["oyi-production-voice-enrollment-request-v1",credential,renewed.installationId,"challenge",proofNonce].join("\n")),deviceKey.privateKey).toString("base64url")};
 const p1=await post("challenge",{},renewedJwt,renewed.installationId,nativeHeaders);
 assert.equal(p1.status,200,JSON.stringify(p1));
 assert.equal((await post("challenge",{},renewedJwt,renewed.installationId,nativeHeaders)).status,401);
 const requestHeaders=(action)=>{const n=randomBytes(32).toString("base64url");return {authorization:"OyiVoice "+credential,"x-oyi-voice-nonce":n,"x-oyi-voice-signature":sign("sha256",Buffer.from(["oyi-production-voice-enrollment-request-v1",credential,renewed.installationId,action,n].join("\n")),deviceKey.privateKey).toString("base64url")};};
 const c3=p1.body,t3=productionVoiceInstallTranscript(renewed,c3.challengeId,c3.challenge,newDigest);
 const a3=Buffer.concat([sha(appId),Buffer.from([0x80]),Buffer.from([0,0,0,2]),enc(ext)]);
 const h3=appleAppAttestRegistrationClientHash(sha(t3).toString("hex"),sha(deviceSpki).toString("hex"));
 env.OYI_PRODUCTION_VOICE_DELIVERY_LEASE_ENABLED="false";
 const b3={challengeId:c3.challengeId,challenge:c3.challenge,publicKeySpki:deviceSpki.toString("base64url"),signature:sign("sha256",Buffer.from(t3),deviceKey.privateKey).toString("base64url"),token:newToken,attestation:{kind:"assertion",keyId:kid,object:enc(m({signature:sign("sha256",Buffer.concat([a3,h3]),httpAppleKey.privateKey),authenticatorData:a3})).toString("base64url")}};
 assert.equal((await post("register",{...b3,publicKeySpki:Buffer.from(key().publicKey.export({type:"spki",format:"der"})).toString("base64url")},renewedJwt,renewed.installationId,requestHeaders("register"))).status,400);
 assert.equal((await post("register",b3,renewedJwt,renewed.installationId,requestHeaders("register"))).status,200);
 // Credential cannot be used against a different installation or ordinary bearer audience.
 assert.equal((await post("challenge",{},renewedJwt,id(99),requestHeaders("challenge"))).status,401);
 assert.equal((await post("challenge",{},credential,renewed.installationId)).status,401);
 const expired=await callPermit(hint);assert.equal(expired.status,200);
 await db.exec("reset role");await db.query("update production_voice_native_permits set expires_at=clock_timestamp()-interval '1 second' where permit_id=$1",[expired.body.permitId]);await db.exec("set role service_role");
 const expBody={permitId:expired.body.permitId,permit:expired.body.permit,installationId:renewed.installationId,nonce,signature:sign("sha256",Buffer.from(["oyi-production-voice-permit-consume-v1",expired.body.permitId,expired.body.permit,renewed.installationId,nonce,sha(deviceSpki).toString("hex")].join("\n")),deviceKey.privateKey).toString("base64url")};
 assert.equal((await callPermit(expBody,null,"/consume",{})).status,409);
 assert.equal((await rpc("revoke_production_voice_session",{p:renewed})).data,true);
 assert.equal((await post("challenge",{},renewedJwt,renewed.installationId,requestHeaders("challenge"))).status,401);
 assert.equal((await callPermit(hint)).status,409);
 env.OYI_PRODUCTION_VOICE_NATIVE_PERMIT_ENABLED="false";
 assert.deepEqual((await post("revoke",{},renewedJwt)).body,{revoked:true});
 env.OYI_PRODUCTION_VOICE_NATIVE_PERMIT_ENABLED="true";env.OYI_PRODUCTION_VOICE_LATE_BIND_ENABLED="true";
 const {createVoiceInteractiveGeneration,revokeVoiceInteractiveGeneration}=require("../dist/services/internalCalls/productionVoiceLoginAuthority.js");
 const interactive=await createVoiceInteractiveGeneration({id:actor,account_status:"active"},env,rpc);assert.ok(interactive);
 const ordinary=jwt.sign({id:actor,oyiSessionPurpose:"interactive_password_login",oyiVoiceInteractiveGeneration:interactive},secret,{expiresIn:"30d"});
 const scopeHeaders={origin:"capacitor://localhost","x-oyi-estate-id":estate,"x-oyi-home-id":home};
 assert.equal((await callPermit(hint,ordinary)).status,401);
 assert.equal((await callPermit(hint,ordinary,"",{...scopeHeaders,"x-oyi-home-id":id(99)})).status,401);
 assert.equal((await callPermit(hint,renewedJwt,"",scopeHeaders)).status,401);
 const late=await callPermit(hint,ordinary,"",scopeHeaders);assert.equal(late.status,200,JSON.stringify(late));
 assert.equal((await callPermit(hint,ordinary,"",scopeHeaders)).status,409);
 // Complete new late-bound native registration; lease must be issued only
 // after exact P256/Apple proof, and old receipt may never revoke new generation.
 env.OYI_PRODUCTION_VOICE_DELIVERY_LEASE_ENABLED="true";
 const lc={permitId:late.body.permitId,permit:late.body.permit,installationId:renewed.installationId,nonce,signature:sign("sha256",Buffer.from(["oyi-production-voice-permit-consume-v1",late.body.permitId,late.body.permit,renewed.installationId,nonce,sha(deviceSpki).toString("hex")].join("\n")),deviceKey.privateKey).toString("base64url")};
 const lcr=await callPermit(lc,null,"/consume",{});assert.equal(lcr.status,200,JSON.stringify(lcr));
 const leaseSession=lcr.body.scope,leaseEnrollmentCredential=lcr.body.credential;
 const leaseHeaders=(action)=>{const n=randomBytes(32).toString("base64url");return {authorization:"OyiVoice "+leaseEnrollmentCredential,"x-oyi-voice-nonce":n,"x-oyi-voice-signature":sign("sha256",Buffer.from(["oyi-production-voice-enrollment-request-v1",leaseEnrollmentCredential,leaseSession.installationId,action,n].join("\n")),deviceKey.privateKey).toString("base64url")};};
 const lch=await post("challenge",{},ordinary,leaseSession.installationId,leaseHeaders("challenge"));assert.equal(lch.status,200,JSON.stringify(lch));
 const c4=lch.body,t4=productionVoiceInstallTranscript(leaseSession,c4.challengeId,c4.challenge,newDigest),a4=Buffer.concat([sha(appId),Buffer.from([0x80]),Buffer.from([0,0,0,3]),enc(ext)]),h4=appleAppAttestRegistrationClientHash(sha(t4).toString("hex"),sha(deviceSpki).toString("hex"));
 const reg4={challengeId:c4.challengeId,challenge:c4.challenge,publicKeySpki:deviceSpki.toString("base64url"),signature:sign("sha256",Buffer.from(t4),deviceKey.privateKey).toString("base64url"),token:newToken,attestation:{kind:"assertion",keyId:kid,object:enc(m({signature:sign("sha256",Buffer.concat([a4,h4]),httpAppleKey.privateKey),authenticatorData:a4})).toString("base64url")}};
 const lreg=await post("register",reg4,ordinary,leaseSession.installationId,leaseHeaders("register"));assert.equal(lreg.status,200,JSON.stringify(lreg));
 const lease=lreg.body.deliveryLease;assert.ok(Date.parse(lease.expiresAt)-Date.now()<=86400000);
 const seatArgs={sid:leaseSession.sessionId,i:leaseSession.installationId,k:sha(deviceSpki).toString("hex"),t:newDigest};
 const seatProof=await rpc("read_production_voice_handoff_seat",seatArgs);assert.deepEqual(seatProof.data,{session:leaseSession,spki:deviceSpki.toString("base64url"),leaseExpires:Date.parse(lease.expiresAt)},seatProof.error?.message);
 assert.equal((await rpc("read_production_voice_handoff_seat",{...seatArgs,i:id(99)})).data,null);
 assert.equal((await rpc("read_production_voice_handoff_seat",{...seatArgs,t:"00".repeat(32)})).data,null);

 assert.equal(await delivery.preferNative(call(49)).then(Boolean),true);
 const leasePost=async(path,body,auth,installation=leaseSession.installationId)=>{const r=await fetch(url+installation+"/lease/"+path,{method:"POST",headers:{"content-type":"application/json",...(auth?{authorization:auth}:{})},body:JSON.stringify(body)});return {status:r.status,body:await r.json()};};
 assert.equal((await leasePost("revoke",{receipt:oldRevocationReceipt},null,id(99))).status,409);
 assert.equal((await leasePost("revoke",{receipt:oldRevocationReceipt})).status,200);
 assert.equal((await leasePost("revoke",{receipt:oldRevocationReceipt})).status,200);
 assert.equal(await delivery.preferNative(call(50)).then(Boolean),true);
 // Expiry denies delivery; native proof can renew only current generation.
 await db.exec("reset role");await db.query("update production_voice_delivery_leases set renewed_at=clock_timestamp()-interval '2 hours',expires_at=clock_timestamp()-interval '1 second' where session_id=$1",[leaseSession.sessionId]);await db.exec("set role service_role");
 assert.equal(await delivery.preferNative(call(51)),null);assert.equal((await rpc("read_production_voice_handoff_seat",seatArgs)).data,null);
 const rn=randomBytes(32).toString("base64url");
 const rt=["oyi-production-voice-delivery-lease-renew-v1",lease.renewalCredential,leaseSession.installationId,leaseSession.actorId,leaseSession.sessionId,leaseSession.estateId,leaseSession.homeId,leaseSession.surface,rn].join("\n");
 const ra=Buffer.concat([sha(appId),Buffer.from([0x80]),Buffer.from([0,0,0,4]),enc(ext)]),rh=appleAppAttestRegistrationClientHash(sha(rt).toString("hex"),sha(deviceSpki).toString("hex"));
 const rb={nonce:rn,signature:sign("sha256",Buffer.from(rt),deviceKey.privateKey).toString("base64url"),attestation:{kind:"assertion",keyId:kid,object:enc(m({signature:sign("sha256",Buffer.concat([ra,rh]),httpAppleKey.privateKey),authenticatorData:ra})).toString("base64url")}};
 const authLease="OyiVoiceLease "+lease.renewalCredential;
 assert.equal((await leasePost("renew",{...rb,nonce:randomBytes(32).toString("base64url")},authLease)).status,409);
 const renew=await leasePost("renew",rb,authLease);assert.equal(renew.status,200,JSON.stringify(renew));assert.notEqual(renew.body.renewalCredential,lease.renewalCredential);
 assert.equal((await leasePost("renew",rb,authLease)).status,409);
 assert.equal(await delivery.preferNative(call(52)).then(Boolean),true);
 env.OYI_PRODUCTION_VOICE_DELIVERY_LEASE_ENABLED="false";assert.equal(await delivery.preferNative(call(54)),null);env.OYI_PRODUCTION_VOICE_DELIVERY_LEASE_ENABLED="true";
 const oldLookup=await rpc("lookup_production_voice_delivery_seats",{a:actor,e:estate,h:home,s:"consumer",preferred:null});assert.ok(oldLookup.error);
 await db.exec("reset role");await db.query("update home_memberships set status='inactive' where user_id=$1",[actor]);await db.query("update home_memberships set status='active' where user_id=$1",[actor]);await db.exec("set role service_role");
 const rn5=randomBytes(32).toString("base64url"),rt5=["oyi-production-voice-delivery-lease-renew-v1",renew.body.renewalCredential,leaseSession.installationId,leaseSession.actorId,leaseSession.sessionId,leaseSession.estateId,leaseSession.homeId,leaseSession.surface,rn5].join("\n");
 const ra5=Buffer.concat([sha(appId),Buffer.from([0x80]),Buffer.from([0,0,0,5]),enc(ext)]),rh5=appleAppAttestRegistrationClientHash(sha(rt5).toString("hex"),sha(deviceSpki).toString("hex"));
 const rb5={nonce:rn5,signature:sign("sha256",Buffer.from(rt5),deviceKey.privateKey).toString("base64url"),attestation:{kind:"assertion",keyId:kid,object:enc(m({signature:sign("sha256",Buffer.concat([ra5,rh5]),httpAppleKey.privateKey),authenticatorData:ra5})).toString("base64url")}};
 assert.equal((await leasePost("renew",rb5,"OyiVoiceLease "+renew.body.renewalCredential)).status,409);
 assert.equal(await delivery.preferNative(call(55)),null);

 assert.equal((await leasePost("revoke",{receipt:lease.revocationReceipt})).status,200);
 assert.equal((await leasePost("revoke",{receipt:lease.revocationReceipt})).status,200);
 assert.equal(await delivery.preferNative(call(53)),null);
 assert.equal((await leasePost("renew",rb,"OyiVoiceLease "+renew.body.renewalCredential)).status,409);
 console.log("Leased delivery HTTP: expiry, rotating Apple proof renewal, old receipt isolation, exact revoke replay, no delivery after logout passed.");

 assert.equal(await revokeVoiceInteractiveGeneration(jwt.verify(ordinary,secret),rpc),true);
 assert.equal((await callPermit(hint,ordinary,"",scopeHeaders)).status,401);
 console.log("Late binding HTTP: ordinary signed-in generation only, exact selected headers, duplicate issuance and revoked session denial passed.");
 env.OYI_PRODUCTION_VOICE_NATIVE_PERMIT_ENABLED="false";env.OYI_PRODUCTION_VOICE_LATE_BIND_ENABLED="false";

 assert.equal(await delivery.preferNative(call(48)),null);
 console.log("Production APNs candidate: exact recipient preference, one durable attempt, scoped stub payload, maintenance close fencing, no stale ticket push, exact 410 invalidation and logout passed.");
 console.log("Production enrollment HTTP: default-off, signed exact session, synthetic Apple proof, atomic SQL encrypted token/receipt, concurrent replay and revocation passed.");
 }finally{await new Promise(r=>http.close(r));}

 }finally{await db.close();}
 // Apple's published April 2026 sample has a 0x40 authenticator flag
 // and signed LE UInt32 extension bytes. Its receipt's input is a 24-byte
 // literal example challenge, not the 32-byte production registration hash.
 // Independently verify real Apple PKIX + CMS/payload without weakening the
 // strict registration hash requirement; supplied files are public fixtures.
 if(process.env.APPLE_PUBLIC_SAMPLE_RECEIPT_PATH){
   const {createAppleReceiptVerifier,createOpenSslPathVerifier,APPLE_APP_ATTEST_ROOT,APPLE_G3_RECEIPT_ROOT,APPLE_G3_RECEIPT_ROOT_SHA256}=require("../dist/services/internalCalls/appleAppAttestTrust.js");
   const executable=execFileSync("which",["openssl"]).toString().trim();
   const actualLeaf=readFileSync(process.env.APPLE_PUBLIC_SAMPLE_LEAF_PATH),actualIntermediate=readFileSync(process.env.APPLE_PUBLIC_SAMPLE_INTERMEDIATE_PATH);
   const actualReceipt=readFileSync(process.env.APPLE_PUBLIC_SAMPLE_RECEIPT_PATH);
   const historicalTime=Date.parse("2026-04-21T18:14:00Z");
   assert.equal(sha(new X509Certificate(APPLE_G3_RECEIPT_ROOT).raw).toString("hex"),APPLE_G3_RECEIPT_ROOT_SHA256);
   assert.equal(await createOpenSslPathVerifier(executable)({leaf:actualLeaf,intermediates:[actualIntermediate],root:APPLE_APP_ATTEST_ROOT,now:historicalTime}),true);
   assert.equal(await createOpenSslPathVerifier(executable)({leaf:actualLeaf,intermediates:[actualIntermediate],root:root,now:historicalTime}),false);
   let retained=0;const receiptVerifier=createAppleReceiptVerifier({opensslPath:executable,retainVerifiedReceipt:async()=>{retained++;return true;}});
   const receiptInput={receipt:actualReceipt,appId:"1234567890.com.example.myapp",keyId:"zgSY9YSD+7TaDXssY6WlOPVS1K3Lmk+pFhlcSWE+ZV0=",publicKeySpki:Buffer.from(new X509Certificate(actualLeaf).publicKey.export({type:"spki",format:"der"})),clientDataHash:Buffer.from("example_server_challenge"),now:historicalTime};
   assert.equal(await receiptVerifier(receiptInput),true);
   assert.equal(retained,1);
   assert.equal(await receiptVerifier({...receiptInput,clientDataHash:Buffer.alloc(32)}),false);
   assert.equal(await receiptVerifier({...receiptInput,appId:"1234567890.com.unrelated"}),false);
   assert.equal(await receiptVerifier({...receiptInput,now:historicalTime+10*60000}),false);
   assert.equal(retained,1);
   console.log("Official public Apple fixture: historical Apple App Attestation chain, G3 CMS receipt, dedicated signer OID and signed payload checks passed.");
 }
 console.log("Apple App Attest candidate: synthetic signed chain, pinned trust, nonce DER, RP ID, key ID, COSE, app category/version, receipt gate, assertion signature and replay denial passed.");
}finally{rmSync(dir,{recursive:true,force:true});}
