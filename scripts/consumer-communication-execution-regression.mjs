import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {parseSemanticFrame}=require("../dist/oyi-core/interpretation/SemanticFrameParser.js");
const {MessageSendAdapter,buildMessageSendCapability,parseDirectMessage}=require("../dist/oyi-core/capabilities/MessageSendCapability.js");
const {NotificationAckAdapter,buildNotificationAckCapability,notificationTitleFromRequest,bulkNotificationRequest}=require("../dist/oyi-core/capabilities/NotificationAckCapability.js");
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
const original=supabaseAdmin.from;
let calls=[],mode="ok";
supabaseAdmin.from=function(table){
 const filters={};const call={table,filters};calls.push(call);
 return {select(){return this;},eq(k,v){filters[k]=v;return this;},is(k,v){filters[k]=v;return this;},update(v){call.update=v;return this;},maybeSingle(){return Promise.resolve(mode==="error"?{error:{code:"TIMEOUT"}}:table==="home_memberships"?{data:mode==="denied"?null:{id:"member",homes:{estate_id:"estate"}}}:table==="dm_messages"?{data:mode==="missing"?null:{id:m.requested_state.message_id,body:mode==="mismatch"?"Different":"Hello"}}:{data:mode==="missing"?null:{id:"target",status:"read"}});}};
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
