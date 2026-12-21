import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {productionNativeVoiceRegistry} from "../dist/services/internalCalls/productionNativeVoiceRegistry.js";
const {PGlite}=await import(process.env.PGLITE_MODULE||"@electric-sql/pglite");
const db=new PGlite();
const id=n=>"01234567-0000-4000-a000-"+String(n).padStart(12,"0");
const s={installationId:id(1),actorId:id(2),sessionId:id(3)},key="A".repeat(44),spki="B".repeat(100);
const serviceCalls=[];
const rpc=async(name,args)=>{
  serviceCalls.push({name,args});
  const select=name==="load_prod_native_voice_challenge"
    ?"select * from public."+name
    :"select public."+name;
  const record=await db.query(select+"("+Object.keys(args).map((k,i)=>k+"=>$"+(i+1)).join(",")+")",Object.values(args));
  return {data:name==="load_prod_native_voice_challenge"?record.rows:record.rows[0][name],error:null};
};
const registry=productionNativeVoiceRegistry(rpc);
try{
 await db.exec("create role anon;create role authenticated;create role service_role;");
 await db.exec(readFileSync(new URL("../supabase/migrations/20261221130000_production_native_voice_registry.sql",import.meta.url),"utf8"));
 await db.exec("set role authenticated");await assert.rejects(registry.issue(s),/permission denied/);
 await db.exec("reset role; set role service_role");
 await assert.rejects(db.query("select * from public.prod_native_voice_installations"),/permission denied/);
 assert.equal(await registry.seedVerifiedInstall(s,key,spki,new Date(Date.now()+1200000).toISOString()),false);
 const expiry=new Date(Date.now()+120000).toISOString();
 assert.equal(await registry.seedVerifiedInstall(s,key,spki,expiry),true);
 assert.equal(await registry.seedVerifiedInstall({...s,actorId:id(4)},key,spki,expiry),false);
 assert.equal(await registry.issue({...s,sessionId:id(5)}),null);
 const challenge=await registry.issue(s);assert.ok(challenge);
 assert.equal(await registry.issue(s),null);
 assert.equal(await registry.load({...s,actorId:id(4)},challenge.id),null);
 const lease=await registry.load(s,challenge.id);assert.equal(lease.key_spki,spki);assert.equal(lease.nonce,challenge.nonce);
 const raw="cd".repeat(32);
 assert.equal(await registry.consumeVerifiedAssertion(s,challenge.id,"X".repeat(43),key,1,raw),null);
 const results=await Promise.all([1,1].map(()=>registry.consumeVerifiedAssertion(s,challenge.id,challenge.nonce,key,1,raw)));
 assert.equal(results.filter(Boolean).length,1);
 assert.equal(await registry.load(s,challenge.id),null);
 const next=await registry.issue(s);
 assert.equal(await registry.consumeVerifiedAssertion(s,next.id,next.nonce,key,1,raw),null);
 assert.equal(await registry.revoke({...s,actorId:id(4)}),false);
 assert.equal(await registry.revoke(s),true);
 assert.equal(await registry.load(s,next.id),null);
 assert.equal(await registry.consumeVerifiedAssertion(s,next.id,next.nonce,key,2,raw),null);
 assert.equal(await registry.issue(s),null);
 assert.ok(!JSON.stringify(serviceCalls).includes(raw),"raw token cannot reach RPC");
}finally{await db.close();}
console.log("Production registry migration and adapter: exact challenge, single claim, monotonic counters, ACL and revoke passed.");
