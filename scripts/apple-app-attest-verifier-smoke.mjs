import assert from "node:assert/strict";
import {createHash,generateKeyPairSync,sign,X509Certificate} from "node:crypto";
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
 create table home_memberships(user_id uuid,home_id uuid,role text,status text,permissions jsonb);`);
 await db.query("insert into users(id,account_status) values($1,'active')",[actor]);
 await db.query("insert into homes values($1,$2)",[home,estate]);
 await db.query("insert into estate_memberships values($1,$2,'resident','active','{}')",[actor,estate]);
 await db.query("insert into home_memberships values($1,$2,'resident','active','{}')",[actor,home]);
 for(const name of ["20261222130000_production_voice_install_authority.sql","20261222132000_production_voice_app_attest_keys.sql"])await db.exec(readFileSync(new URL("../supabase/migrations/"+name,import.meta.url),"utf8"));
 await db.exec("set role authenticated");await assert.rejects(db.query("select * from production_voice_app_attest_keys"));await assert.rejects(db.query("select public.read_production_voice_attest_key('{}','x')"));
 await db.exec("reset role;set role service_role");
 const params={start_production_voice_session:["p","expires"],revoke_production_voice_session:["p"],read_production_voice_attest_key:["p","app"],store_production_voice_attest_key:["p","app","k","spki","r"],advance_production_voice_attest_counter:["p","app","k","prior","next_counter"]};
 const rpc=async(name,args)=>{try{assert.ok(params[name]);const r=await db.query("select public."+name+"("+params[name].map((_,i)=>"$"+(i+1)).join(",")+") result",params[name].map(k=>k==="p"?JSON.stringify(args[k]):args[k]));return {data:r.rows[0].result,error:null};}catch(error){return {data:null,error};}};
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
