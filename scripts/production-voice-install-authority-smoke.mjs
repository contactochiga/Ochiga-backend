import assert from "node:assert/strict";
import {createHash,generateKeyPairSync,sign} from "node:crypto";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {PGlite}=await import(process.env.PGLITE_MODULE||"@electric-sql/pglite");
const db=new PGlite();
const {ProductionVoiceInstallAuthority,productionVoiceInstallTranscript}=require("../dist/services/internalCalls/productionVoiceInstallAuthority.js");
const id=n=>"919a0000-0000-4000-8000-"+String(n).padStart(12,"0");
const [estate,home,actor,staff,thread,other,otherEstate,otherHome,install1,install2,install3]=[1,2,3,4,5,6,7,8,9,10,11].map(id);
const sha=s=>createHash("sha256").update(s).digest("hex");
const env={NODE_ENV:"production",OYI_VERIFIED_THREAD_VOICE_ENABLED:"true",OYI_VERIFIED_THREAD_VOICE_TOPOLOGY:"single-instance",OYI_INTERNAL_CALL_PILOT_ENABLED:"false",
 OYI_VERIFIED_THREAD_VOICE_DEVICE_CANARY:[thread,estate,home,staff,actor,new Date(Date.now()+60000).toISOString()].join(",")};
const opts={actorId:actor,estateId:estate,homeId:home,installationId:install1,surface:"consumer",expires:Date.now()+3600000};
const keys=()=>generateKeyPairSync("ec",{namedCurve:"prime256v1"});
const firstKeys=keys(),secondKeys=keys();
const params={start_production_voice_session:["p","expires"],issue_production_voice_challenge:["p","c","n"],consume_production_voice_challenge:["p","c","n"],finalize_production_voice_install:["p","c","k","t","att"],verify_production_voice_install:["p","k","t"],revoke_production_voice_session:["p"]};
let login=true,auth=true,attest=true,attestOverride=null,rpcs=0;
const rpc=async(name,args)=>{
 assert.ok(params[name]);rpcs++;
 try{
 const {rows}=await db.query("select public."+name+"("+params[name].map((_,i)=>"$"+(i+1)).join(",")+") result",params[name].map(k=>k==="p"?JSON.stringify(args[k]):args[k]));
 const result=rows[0].result;
 return {data:result instanceof Date?result.toISOString():result,error:null};
 }catch(error){return {data:null,error};}
};
const ports={rpc,freshLoginIsCurrent:async()=>login,sessionIsCurrent:async()=>auth,verifyAppAttest:async input=>{
 if(attestOverride)return attestOverride(input);
 return attest?{verified:true,transcriptDigest:input.transcriptDigest,publicKeyDigest:input.publicKeyDigest,installationId:input.session.installationId,attestedKeyDigest:sha(input.session.installationId)}:null;
}};
const server=new ProductionVoiceInstallAuthority(env,ports);
const encode=(session,c,key,token="ab".repeat(32))=>{
 const transcript=productionVoiceInstallTranscript(session,c.challengeId,c.challenge,sha(token));
 return {challengeId:c.challengeId,challenge:c.challenge,publicKeySpki:key.publicKey.export({type:"spki",format:"der"}).toString("base64url"),
 signature:sign("sha256",Buffer.from(transcript),{key:key.privateKey,dsaEncoding:"der"}).toString("base64url"),token,attestation:{fixture:true}};
};
try{
 await db.exec(`create role anon;create role authenticated;create role service_role;
 create table users(id uuid primary key,account_status text);create table homes(id uuid primary key,estate_id uuid);
 create table estate_memberships(user_id uuid,estate_id uuid,role text,status text,permissions jsonb,unique(user_id,estate_id));
 create table home_memberships(user_id uuid,home_id uuid,role text,status text,permissions jsonb,unique(user_id,home_id));`);
 await db.query("insert into users values($1,'active'),($2,'active'),($3,'active')",[actor,staff,other]);
 await db.query("insert into homes values($1,$2),($3,$4)",[home,estate,otherHome,otherEstate]);
 await db.query("insert into estate_memberships values($1,$3,'resident','active','{}'),($2,$3,'maintenance_operator','active','{}'),($4,$5,'resident','active','{}')",[actor,staff,estate,other,otherEstate]);
 await db.query("insert into home_memberships values($1,$2,'resident','active','{}'),($3,$4,'resident','active','{}')",[actor,home,other,otherHome]);
 await db.exec(readFileSync(new URL("../supabase/migrations/20261222130000_production_voice_install_authority.sql",import.meta.url),"utf8"));
 await db.exec("set role anon");await assert.rejects(db.query("select * from public.production_voice_sessions"));await assert.rejects(db.query("select public.revoke_production_voice_session('{}'::jsonb)"));
 await db.exec("reset role;set role service_role");
 assert.equal(await server.startAfterTrustedLogin(opts),null);assert.equal(rpcs,0);
 env.OYI_PRODUCTION_VOICE_INSTALL_AUTHORITY_ENABLED="true";
 login=false;assert.equal(await server.startAfterTrustedLogin(opts),null);login=true;
 for(const patch of [{actorId:other},{estateId:otherEstate},{homeId:otherHome},{surface:"facility"}])assert.equal(await server.startAfterTrustedLogin({...opts,...patch}),null);
 const s=await server.startAfterTrustedLogin(opts);assert.ok(s);
 const s2=await server.startAfterTrustedLogin({...opts,installationId:install2});assert.ok(s2);assert.notEqual(s.sessionId,s2.sessionId);
 assert.equal(await server.startAfterTrustedLogin(opts),null,"active generation not replaced");
 assert.equal(await server.issue({...s,actorId:other}),null);
 const c=await server.issue(s);assert.ok(c);
 assert.equal(await server.issue(s),null,"rate limited");
 const enrollment=encode(s,c,firstKeys);
 assert.equal(await server.register(s2,enrollment),null,"other installation cannot consume");
 const results=await Promise.all([server.register(s,enrollment),new ProductionVoiceInstallAuthority(env,ports).register(s,enrollment)]);
 const proof=results.find(Boolean);assert.ok(proof);assert.equal(results.filter(Boolean).length,1,"atomic replay");
 assert.equal(await server.verifyRegistration(s,proof),true);
 assert.equal(await server.verifyRegistration(s2,proof),false);
 assert.equal(await server.verifyRegistration({...s,homeId:otherHome},proof),false);assert.equal(await server.verifyRegistration({...s,expires:s.expires+1000},proof),false);
 const c2=await server.issue(s2);assert.ok(c2);
 const p2=await server.register(s2,encode(s2,c2,secondKeys,"cd".repeat(32)));assert.ok(p2);assert.equal(await server.verifyRegistration(s2,p2),true);
 // Invalid signature and unavailable attestation each consume the attempt.
 await db.exec("reset role");await db.query("update production_voice_install_challenges set issued_at=issued_at-interval '3 seconds',expires_at=expires_at-interval '3 seconds' where session_id=$1",[s2.sessionId]);await db.exec("set role service_role");
 const cBad=await server.issue(s2);const signed=encode(s2,cBad,secondKeys,"ee".repeat(32));
 assert.equal(await server.register(s2,{...signed,token:"ff".repeat(32)}),null);assert.equal(await server.register(s2,signed),null);
 assert.equal(await server.verifyRegistration(s2,p2),true);
 await db.exec("reset role");await db.query("update production_voice_install_challenges set issued_at=issued_at-interval '3 seconds',expires_at=expires_at-interval '3 seconds' where session_id=$1",[s2.sessionId]);await db.exec("set role service_role");
 const cDuplicate=await server.issue(s2);assert.equal(await server.register(s2,encode(s2,cDuplicate,secondKeys,"ab".repeat(32))),null);
 assert.equal(await server.verifyRegistration(s2,p2),true);
 await db.exec("reset role");await db.query("update production_voice_install_challenges set issued_at=issued_at-interval '3 seconds',expires_at=expires_at-interval '3 seconds' where session_id=$1",[s.sessionId]);await db.exec("set role service_role");
 const c3=await server.issue(s);assert.ok(c3);const good=encode(s,c3,firstKeys,"ef".repeat(32));
 attest=false;assert.equal(await server.register(s,good),null);attest=true;assert.equal(await server.register(s,good),null);
 // Revocation works regardless of flag or membership, and fences pending proof.
 await db.exec("reset role");await db.query("update home_memberships set status='inactive' where user_id=$1",[actor]);await db.exec("set role service_role");
 assert.equal(await server.verifyRegistration(s,proof),false);
 assert.equal(await server.issue(s),null);
 env.OYI_PRODUCTION_VOICE_INSTALL_AUTHORITY_ENABLED="false";assert.equal(await server.revoke(s),true);
 env.OYI_PRODUCTION_VOICE_INSTALL_AUTHORITY_ENABLED="true";
 await db.exec("reset role");await db.query("update home_memberships set status='active' where user_id=$1",[actor]);await db.exec("set role service_role");
 assert.equal(await server.verifyRegistration(s,proof),false);
 assert.equal(await server.verifyRegistration(s2,p2),true);
 const replacement=await server.startAfterTrustedLogin(opts);assert.ok(replacement);
 const c4=await server.issue(replacement);assert.ok(c4);
 assert.equal(await server.register(replacement,encode(replacement,c4,secondKeys,"fe".repeat(32))),null,"device key cannot be replaced");
 await db.exec("reset role");await db.query("update production_voice_install_challenges set issued_at=issued_at-interval '3 seconds',expires_at=expires_at-interval '3 seconds' where session_id=$1",[replacement.sessionId]);await db.exec("set role service_role");
 const c5=await server.issue(replacement);assert.ok(c5);
 const rp=await server.register(replacement,encode(replacement,c5,firstKeys,"fe".repeat(32)));assert.ok(rp);
 assert.equal(await server.verifyRegistration(replacement,rp),true);
 assert.equal(await server.verifyRegistration(s,proof),false);
 auth=false;assert.equal(await server.verifyRegistration(replacement,rp),false);auth=true;
 // A logout while attestation is pending invalidates the registration.
 const fac=await server.startAfterTrustedLogin({...opts,actorId:staff,installationId:install3,surface:"facility"});assert.ok(fac);
 const fc=await server.issue(fac);assert.ok(fc);
 attestOverride=async input=>{await server.revoke(fac);return {verified:true,transcriptDigest:input.transcriptDigest,publicKeyDigest:input.publicKeyDigest,installationId:input.session.installationId,attestedKeyDigest:sha(input.session.installationId)};};
 assert.equal(await server.register(fac,encode(fac,fc,keys(),"12".repeat(32))),null);
 await db.exec("reset role");const persisted=await db.query("select token_digest,key_digest from production_voice_installations");
 assert.ok(persisted.rows.every(r=>/^[a-f0-9]{64}$/.test(r.token_digest)&&/^[a-f0-9]{64}$/.test(r.key_digest)));
 assert.equal(persisted.rows.length,2);
 console.log("Durable install authority: real SQL role grants, two installs, exact scope, P-256, required attestation, one-use proof, revocations, replacement key pinning, no raw token stored.");
}finally{await db.close();}
