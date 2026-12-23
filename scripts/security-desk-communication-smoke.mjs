import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
process.env.SUPABASE_URL="http://127.0.0.1:1";
process.env.SUPABASE_SERVICE_ROLE_KEY="isolated-security-fixture";
const db=require("../dist/supabase/supabaseClient.js");
const notifications=require("../dist/services/NotificationService.js");
const id=n=>`730eb8b1-b883-406d-b7a8-${String(n).padStart(12,"0")}`;
const [estate,home,resident,security,other,otherEstate,otherHome,pass]=[1,2,3,4,5,6,7,8].map(id);
const accounts=[
 {id:resident,role:"resident",estate_id:estate,home_id:home,account_status:"active",full_name:"Resident"},
 {id:security,role:"security_operator",estate_id:estate,home_id:null,account_status:"active",full_name:"Security Desk"},
 {id:other,role:"security_operator",estate_id:otherEstate,home_id:null,account_status:"active",full_name:"Other desk"},
];
const tables={
 users:accounts,
 estates:[{id:estate}],
 estate_memberships:[{estate_id:estate,user_id:resident,status:"active",role:"resident"},{estate_id:estate,user_id:security,status:"active",role:"security"},{estate_id:otherEstate,user_id:other,status:"active",role:"security"}],
 homes:[{id:home,estate_id:estate},{id:otherHome,estate_id:otherEstate}],
 home_memberships:[{id:id(9),user_id:resident,home_id:home,status:"active",permissions:{}}],
 visitor_access:[{id:pass,estate_id:estate,home_id:home,resident_id:resident,created_by:resident,status:"active",visitor_name:"Guest",access_code:"000000",created_at:new Date().toISOString(),expires_at:new Date(Date.now()+60000).toISOString()}],
 dm_threads:[],dm_thread_members:[],dm_messages:[],user_presence:[],ochiga_intelligence_events:[],
};
let next=100;
db.supabaseAdmin={from(table){
 const rows=tables[table]??(tables[table]=[]);let filters=[],op="read",data,head=false,limit=Infinity,col;
 const q={select(c="*",options){col=c;head=Boolean(options?.head);return q},eq(k,v){filters.push(r=>k==="metadata->>oyi_security_route"?r.metadata?.oyi_security_route===v:r[k]===v);return q},neq(k,v){filters.push(r=>r[k]!==v);return q},in(k,v){filters.push(r=>v.includes(r[k]));return q},is(k,v){filters.push(r=>(r[k]??null)===v);return q},gt(k,v){filters.push(r=>r[k]>v);return q},or(){return q},order(){return q},limit(n){limit=n;return q},
 insert(x){op="insert";data=x;return q},upsert(x){op="insert";data=x;return q},update(x){op="update";data=x;return q},
 result(){let selected=rows.filter(r=>filters.every(f=>f(r)));
 if(op==="insert"){selected=(Array.isArray(data)?data:[data]).map(x=>({id:id(next++),created_at:new Date().toISOString(),is_archived:false,is_hidden:false,...x}));rows.push(...selected)}
 if(op==="update")selected.forEach(x=>Object.assign(x,data));
 const count=selected.length;
 selected=selected.slice(0,limit).map(r=>!col||col==="*"?r:Object.fromEntries(col.split(",").map(k=>k.trim()).filter(k=>k in r).map(k=>[k,r[k]])));
 return {data:head?null:selected,error:null,count}},
 maybeSingle(){const x=q.result();return Promise.resolve({...x,data:x.data?.[0]||null})},single(){return q.maybeSingle()},then(fn,err){return Promise.resolve(q.result()).then(fn,err)}};
 return q;
}};
const delivered=[];notifications.NotificationService.sendToUser=async(user,payload)=>{delivered.push({user,payload});return {}};
const {openVisitorSecurityThread,getVisitorInfo}=require("../dist/controllers/visitorController.js");
const {listInbox,listThreadMessages,sendMessage}=require("../dist/controllers/messagesController.js");
const {uniqueSecurityDesk,securityDeskThreadAuthority}=require("../dist/services/securityDeskCommunication.js");
const scope=(surface,estate_id=estate,home_id=surface==="consumer"?home:null)=>({surface,estate_id,home_id});
const invoke=async(fn,user,context,params={},body={},locals={})=>{
 const res={statusCode:200,locals,status(n){this.statusCode=n;return this},json(value){this.body=value;return this}};
 await fn({user,oisContext:context,params,body,query:{},headers:{},res},res);return res;
};
const [r,g,o]=accounts;
assert.equal((await uniqueSecurityDesk(estate)).id,security);
assert.equal((await invoke(getVisitorInfo,r,scope("consumer"),{id:pass})).body.security_contact.id,security);
assert.equal((await invoke(openVisitorSecurityThread,r,scope("consumer"),{id:pass},{contact_id:other})).statusCode,409);
assert.equal((await invoke(openVisitorSecurityThread,r,scope("consumer",estate,otherHome),{id:pass},{contact_id:security})).statusCode,403);
const created=await invoke(openVisitorSecurityThread,r,scope("consumer"),{id:pass},{contact_id:security});
assert.equal(created.statusCode,200,JSON.stringify(created.body));
const thread=created.body.thread,threadId=thread.id;
assert.equal((await invoke(openVisitorSecurityThread,r,scope("consumer"),{id:pass},{contact_id:security})).body.thread.id,threadId);
assert.equal(tables.dm_threads.length,1);
assert.equal(await securityDeskThreadAuthority(thread,security,estate,null,"facility"),true);
assert.equal(await securityDeskThreadAuthority(thread,other,estate,null,"facility"),false);
assert.equal(await securityDeskThreadAuthority(thread,resident,estate,otherHome,"consumer"),false);
const sent=await invoke(sendMessage,r,scope("consumer"),{threadId},{body:"Synthetic visitor question"});
assert.equal(sent.statusCode,200,JSON.stringify(sent.body));
assert.equal(delivered.length,1);assert.equal(delivered[0].user,security);assert.equal(delivered[0].payload.payload.category,"security");
const inbox=await invoke(listInbox,g,scope("facility"),{},{},{securityMessagesOnly:true});
assert.equal(inbox.statusCode,200,JSON.stringify(inbox.body));assert.equal(inbox.body.threads.length,1);
assert.equal(inbox.body.threads[0].category,"security");assert.equal(inbox.body.threads[0].unread_count,1);
const response=await invoke(sendMessage,g,scope("facility"),{threadId},{body:"Synthetic desk reply"},{securityMessagesOnly:true});
assert.equal(response.statusCode,200,JSON.stringify(response.body));assert.equal(delivered.at(-1).user,resident);
assert.equal((await invoke(listThreadMessages,o,scope("facility",otherEstate),{threadId},{},{securityMessagesOnly:true})).statusCode,403);
assert.equal((await invoke(sendMessage,g,scope("facility"),{threadId},{body:"Bad attachment",message_type:"image",metadata:{media_url:"https://example.invalid"}},{securityMessagesOnly:true})).statusCode,400);
tables.estate_memberships[1].status="inactive";
assert.equal(await uniqueSecurityDesk(estate),null);
assert.equal((await invoke(sendMessage,r,scope("consumer"),{threadId},{body:"No longer authorized"})).statusCode,403);
assert.equal((await invoke(listInbox,g,scope("facility"),{},{},{securityMessagesOnly:true})).body.threads.length,0);
tables.estate_memberships[1].status="active";
accounts.push({id:id(10),role:"security_operator",estate_id:estate,account_status:"active"});
tables.estate_memberships.push({estate_id:estate,user_id:id(10),status:"active",role:"security"});
assert.equal(await uniqueSecurityDesk(estate),null);
assert.equal((await invoke(openVisitorSecurityThread,r,scope("consumer"),{id:pass},{})).statusCode,409);
assert.equal((await invoke(openVisitorSecurityThread,r,scope("consumer"),{id:pass},{contact_id:security})).body.thread.id,threadId);
console.log("PASS: visitor owner opens a single exact desk thread; two-way messages, security category, unread count, scope and revocation, multiple desks require explicit verified selection.");

// Estate owner is the unstaffed Security endpoint; preserve the existing shared
// resident/owner direct thread and categorize the actual visitor message.
const owner=id(11),sharedThread=id(12);
const ownerAccount={id:owner,role:"owner",estate_id:estate,home_id:null,account_status:"active",full_name:"Fixture Estate"};
accounts.push(ownerAccount);
tables.estate_memberships.push({estate_id:estate,user_id:owner,status:"active",role:"owner"});
for(const m of tables.estate_memberships)if(m.estate_id===estate&&m.role==="security")m.status="inactive";
tables.dm_threads.push({id:sharedThread,estate_id:estate,home_id:home,kind:"direct",user_a_id:resident,user_b_id:owner,is_archived:false});
tables.dm_thread_members.push(...[resident,owner].map(user_id=>({id:id(next++),thread_id:sharedThread,estate_id:estate,home_id:home,user_id,is_active:true})));
const ownerProjection=await invoke(getVisitorInfo,r,scope("consumer"),{id:pass});
assert.equal(ownerProjection.body.security_contact.id,owner);
assert.equal(ownerProjection.body.security_contact.mode,"facility_owner");
assert.equal(ownerProjection.body.security_contact.can_call,false);
const originalCount=tables.dm_threads.length;
const ownerOpened=await invoke(openVisitorSecurityThread,r,scope("consumer"),{id:pass},{contact_id:owner});
assert.equal(ownerOpened.statusCode,200,JSON.stringify(ownerOpened.body));
assert.equal(ownerOpened.body.thread.id,sharedThread);
assert.equal(ownerOpened.body.security_context.visitor_id,pass);
assert.equal(tables.dm_threads.length,originalCount);
assert.equal((await invoke(sendMessage,r,scope("consumer"),{threadId:sharedThread},{body:"Cannot forge",metadata:{oyi_security_route:"visitor_security_v1"}})).statusCode,400);
assert.equal((await invoke(sendMessage,r,scope("consumer"),{threadId:sharedThread},{body:"Wrong pass",visitor_security_id:id(90)})).statusCode,403);
const ownerSent=await invoke(sendMessage,r,scope("consumer"),{threadId:sharedThread},{body:"Synthetic owner visitor question",visitor_security_id:pass});
assert.equal(ownerSent.statusCode,200,JSON.stringify(ownerSent.body));
assert.equal(ownerSent.body.message.metadata.oyi_security_route,"visitor_security_v1");
assert.equal(ownerSent.body.message.metadata.oyi_security_visitor_id,pass);
assert.equal(Object.keys(ownerSent.body.message.metadata).length,2);
assert.equal(delivered.at(-1).user,owner);
assert.equal(delivered.at(-1).payload.payload.category,"security");
const ownerInbox=await invoke(listInbox,ownerAccount,scope("facility"));
assert.equal(ownerInbox.statusCode,200,JSON.stringify(ownerInbox.body));
assert.equal(ownerInbox.body.threads.find(t=>t.id===sharedThread).category,"security");
assert.equal(ownerInbox.body.threads.find(t=>t.id===sharedThread).shared_facility_thread,true);
assert.equal(tables.dm_threads.find(t=>t.id===sharedThread).title,undefined);
assert.equal((await invoke(sendMessage,ownerAccount,scope("facility"),{threadId:sharedThread},{body:"Synthetic owner reply"})).statusCode,200);
assert.equal(delivered.at(-1).user,resident);
ownerAccount.account_status="suspended";
assert.equal((await invoke(sendMessage,r,scope("consumer"),{threadId:sharedThread},{body:"No access",visitor_security_id:pass})).statusCode,403);
assert.equal((await invoke(getVisitorInfo,r,scope("consumer"),{id:pass})).body.security_contact,null);
console.log("PASS: unstaffed Security routes to exact active estate owner; shared direct thread reused, verified visitor origin and category, reply, spoofing and suspension denial.");
