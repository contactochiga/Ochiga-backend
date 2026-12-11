import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {parseSemanticFrame}=require("../dist/oyi-core/interpretation/SemanticFrameParser.js");
const {MessageSendAdapter,buildMessageSendCapability,parseDirectMessage}=require("../dist/oyi-core/capabilities/MessageSendCapability.js");
const {NotificationAckAdapter,buildNotificationAckCapability,notificationTitleFromRequest,bulkNotificationRequest}=require("../dist/oyi-core/capabilities/NotificationAckCapability.js");
const {facilityContactIds}=require("../dist/controllers/messagesController.js");
const {supabaseAdmin}=require("../dist/supabase/supabaseClient.js");
const send=buildMessageSendCapability(),ack=buildNotificationAckCapability();
for(const [prompt,cap] of [['Send a message to Jane: Turn off the kitchen light',send],['Mark notification "Visitor update" as read',ack],['Mark all my notifications as read',ack]]){
 const frame=parseSemanticFrame(prompt);
 assert.equal(frame.domain,cap.domain);
 assert.ok(frame.mutationIntent);
 assert.ok(cap.supports(frame));
 assert.equal(cap.confirmation_policy,"explicit_confirmation");
}
assert.deepEqual(parseDirectMessage("Send a message to Jane: Turn off the kitchen light"),{recipient:"Jane",body:"Turn off the kitchen light"});
assert.equal(notificationTitleFromRequest('Mark notification "Visitor update" as read'),"Visitor update");
assert.equal(notificationTitleFromRequest("Mark all notifications as read"),null);
assert.equal(bulkNotificationRequest("Mark all my notifications as read"),true);
assert.equal(bulkNotificationRequest("Mark all notifications as read and unlock the door"),false);
const context={actor:{id:"actor"},oisContext:{actor_id:"actor",home_id:"home",estate_id:"estate"},input:{surface:"consumer"}};
const base={actor_id:"actor",approved_at:"2026-01-01T00:00:00Z",status:"sent",target:{canonical_id:"target",home_id:"home",estate_id:"estate"}};
const n={...base,capability_key:ack.key,requested_operation:ack.key,target:{...base.target,object_type:"notification"},requested_state:{status:"read",previous_status:"unread"}};
const m={...base,capability_key:send.key,requested_operation:send.key,target:{...base.target,object_type:"message_thread"},requested_state:{peer_id:"peer",body:"Hello",message_id:"00000000-0000-4000-8000-000000000001"}};
const ids=["00000000-0000-4000-8000-000000000011","00000000-0000-4000-8000-000000000012"];
const hash=createHash("sha256").update(ids.join(",")).digest("hex");
const batchId=hash.slice(0,8)+"-"+hash.slice(8,12)+"-4"+hash.slice(13,16)+"-a"+hash.slice(17,20)+"-"+hash.slice(20,32);
const batch={...n,target:{...n.target,object_type:"notification_batch",canonical_id:batchId},requested_state:{status:"read",notification_ids:ids}};
const original=supabaseAdmin.from;
// Exercise the actual shared recipient lookup: both live role and active estate role must match.
try {
 const filters=[];
 supabaseAdmin.from=function(table){const f={table};filters.push(f);return {select(){return this;},eq(k,v){f[k]=v;return this;},in(k,v){f[k]=v;return this;},then(resolve,reject){return Promise.resolve({data:table==="users"?[{id:"manager",role:"manager"},{id:"revoked",role:"manager"},{id:"resident",role:"resident"}]:[{user_id:"manager",role:"facility_manager"},{user_id:"resident",role:"facility_manager"}]}).then(resolve,reject);}};};
 assert.deepEqual([...await facilityContactIds("estate",["manager","revoked","resident"])],["manager"]);
 assert.equal(filters.find(f=>f.table==="estate_memberships").status,"active");
 assert.ok(filters.every(f=>f.estate_id==="estate"));
} finally {supabaseAdmin.from=original;}
let calls=[],mode="ok";
supabaseAdmin.from=function(table){
 const filters={};const call={table,filters};calls.push(call);
 return {in(k,v){filters["in:"+k]=v;return this;},then(resolve,reject){return Promise.resolve({data:ids.slice(0,mode==="partial"?1:2).map(id=>({id,status:"read"}))}).then(resolve,reject);},select(){return this;},eq(k,v){filters[k]=v;return this;},is(k,v){filters[k]=v;return this;},update(v){call.update=v;return this;},maybeSingle(){return Promise.resolve(mode==="error"?{error:{code:"TIMEOUT"}}:table==="home_memberships"?{data:mode==="denied"?null:{id:"member",homes:{estate_id:"estate"}}}:table==="dm_messages"?{data:mode==="missing"?null:{id:m.requested_state.message_id,body:mode==="mismatch"?"Different":"Hello"}}:{data:mode==="missing"?null:{id:"target",status:"read"}});}};
};
try{
 const a=new NotificationAckAdapter(context),b=new MessageSendAdapter(context);
 for(const [adapter,action] of [[a,n],[b,m]]){
  assert.equal((await adapter.execute({...action,approved_at:null})).status,"provider_rejected");
  assert.equal((await adapter.execute({...action,target:{...action.target,home_id:"other"}})).status,"provider_rejected");
  assert.equal((await adapter.execute({...action,status:"awaiting_confirmation"})).status,"provider_rejected");
 }
 assert.equal(calls.length,0);
 assert.equal((await a.execute(n)).status,"provider_accepted");
 assert.deepEqual(calls.find(c=>c.update).filters,{id:"target",user_id:"actor",home_id:"home",estate_id:"estate",status:"unread"});
 assert.equal((await a.verify(n)).status,"confirmed");
 calls=[];
 assert.equal((await a.execute(batch)).status,"provider_accepted");
 assert.deepEqual(calls.find(c=>c.update).filters,{"in:id":ids,user_id:"actor",home_id:"home",estate_id:"estate",status:"unread"});
 assert.equal((await a.verify(batch)).status,"confirmed");
 mode="partial";assert.equal((await a.verify(batch)).status,"unobservable");mode="ok";
 calls=[];assert.equal((await a.execute({...batch,requested_state:{status:"read",notification_ids:[ids[0]]}})).status,"provider_rejected");assert.equal(calls.length,0);
 assert.equal((await b.verify(m)).status,"confirmed");
 mode="missing";
 assert.equal((await b.verify(m)).status,"unobservable");
 assert.equal((await a.verify(n)).status,"unobservable");
 mode="mismatch";
 assert.equal((await b.verify(m)).status,"unobservable");
 mode="denied";
 assert.equal((await a.execute(n)).status,"provider_rejected");
 mode="error";
 assert.equal((await a.execute(n)).status,"unobservable");
}finally{supabaseAdmin.from=original;}
console.log("PASS communication approval routing, scope denial, notification execution, and message verification");
