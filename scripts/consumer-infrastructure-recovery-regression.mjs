import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const jwt = require("jsonwebtoken");
const {supabaseAdmin}=require("../dist/supabase/supabaseClient.js");
const signal=require("../dist/realtime/emitSignal.js");
const {requireAuth}=require("../dist/middleware/auth.js");
const {emitAuditEvent}=require("../dist/core/foundation/audit.js");
const {DeviceRuntimeStateService}=require("../dist/services/deviceRuntimeStateService.js");
assert.ok(process.env.APP_JWT_SECRET);
const token=jwt.sign({id:"fixture-user",role:"resident"},process.env.APP_JWT_SECRET,{expiresIn:300});
let mode="outage", signals=0;
const originalFrom=supabaseAdmin.from, originalSignal=signal.emitSignalSafely;
const originalWarn=console.warn;
const warnings=[];
console.warn=(...args)=>warnings.push(args);
signal.emitSignalSafely=()=>{signals++};
supabaseAdmin.from=function(table){
  return {
    select(){return this},eq(){return this},
    async maybeSingle(){
      if(table==="users"){
        if(mode==="outage")return {error:{message:"<html>522</html>"}};
        if(mode==="missing")return {data:null};
        return {data:{id:"fixture-user",role:"resident",home_id:"home-1",estate_id:"estate-1",permission_scopes:[]}};
      }
      assert.equal(table,"home_memberships");
      return mode==="membership-outage"?{error:{message:"timeout"}}:{data:{status:"active",permissions:{}}};
    },
    async insert(){
      assert.equal(table,"audit_events");
      if(mode==="throw")throw new Error("<html>522</html>");
      return mode==="audit-failure"?{error:{message:"<html>522</html>",code:"522"}}:{error:null};
    }
  };
};
async function request(bearer=token,home="home-1"){
  const req={headers:{authorization:"Bearer "+bearer,"x-oyi-home-id":home},method:"GET",query:{},path:"/fixture",socket:{}};
  const result={status:200,next:0,headers:{}};
  const res={status(v){result.status=v;return this},json(v){result.body=v;return this},setHeader(k,v){result.headers[k]=v;return this}};
  await requireAuth(req,res,()=>{result.next++});
  return result;
}
try{
  let r=await request();assert.equal(r.status,503);assert.equal(r.next,0);assert.equal(r.body.code,"AUTH_DEPENDENCY_UNAVAILABLE");
  mode="membership-outage";r=await request();assert.equal(r.status,503);assert.equal(r.next,0);
  mode="missing";r=await request();assert.equal(r.status,401);assert.equal(r.next,0);
  mode="success";r=await request();assert.equal(r.next,1);
  r=await request(token,"other-home");assert.equal(r.status,403);assert.equal(r.next,0);
  r=await request("invalid");assert.equal(r.status,401);assert.equal(r.next,0);
  await new Promise(resolve=>setImmediate(resolve));
  const before=signals;
  const event={actorId:"fixture-user",actorRole:"resident",action:"fixture.audit",resourceType:"route",resourceId:"fixture"};
  mode="audit-failure";await emitAuditEvent(event);assert.equal(signals,before);
  mode="throw";await emitAuditEvent(event);assert.equal(signals,before);
  assert.doesNotMatch(JSON.stringify(warnings),/<html>/);
  mode="success";await emitAuditEvent(event);assert.equal(signals,before+1);
}finally{console.warn=originalWarn;supabaseAdmin.from=originalFrom;signal.emitSignalSafely=originalSignal;}
let now=1000000, failing=true, writes=0;
const runtime=new DeviceRuntimeStateService({now:()=>now,persistSnapshot:async()=>{writes++;if(failing)throw new Error("fixture outage")},broadcast:()=>{},emitSignal:async()=>{}});
for(const delay of [15000,30000,60000,120000,240000,240000]){
  await assert.rejects(runtime.persist({}));
  assert.equal(runtime.persistenceBackoffUntil,now+delay);
  now+=delay;
}
now-=1;
runtime.refreshActiveEntries();
assert.equal(writes,6);
now+=1;failing=false;await runtime.persist({});
assert.equal(runtime.persistenceFailureStreak,0);
assert.equal(runtime.persistenceBackoffUntil,0);
console.log("PASS authentication authority outage, audit truth and bounded persistence recovery");
