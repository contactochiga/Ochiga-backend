import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {createRequire} from "node:module";
process.env.SUPABASE_URL="http://127.0.0.1:1";
process.env.SUPABASE_SERVICE_ROLE_KEY="isolated-visitor-conversation-fixture";
const require=createRequire(import.meta.url);
const {supabaseAdmin}=require("../dist/supabase/supabaseClient.js");
const actorId=randomUUID(),estate=randomUUID(),home=randomUUID(),otherResident=randomUUID(),otherHome=randomUUID(),visitorId=randomUUID(),olderId=randomUUID(),privateId=randomUUID(),foreignId=randomUUID(),duplicateId=randomUUID();
const actor={id:actorId,role:"resident",estate_id:estate,home_id:home,permissions:["visitors.create","estates.read","homes.read","devices.read"]};
const oisContext={actor_id:actorId,surface:"consumer",role:"resident",permissions:actor.permissions,estate_id:estate,home_id:home,module:"visitors",resolved_at:new Date().toISOString()};
const ts=mins=>new Date(Date.now()-mins*60000).toISOString();
const row=(id,name,created_by,home_id,created_at,status="active")=>({id,visitor_name:name,estate_id:estate,home_id,created_by,resident_id:created_by,created_at,status,purpose:"Synthetic fixture",expires_at:new Date(Date.now()+3600000).toISOString(),access_code:"CREDENTIAL_NEVER_EXPOSE",visitor_phone:"PHONE_NEVER_EXPOSE"});
const db={
 visitor_access:[row(visitorId,"TEST - Flat 120 Visitor",actorId,home,ts(1),"exited"),row(olderId,"Earlier Guest",actorId,home,ts(30)),row(privateId,"Private Same Home Visitor",otherResident,home,ts(0)),row(foreignId,"Foreign Home Visitor",actorId,otherHome,ts(0))],
 home_memberships:[{id:randomUUID(),user_id:actorId,home_id:home,status:"active",permissions:{}}],
 homes:[{id:home,estate_id:estate,name:"Fixture Home"}],
 estate_memberships:[{id:randomUUID(),user_id:actorId,estate_id:estate,status:"active",role:"resident"}],
 estates:[{id:estate,name:"Fixture Estate"}],
 users:[actor],
 oyi_conversation_threads:[],oyi_conversation_messages:[]
};
const calls=[];
const projectVisitor=(row,columns)=>{
 if(!columns||columns==="*")throw Error("Conversation must not select all visitor fields");
 const cols=columns.split(",");
 assert.ok(cols.every(k=>["id","visitor_name","estate_id","home_id","status","created_at","purpose","expires_at","created_by","resident_id"].includes(k)),columns);
 return Object.fromEntries(cols.map(key=>[key,row[key]]));
};
class Q{
 constructor(table){this.table=table;this.filters=[];this.sort=[];this.cols="*";this.max=null;this.action="select";this.payload=null;}
 select(cols="*",options={}){this.cols=cols;this.head=!!options.head;return this;}
 eq(k,v){this.filters.push(r=>String(r[k]??"")===String(v??""));return this;}
 neq(k,v){this.filters.push(r=>String(r[k]??"")!==String(v??""));return this;}
 gt(k,v){this.filters.push(r=>String(r[k]??"")>String(v??""));return this;}
 gte(k,v){this.filters.push(r=>String(r[k]??"")>=String(v??""));return this;}
 lt(k,v){this.filters.push(r=>String(r[k]??"")<String(v??""));return this;}
 lte(k,v){this.filters.push(r=>String(r[k]??"")<=String(v??""));return this;}
 is(k,v){this.filters.push(r=>(r[k]??null)===v);return this;}
 in(k,v){this.filters.push(r=>v.includes(r[k]));return this;}
 ilike(k,v){this.filters.push(r=>String(r[k]??"").toLowerCase()===String(v).toLowerCase());return this;}
 or(s){const parts=String(s).split(",");this.filters.push(r=>parts.some(p=>{const [key,op,...val]=p.split(".");return op==="eq"&&String(r[key])===val.join(".");}));return this;}
 order(k,o={}){this.sort.push({k,asc:o.ascending!==false});return this;}
 limit(n){this.max=n;return this;}
 insert(a){this.action="insert";this.payload=a;return this;}
 upsert(a){this.action="upsert";this.payload=a;return this;}
 update(a){this.action="update";this.payload=a;return this;}
 delete(){this.action="delete";return this;}
 execute(){
  const list=db[this.table]??(db[this.table]=[]);
  calls.push({table:this.table,columns:this.cols,action:this.action});
  let result=list.filter(r=>this.filters.every(f=>f(r)));
  if(this.action==="insert"||this.action==="upsert"){
   assert.notEqual(this.table,"visitor_access","read-only orchestration must not modify a pass");
   const entries=Array.isArray(this.payload)?this.payload:[this.payload];
   result=entries.map(r=>({id:r.id||randomUUID(),created_at:r.created_at||new Date().toISOString(),...r}));
   for(const r of result){const previous=this.action==="upsert"?list.find(i=>i.id===r.id):null;if(previous)Object.assign(previous,r);else list.push(r);}
  } else if(this.action==="update") {assert.notEqual(this.table,"visitor_access");result.forEach(r=>Object.assign(r,this.payload));}
  else if(this.action==="delete"){assert.notEqual(this.table,"visitor_access");for(const r of result)list.splice(list.indexOf(r),1);}
  if(this.sort.length)result.sort((a,b)=>{for(const {k,asc} of this.sort){const delta=String(a[k]??"").localeCompare(String(b[k]??""));if(delta)return asc?delta:-delta;}return 0;});
  if(this.max!=null)result=result.slice(0,this.max);
  if(this.head)return {count:result.length,data:null,error:null};
  return {data:result.map(r=>this.table==="visitor_access"?projectVisitor(r,this.cols):structuredClone(r)),error:null};
 }
 maybeSingle(){const result=this.execute();return Promise.resolve(result.data?.length>1?{data:null,error:{message:"multiple rows"}}:{data:result.data?.[0]||null,error:null});}
 single(){return this.maybeSingle();}
 then(resolve,reject){return Promise.resolve(this.execute()).then(resolve,reject);}
}
supabaseAdmin.from=table=>new Q(table);
const {conversationOrchestrator}=require("../dist/oyi-core/orchestration/ConversationOrchestrator.js");
const {parseSemanticFrame}=require("../dist/oyi-core/interpretation/SemanticFrameParser.js");
const {hydrateCanonicalTarget}=require("../dist/oyi-core/runtime/canonicalTargetHydrationRegistry.js");
const {restoreCanonicalDisplayMode}=require("../dist/oyi-core/persistence/restoredDisplayMode.js");
const prompt="Show the details and current status of visitor access for TEST - Flat 120 Visitor.";
assert.equal(parseSemanticFrame(prompt,"consumer").domain,"visitors");
assert.equal(parseSemanticFrame(prompt,"consumer").operation,"inspect");
assert.equal(parseSemanticFrame("Show visitor access for John and unlock the gate","consumer").mutationIntent,true);
assert.equal(parseSemanticFrame("Create a visitor pass for John","consumer").operation,"visitor.create");
assert.equal(parseSemanticFrame("Show the current status of living room light","consumer").domain,"devices");
const run=(message,thread_id,selected)=>conversationOrchestrator.run({actor,oisContext,input:{surface:"consumer",message,estate_id:estate,home_id:home,thread_id,context:{module:"visitors",...(selected?{visitor_id:selected}:{})},...(selected?{operational_object:{object_type:"visitor",canonical_id:selected,estate_id:estate,home_id:home,source_module:"visitors"},target:{target_type:"visitor",target_id:selected,open_as:"page",action:"inspect"}}:{})}});
const cardFor=(result,expected)=>{
 assert.equal(result.display_mode,"detail",result.answer);
 const card=(result.cards||[]).find(c=>c.type==="visitor_pass");
 assert.ok(card,JSON.stringify({answer:result.answer,display:result.display_mode,cards:result.cards}));
 assert.equal(card.visitor_id,expected);
 assert.doesNotMatch(JSON.stringify(result),/CREDENTIAL_NEVER_EXPOSE|PHONE_NEVER_EXPOSE|Private Same Home Visitor|Foreign Home Visitor/);
 assert.equal(result.result_set.selected_object_ref.canonical_id,expected);
 return card;
};
let response=await run(prompt);
cardFor(response,visitorId);
assert.ok(response.thread_id&&response.persistence_saved,"actual conversation must persist");
const thread=response.thread_id;
console.log("PASS named current status routes to live visitor card");
response=await run("Show visitor access record for this visitor.",thread);
cardFor(response,visitorId);
console.log("PASS persisted selected visitor resolves after reopening thread");
response=await run("Show me the latest visitor pass.",thread,olderId);
cardFor(response,visitorId);
console.log("PASS explicit latest beats stale selected page target and other owners");
response=await run("Show visitor access record for this visitor.",undefined,olderId);
cardFor(response,olderId);
console.log("PASS selected UI visitor alias resolves exact card");
response=await run("Show all visitor passes.",undefined,olderId);
const table=response.cards.find(c=>c.type==="table");
assert.ok(table, "visitor list should contain a canonical table");
assert.deepEqual(table.rows.map(r=>[r.number,r.visitor,r.status]),[[1,"TEST - Flat 120 Visitor","Checked out"],[2,"Earlier Guest","Awaiting approval"]]);
assert.doesNotMatch(JSON.stringify(table),/CREDENTIAL_NEVER_EXPOSE|PHONE_NEVER_EXPOSE|Private Same Home Visitor|Foreign Home Visitor/);
const listedThread=response.thread_id;
response=await run("Show details of the second visitor pass.",listedThread);
cardFor(response,olderId);
console.log("PASS ordinal uses visible ordered owned result set");
response=await run("Show the second visitor pass.",undefined,olderId);
assert.ok(!(response.cards||[]).some(c=>c.type==="visitor_pass"));
assert.match(response.answer,/could not confirm the specific visitor pass/i);
const wrongThread=randomUUID();
db.oyi_conversation_threads.push({id:wrongThread,user_id:actorId,estate_id:estate,home_id:home,surface:"consumer",metadata:{active_domain:"devices",result_sets:{devices:{version:1,result_set_id:randomUUID(),domain:"devices",capability_key:"devices.status.read",operation:"list",object_refs:[{object_type:"device",canonical_id:randomUUID(),label:"Unrelated device",status:"on",attributes:{}},{object_type:"device",canonical_id:randomUUID(),label:"Second unrelated device",status:"off",attributes:{}}],result_count:2,selected_object_ref:null,source_request_id:"fixture",source_thread_id:wrongThread,source_message:"list devices",created_at:new Date().toISOString(),evidence_created_at:new Date().toISOString()}}}});
response=await run("Show the second visitor pass.",wrongThread,olderId);
assert.ok(!(response.cards||[]).some(c=>c.type==="visitor_pass"));
assert.doesNotMatch(response.answer,/unrelated device/i);
assert.match(response.answer,/could not confirm the specific visitor pass/i);
console.log("PASS standalone and wrong-domain ordinal cannot use stale selected pass");
response=await run("Show visitor access record for this visitor.",undefined,privateId);
assert.ok(!(response.cards||[]).some(c=>c.type==="visitor_pass"));
assert.doesNotMatch(JSON.stringify(response),/Private Same Home Visitor|CREDENTIAL_NEVER_EXPOSE|PHONE_NEVER_EXPOSE/);
response=await run("Show visitor access record for this visitor.",undefined,foreignId);
assert.ok(!(response.cards||[]).some(c=>c.type==="visitor_pass"));
assert.doesNotMatch(JSON.stringify(response),/Foreign Home Visitor|CREDENTIAL_NEVER_EXPOSE|PHONE_NEVER_EXPOSE/);
response=await run("Show the details and current status of visitor access for Unknown Person.");
assert.ok(!(response.cards||[]).some(c=>c.type==="visitor_pass"));
db.visitor_access.push(row(duplicateId,"TEST - Flat 120 Visitor",actorId,home,ts(4)));
response=await run(prompt);
assert.ok(!(response.cards||[]).some(c=>c.type==="visitor_pass"));
assert.match(response.answer,/More than one/);
console.log("PASS wrong owner/home, missing and duplicate name fail closed");
for(const alias of ["visitor","access_pass","visitor_access"]){
 const hydrate=id=>hydrateCanonicalTarget({actor,oisContext,target:{objectType:alias,objectId:id,source:"thread_target",confidence:1,ambiguous:false,clarificationQuestion:null},activeContext:null,visibleState:null});
 const hydrated=await hydrate(visitorId);
 assert.equal(hydrated.status,"hydrated",JSON.stringify(hydrated));
 assert.equal(hydrated.object.object_type,"visitor_access");
 assert.equal(hydrated.object.canonical_id,visitorId);
 assert.doesNotMatch(JSON.stringify(hydrated),/CREDENTIAL_NEVER_EXPOSE|PHONE_NEVER_EXPOSE/);
 assert.equal((await hydrate(privateId)).status,"not_found");
 assert.equal((await hydrate(foreignId)).status,"not_found");
}
console.log("PASS all visitor aliases hydrate canonical schema and fail closed");
const persisted=db.oyi_conversation_messages.find(r=>r.role==="assistant"&&JSON.stringify(r).includes('"visitor_pass"'));
assert.ok(persisted,"visitor detail card persisted");
assert.doesNotMatch(JSON.stringify(persisted),/CREDENTIAL_NEVER_EXPOSE|PHONE_NEVER_EXPOSE/);
const metadata=persisted.metadata||{};
assert.equal(restoreCanonicalDisplayMode("assistant",metadata,persisted.cards||[]).display_mode,"detail");
console.log("PASS canonical structured card persisted without secret");
process.exit(0);
