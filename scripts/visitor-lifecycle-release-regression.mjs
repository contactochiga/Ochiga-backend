#!/usr/bin/env node
// Synthetic-only regression. No service credentials, live visitor, or hardware.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
process.env.SUPABASE_URL="http://127.0.0.1:1";
process.env.SUPABASE_SERVICE_ROLE_KEY="isolated-visitor-fixture";
const require=createRequire(import.meta.url);
const db=require("../dist/supabase/supabaseClient.js");
const publisher=require("../dist/intelligence-core/sourceEventPublisher.js");
const notification=require("../dist/services/NotificationService.js");
const estate=randomUUID(),otherEstate=randomUUID(),home=randomUUID(),otherHome=randomUUID(),resident=randomUUID(),otherResident=randomUUID(),guard=randomUUID(),otherGuard=randomUUID();
const actors={
 resident:{id:resident,role:"resident",estate_id:estate,home_id:home,email:"synthetic@example.invalid"},
 otherResident:{id:otherResident,role:"resident",estate_id:estate,home_id:home},
 guard:{id:guard,role:"security_operator",estate_id:estate,home_id:otherHome},
 otherGuard:{id:otherGuard,role:"security_operator",estate_id:otherEstate,home_id:otherHome},
};
const tables={
 visitor_access:[],ochiga_intelligence_events:[],
 homes:[{id:home,estate_id:estate,name:"Fixture Home",block:"B",unit:"120"},{id:otherHome,estate_id:otherEstate,name:"Other",block:"C",unit:"1"}],
 estates:[{id:estate,name:"Fixture Estate"},{id:otherEstate,name:"Other Estate"}],
 estate_memberships:[
  {estate_id:estate,user_id:resident,status:"active",role:"resident"},{estate_id:estate,user_id:otherResident,status:"active",role:"resident"},
  {estate_id:estate,user_id:guard,status:"active",role:"security"}, {estate_id:otherEstate,user_id:otherGuard,status:"active",role:"security"}],
 home_memberships:[{id:randomUUID(),home_id:home,user_id:resident,status:"active",permissions:{}},{id:randomUUID(),home_id:home,user_id:otherResident,status:"active",permissions:{}}],
 users:Object.values(actors),
};
const notifications=[];
let failNotification=false;
notification.notifyUser=async(user,payload)=>{
 notifications.push({user,payload});
 if(failNotification)throw Error("synthetic notification outage");
 return {data:[],error:null};
};
notification.NotificationService.sendToUser=notification.notifyUser;
publisher.publishSourceIntelligenceEvent=async(event,opts)=>{
 const old=tables.ochiga_intelligence_events.find(x=>x.source_event_id===opts.source_event_id);
 if(old)return {ok:true,skipped:true};
 const row={...event,...opts};
 tables.ochiga_intelligence_events.push(row);
 return {ok:true,event:row};
};
function mock(){
 return {from(table){
  if(table==="visitor_analytics")throw Error("Nonexistent production table must never be accessed");
  const rows=tables[table]??(tables[table]=[]);
  let filters=[],cols="*",op=null,values,limit=null;
  const q={select(s="*"){cols=s;return q},eq(k,v){filters.push(r=>r[k]===v);return q},in(k,v){filters.push(r=>v.includes(r[k]));return q},
   gt(k,v){filters.push(r=>r[k]!=null&&r[k]>v);return q},gte(k,v){filters.push(r=>r[k]!=null&&r[k]>=v);return q},lt(k,v){filters.push(r=>r[k]!=null&&r[k]<v);return q},
   is(k,v){filters.push(r=>(r[k]??null)===v);return q},order(){return q},limit(v){limit=v;return q},
   or(s){const values=s.split(",");filters.push(r=>values.some(v=>{const [k,matcher,...value]=v.split(".");return matcher==="eq"&&String(r[k])===value.join(".");}));return q},
   insert(v){op="insert";values=v;return q},update(v){op="update";values=v;return q},upsert(v){op="upsert";values=v;return q},
   execute(){
     let result=rows.filter(r=>filters.every(f=>f(r)));
     if(op==="insert"){
       const entries=Array.isArray(values)?values:[values];
       result=entries.map(r=>({id:r.id||randomUUID(),created_at:new Date().toISOString(),...r}));rows.push(...result);
     }else if(op==="update"){for(const row of result)Object.assign(row,values);}
     else if(op==="upsert"){
       const found=rows.find(r=>r.visitor_access_id===values.visitor_access_id);
       if(found){Object.assign(found,values);result=[found];}
       else{result=[{id:randomUUID(),...values}];rows.push(...result);}
     }
     if(limit!==null)result=result.slice(0,limit);
     return result.map(r=>cols==="*"?{...r}:Object.fromEntries(cols.split(",").filter(k=>k in r).map(k=>[k,r[k]])));
   },
   maybeSingle(){const result=q.execute();return Promise.resolve(result.length>1?{data:null,error:{message:"multiple rows"}}:{data:result[0]||null,error:null})},
   single(){return q.maybeSingle()},
   then(resolve,reject){return Promise.resolve({data:q.execute(),error:null}).then(resolve,reject)},
  };return q;
 }};
}
db.supabaseAdmin=mock();
const userController=require("../dist/controllers/visitorController.js");
const facilityController=require("../dist/controllers/facilityVisitors.controller.js");
const {ConsumerVisitorCreateAdapter}=require("../dist/oyi-core/capabilities/ConsumerVisitorCreateCapability.js");
const {visitorCard}=require("../dist/services/visitorLifecycle.js");
const {restoreCanonicalDisplayMode}=require("../dist/oyi-core/persistence/restoredDisplayMode.js");
const invoke=async(fn,actor,params={},body={},query={},scope)=>{const res={statusCode:200,body:null,status(n){this.statusCode=n;return this},json(v){this.body=v;return this}};await fn({user:actor,params,body,query,headers:{},...(scope?{oisContext:scope}:{})},res);return res;};
const create=(actor,body)=>invoke(userController.createVisitor,actor,{},body);
const verify=(actor,code)=>invoke(facilityController.verifyVisitorCodeFacility,actor,{},{code});
const patch=(actor,id,status)=>invoke(facilityController.updateVisitorStatusFacility,actor,{id},{status});
const info=(actor,id)=>invoke(userController.getVisitorInfo,actor,{id});
const validBody={name:"Synthetic Manual Visitor",phone:"+234800000001",expires_hours:2,navigation_mode:"code"};
// Manual validation, exact owner/home, credential issuance, no fake guest link.
for(const invalid of [{expires_hours:0},{expires_hours:13},{expires_hours:-1},{expires_hours:"NaN"},{phone:"bad"},{navigation_mode:"map"}]){
 const r=await create(actors.resident,{...validBody,...invalid});
 assert.equal(r.statusCode,400);
}
assert.equal(tables.visitor_access.length,0);
failNotification=true;
const manual=await create(actors.resident,validBody);
assert.equal(manual.statusCode,200);assert.ok(manual.body.ok);
failNotification=false;
const pass=manual.body.visitor,id=pass.id,code=manual.body.code;
assert.ok(/^\d{4,12}$/.test(code));assert.equal(pass.access_code,code);
assert.equal(manual.body.link,null);assert.equal(manual.body.qr,null);
assert.equal(pass.estate_id,estate);assert.equal(pass.home_id,home);assert.equal(pass.created_by,resident);
assert.equal((await create(actors.resident,validBody)).statusCode,409);
assert.equal(tables.visitor_access.length,1);
assert.equal((await info(actors.otherResident,id)).statusCode,404);
assert.equal((await invoke(userController.getVisitorInfo,actors.resident,{id},{},{},{estate_id:estate,home_id:otherHome})).statusCode,403);
assert.equal((await invoke(userController.approveVisitor,actors.otherGuard,{id})).statusCode,404);
assert.notEqual((await invoke(userController.markEntry,actors.resident,{id})).statusCode,200);
assert.equal((await info(actors.resident,id)).body.visitor.access_code,code);
assert.equal((await verify(actors.otherGuard,code)).statusCode,404);
assert.equal((await verify(actors.guard,"0000")).statusCode,404);
assert.equal((await patch(actors.guard,id,"entered")).statusCode,409);
assert.equal((await patch(actors.otherGuard,id,"approved")).statusCode,404);
let check=await verify(actors.guard,code);
assert.equal(check.statusCode,200);assert.equal(check.body.valid,true);assert.equal(check.body.visitor.access_code,null);
assert.equal(check.body.visitor.home.unit,"120");assert.equal(check.body.visitor.status,"active");
assert.equal(check.body.check_recorded,true);assert.equal((await verify(actors.guard,code)).statusCode,200);
assert.equal(notifications.filter(n=>n.payload.payload.kind==="visitor_access.verified").length,1);
assert.equal((await patch(actors.guard,id,"approved")).body.visitor.status,"approved");
assert.equal((await patch(actors.guard,id,"approved")).statusCode,200);
assert.equal((await patch(actors.guard,id,"entered")).body.visitor.status,"entered");
assert.equal((await patch(actors.guard,id,"entered")).statusCode,200);
const entryEvents=tables.ochiga_intelligence_events.filter(x=>x.source_event_id===id+":visitor_access.used");
assert.equal(entryEvents.length,1);assert.equal(entryEvents[0].home_id,home);
const entry=entryEvents[0].occurred_at;
assert.ok(Date.parse(entry)>0);
const checked=await info(actors.resident,id);
assert.equal(checked.body.visitor.status,"entered");assert.equal(checked.body.visitor.access_code,null);
assert.equal((await verify(actors.guard,code)).statusCode,404);
tables.visitor_access[0].expires_at=new Date(Date.now()-1000).toISOString();
assert.equal((await patch(actors.guard,id,"exited")).body.visitor.status,"exited");
assert.equal((await patch(actors.guard,id,"exited")).statusCode,200);
assert.equal(tables.ochiga_intelligence_events.find(x=>x.source_event_id===id+":visitor_access.used").occurred_at,entry);
assert.ok(tables.ochiga_intelligence_events.find(x=>x.source_event_id===id+":visitor_access.exited").occurred_at);
assert.equal((await patch(actors.guard,id,"active")).statusCode,409);
assert.equal((await patch(actors.guard,id,"approved")).statusCode,409);
assert.equal((await verify(actors.guard,code)).statusCode,404);
const details=await info(actors.resident,id);
assert.equal(details.body.visitor.access_code,null);
assert.deepEqual(new Set(details.body.timeline.map(x=>x.type)),new Set(["created","verified","approved","entered","exited","expires"]));
assert.equal(details.body.timeline.find(x=>x.type==="entered").at,entry);
const gateTimeline=await invoke(facilityController.getVisitorTimelineFacility,actors.guard,{id});
assert.deepEqual(gateTimeline.body.timeline,details.body.timeline);
for(const state of ["created","verified","approved","entered","exited"])assert.equal(notifications.filter(n=>n.payload.payload.kind==="visitor_access."+state).length,1);
assert.doesNotMatch(JSON.stringify(notifications),new RegExp(code));
assert.doesNotMatch(JSON.stringify(tables.ochiga_intelligence_events),new RegExp(code));
// Actual governed conversational create adapter with exact restrictive authority,
// then confirm via readback, same canonical API, with no bearer credential.
const governedId=randomUUID();
const context={actor:actors.resident,input:{surface:"consumer"},oisContext:{actor_id:resident,home_id:home,estate_id:estate}};
const action={actor_id:resident,target:{object_type:"visitor_access",canonical_id:governedId,label:"Synthetic Chat Visitor",home_id:home,estate_id:estate},requested_operation:"visitor.create",capability_key:"visitors.create.confirmed",requested_state:{name:"Synthetic Chat Visitor",phone:"+234800000002",hours:3},approved_at:new Date().toISOString(),status:"sent"};
const adapter=new ConsumerVisitorCreateAdapter(context);
const exec=await adapter.execute(action);assert.equal(exec.status,"provider_accepted",JSON.stringify(exec));
const verified=await adapter.verify(action,exec);assert.equal(verified.status,"confirmed");
const record=tables.visitor_access.find(row=>row.id===governedId);
assert.equal(record.created_by,resident);assert.equal(record.estate_id,estate);assert.equal(record.home_id,home);
assert.equal(verified.result.visitor_id,governedId);
assert.ok(record.access_code);
assert.doesNotMatch(JSON.stringify(verified),new RegExp(record.access_code));
const card=visitorCard(record);assert.equal(card.type,"visitor_pass");
assert.doesNotMatch(JSON.stringify(card),new RegExp(record.access_code));
assert.equal(restoreCanonicalDisplayMode("assistant",{canonical_response_authoritative:true,presentation_policy:{primary:"detail",allowed_supporting_blocks:["visitor_pass"]}},[card]).display_mode,"detail");
assert.equal((await verify(actors.guard,record.access_code)).statusCode,200);
assert.equal((await patch(actors.guard,governedId,"denied")).body.visitor.status,"denied");
assert.equal((await verify(actors.guard,record.access_code)).statusCode,404);
assert.equal((await patch(actors.guard,governedId,"entered")).statusCode,409);
assert.equal((await patch(actors.guard,governedId,"approved")).statusCode,409);
assert.equal((await patch(actors.guard,governedId,"denied")).statusCode,200);
assert.equal(notifications.filter(n=>n.payload.payload.visitor_id===governedId&&n.payload.payload.kind==="visitor_access.denied").length,1);
// A stale/removed membership cannot use the pass detail or receive updates.
tables.home_memberships[0].status="inactive";
assert.equal((await info(actors.resident,governedId)).statusCode,403);
assert.equal((await create(actors.resident,{...validBody,phone:"+234800000003"})).statusCode,403);
assert.equal((await invoke(facilityController.getVisitorTimelineFacility,actors.otherGuard,{id})).statusCode,404);
console.log("PASS: manual + governed create, authorized gate check + dedupe, approve/entry/exit after expiry, wrong-scope denial, terminal replay, scoped history, non-secret card and notifications.");
process.exit(0);
