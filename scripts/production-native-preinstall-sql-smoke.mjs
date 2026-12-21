import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {nativeProductionPreinstall} from "../dist/services/internalCalls/productionNativePreinstall.js";
const {PGlite}=await import(process.env.PGLITE_MODULE||"@electric-sql/pglite");
const db=new PGlite();
const id=n=>"01234567-0000-4000-a000-"+String(n).padStart(12,"0");
const actor={actorId:id(1),sessionId:id(2),expiresAt:Date.now()+120000};
let user=actor,signed=true,valid=true,challengeCheck;
const key="A".repeat(44),object=Buffer.alloc(32,1).toString("base64"),spki="-----BEGIN PUBLIC KEY-----\n"+"A".repeat(85);
const rpc=async(name,args)=>{
 const load=name==="load_prod_native_voice_preinstall";
 const x=await db.query((load?"select * from public.":"select public.")+name+"("+
   Object.keys(args).map((k,i)=>k+"=>$"+(i+1)).join(",")+")",Object.values(args));
 return {data:load?x.rows:x.rows[0][name],error:null};
};
const env={OYI_PRODUCTION_NATIVE_VOICE_ENROLLMENT:"true"};
const ports={env,rpc,teamIdentifier:"ABCDEFGHIJ",authenticatedSession:async()=>user,sessionIsCurrent:async()=>valid,
 apple:{verifyAttestation({challenge,keyId,bundleIdentifier,allowDevelopmentEnvironment}){
   if(!signed)throw Error("fixture invalid Apple proof");
   assert.equal(Buffer.from(challenge).toString("base64url"),challengeCheck);
   assert.equal(bundleIdentifier,"com.ochiga.oyios");assert.equal(allowDevelopmentEnvironment,false);
   return {environment:"production",keyId,publicKey:spki};
 }}};
try{
 await db.exec("create role anon;create role authenticated;create role service_role;");
 for(const name of ["20261221130000_production_native_voice_registry","20261221131000_production_native_voice_preinstall"])
   await db.exec(readFileSync(new URL("../supabase/migrations/"+name+".sql",import.meta.url),"utf8"));
 await db.exec("set role authenticated");
 await assert.rejects(rpc("issue_prod_native_voice_preinstall",{p_install:id(3),p_actor:actor.actorId,p_session:actor.sessionId,p_id:id(4),p_nonce:"X".repeat(43),p_session_expires:new Date(actor.expiresAt).toISOString()}),/permission denied/);
 await db.exec("reset role;set role service_role");
 await assert.rejects(db.query("select * from public.prod_native_voice_preinstall"),/permission denied/);
 await assert.rejects(db.query("select public.seed_prod_native_voice_install($1,$2,$3,$4,$5,$6)",[id(3),actor.actorId,actor.sessionId,key,spki,new Date(actor.expiresAt).toISOString()]),/permission denied/);
 const service=nativeProductionPreinstall(ports);
 assert.equal(await nativeProductionPreinstall({...ports,env:{}}).issue(id(3)),null);
 user=null;assert.equal(await service.issue(id(3)),null);user=actor;
 const a=await service.issue(id(3));assert.ok(a);challengeCheck=a.nonce;
 assert.equal(await service.issue(id(3)),null,"no replacement while live");
 user={...actor,actorId:id(9)};assert.equal(await service.finish(id(3),a.challengeId,key,object),false);user=actor;
 signed=false;assert.equal(await service.finish(id(3),a.challengeId,key,object),false);signed=true;
 valid=false;assert.equal(await service.finish(id(3),a.challengeId,key,object),false);valid=true;
 assert.deepEqual((await Promise.all([1,2].map(()=>service.finish(id(3),a.challengeId,key,object)))).sort(),[false,true]);
 assert.equal(await service.finish(id(3),a.challengeId,key,object),false);
 await db.exec("reset role");
 assert.equal((await db.query("select count(*)::int n from public.prod_native_voice_installations")).rows[0].n,1);
}finally{await db.close();}
console.log("Production pre-install integration: exact case-bound lease, trusted session, no direct seed, one atomic verified registration passed.");
