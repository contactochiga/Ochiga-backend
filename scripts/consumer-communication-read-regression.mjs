import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require=createRequire(import.meta.url);
const {parseSemanticFrame,parseContextualMessageReply}=require("../dist/oyi-core/interpretation/SemanticFrameParser.js");
const {buildPhaseBReadCapabilities,communicationEvidence,factsFromEvidence}=require("../dist/oyi-core/capabilities/ReadCapabilityModules.js");
const {buildCombinedUnreadCountsCapability}=require("../dist/oyi-core/capabilities/CombinedUnreadCountsCapability.js");
const {capabilityRegistry}=require("../dist/oyi-core/capabilities/CapabilityRegistry.js");
const {capabilityService}=require("../dist/oyi-core/capabilities/CapabilityService.js");
const {resolveTurnAuthority}=require("../dist/oyi-core/orchestration/TurnAuthorityResolver.js");
const {supabaseAdmin}=require("../dist/supabase/supabaseClient.js");
const caps=buildPhaseBReadCapabilities();
const combined=buildCombinedUnreadCountsCapability();
for(const cap of [...caps,combined]) capabilityRegistry.register(cap);
const messages=caps.find(c=>c.key==="messages.unread.read");
const notifications=caps.find(c=>c.key==="notifications.inbox.read");
assert.ok(messages && notifications);
assert.equal(parseContextualMessageReply("Reply to the first message: Yes").body,"Yes");
assert.equal(parseSemanticFrame("Reply to the first message: Turn on the light").operation,"messages.send");
assert.equal(parseContextualMessageReply("Reply to the first post: Yes"),null);
for(const [prompt,cap] of [["Do I have unread messages?",messages],["Show my recent messages",messages],["Show my conversation with Jane",messages],["Summarize my conversation with Jane",messages],["Show my latest messages",messages],["Do I have any new messages?",messages],["Any new messages?",messages],["Show my important notifications",notifications],["Show my device notifications",notifications],["List notifications for my home",notifications]]){
 const frame=parseSemanticFrame(prompt,"consumer");
 assert.equal(frame.domain,cap.domain,prompt);
 assert.ok(cap.supports(frame),prompt);
}
for(const prompt of ["Turn on my living room light","Send a message","Delete my notifications","Show new messages and then unlock the door","Show notifications and send a message"]){
 assert.equal(messages.supports(parseSemanticFrame(prompt)),false,prompt);
 assert.equal(notifications.supports(parseSemanticFrame(prompt)),false,prompt);
}
const combinedPrompt="How many unread messages and notifications do I have?";
for(const prompt of [combinedPrompt,"Show my unread notifications and unread messages","Count unread messages and notifications for my home"]) {
  const frame=parseSemanticFrame(prompt,"consumer");
  assert.ok(combined.supports(frame),prompt);
  assert.ok(!messages.supports(frame)&&!notifications.supports(frame),prompt);
}
for(const prompt of ["Show unread messages and notifications and unlock the door","Mark unread messages and notifications as read","Show unread notifications"]) {
  assert.equal(combined.supports(parseSemanticFrame(prompt,"consumer")),false,prompt);
}
assert.equal(combined.supports(parseSemanticFrame(combinedPrompt,"facility")),false);
const ctx={actor:{id:"actor"},oisContext:{actor_id:"actor",home_id:"home",estate_id:"estate"},resolvedTurn:{request_id:"test",scope:{home_id:"home",estate_id:"estate"}},input:{message:"What unread notifications do I have?"}};
let calls=[],mode="ok";
const original=supabaseAdmin.from;
supabaseAdmin.from=function(table){
 const filters={};const entry={table,filters};calls.push(entry);
 return {select(columns){entry.columns=columns;return this;},eq(k,v){filters[k]=v;return this;},neq(k,v){filters["neq:"+k]=v;return this;},gt(k,v){filters["gt:"+k]=v;return this;},in(k,v){filters["in:"+k]=v;return this;},order(){return this;},
 maybeSingle(){return Promise.resolve(mode==="denied"?{data:null}:mode==="outage"?{error:{code:"TIMEOUT"}}:{data:{id:"member",homes:{estate_id:"estate"}}});},
 limit(){if (table==="notifications"&&mode==="notification-outage") return Promise.resolve({error:{code:"TIMEOUT"}});return Promise.resolve({data:table==="dm_messages"?[{id:"m1",thread_id:"t1",sender_id:"peer",body:"Hello from the estate",created_at:"2026-01-02T00:00:00Z"}]:table==="notifications"?[{id:"n1",title:"Visitor update",status:"unread",attention_eligible:true},{id:"n2",title:"Payment",status:"read",attention_eligible:false}]:[{thread_id:"t1",last_read_at:"2026-01-01T00:00:00Z"}]});},
 then(resolve,reject){return Promise.resolve(table==="dm_threads"?{data:[{id:"t1",kind:"direct",user_a_id:"actor",user_b_id:"peer"}]}:table==="home_memberships"?{data:mode==="revoked-peer"?[{user_id:"actor"}]:[{user_id:"actor"},{user_id:"peer"}]}:table==="estate_memberships"?{data:[]}:table==="dm_thread_members"?{data:mode==="inactive-peer"?[{user_id:"actor"}]:[{user_id:"actor"},{user_id:"peer"}]}:table==="users"?{data:[{id:"peer",full_name:"Jane"}]}:mode==="count-error"?{count:null,error:{code:"TIMEOUT"}}:{count:3}).then(resolve,reject);}
 };
};
try{
 const result=await messages.buildReadResponse(ctx,await messages.collectEvidence(ctx));
 assert.equal(result.status,"answered");assert.match(result.answer,/3 unread message/);
 assert.deepEqual(calls.find(c=>c.table==="dm_thread_members").filters,{user_id:"actor",estate_id:"estate",home_id:"home",is_active:true});
 assert.equal(calls.find(c=>c.table==="dm_messages").filters["neq:sender_id"],"actor");
 assert.equal(calls.find(c=>c.table==="dm_messages").filters.home_id,"home");
 assert.equal(calls.find(c=>c.table==="dm_messages").filters.estate_id,"estate");
 calls=[];
 const recentCtx={...ctx,input:{message:"Show my recent messages"}};
 const recent=await messages.buildReadResponse(recentCtx,await messages.collectEvidence(recentCtx));
 assert.equal(recent.status,"answered");assert.match(recent.answer,/Jane.*Hello from the estate/);assert.match(recent.answer,/Nothing was marked as read/);
 assert.equal(recent.metadata.result_set.object_refs[0].canonical_id,"m1");
 assert.equal(recent.metadata.result_set.object_refs[0].object_type,"direct_message");
 const detail=calls.find(c=>c.table==="dm_messages").filters;
 assert.equal(detail.home_id,"home");assert.equal(detail.estate_id,"estate");assert.equal(detail.is_hidden,false);assert.deepEqual(detail["in:thread_id"],["t1"]);
 calls=[];
 const namedCtx={...ctx,input:{message:"Show my conversation with Jane"}};
 const named=await messages.buildReadResponse(namedCtx,await messages.collectEvidence(namedCtx));
 assert.equal(named.status,"answered");assert.match(named.answer,/Recent conversation with Jane/);assert.match(named.answer,/Jane.*Hello from the estate/);
 const namedFilters=calls.find(c=>c.table==="dm_messages").filters;
 assert.equal(namedFilters.thread_id,"t1");assert.equal(namedFilters.home_id,"home");assert.equal(namedFilters.estate_id,"estate");assert.deepEqual(namedFilters["in:sender_id"],["actor","peer"]);
 calls=[];
 const summaryCtx={...ctx,input:{message:"Summarize my conversation with Jane"}};
 const summary=await messages.buildReadResponse(summaryCtx,await messages.collectEvidence(summaryCtx));
 assert.equal(summary.status,"answered");assert.match(summary.answer,/Conversation summary with Jane/);
 assert.match(summary.answer,/1 incoming, 0 outgoing/);assert.match(summary.answer,/Hello from the estate/);
 assert.match(summary.answer,/not the full history/);assert.match(summary.answer,/Nothing was marked as read or sent/);
 calls=[];
 const missingCtx={...ctx,input:{message:"Show my conversation with Unknown"}};
 const missing=await messages.buildReadResponse(missingCtx,await messages.collectEvidence(missingCtx));
 assert.match(missing.answer,/could not identify exactly one/);assert.equal(calls.some(c=>c.table==="dm_messages"),false);
 calls=[];
 const n=await notifications.buildReadResponse(ctx,await notifications.collectEvidence(ctx));
 assert.equal(n.status,"answered");assert.match(n.answer,/1 are unread/);assert.match(n.answer,/Visitor update/);assert.doesNotMatch(n.answer,/Payment/);
 assert.deepEqual(calls.find(c=>c.table==="notifications").filters,{user_id:"actor",estate_id:"estate",home_id:"home"});
 calls=[];
 const counts=factsFromEvidence(await communicationEvidence(recentCtx,"messages",true));
 assert.equal(counts[0].value.unread,3);
 assert.ok(calls.filter(c=>c.table==="dm_messages").every(c=>c.columns==="id"));
 assert.doesNotMatch(JSON.stringify(counts),/Hello from the estate|Jane/);
 calls=[];
 const noticeCounts=factsFromEvidence(await communicationEvidence(ctx,"notifications",true));
 assert.deepEqual(noticeCounts[0].value,{unread:1,attention:1});
 assert.doesNotMatch(calls.find(c=>c.table==="notifications").columns,/title/);
 assert.doesNotMatch(JSON.stringify(noticeCounts),/Visitor update|Payment/);
 calls=[];
 assert.deepEqual(await messages.collectEvidence({...ctx,resolvedTurn:{...ctx.resolvedTurn,scope:{home_id:"other",estate_id:"estate"}}}),[]);assert.equal(calls.length,0);
 for(const invalid of ["revoked-peer","inactive-peer"]){
  mode=invalid;calls=[];
  const blocked=await messages.buildReadResponse(recentCtx,await messages.collectEvidence(recentCtx));
  assert.doesNotMatch(blocked.answer,/Hello from the estate/);
  assert.equal(calls.some(c=>c.table==="dm_messages"),false);
 }
 const bothInput={message:combinedPrompt,surface:"consumer",estate_id:"estate",home_id:"home"};
 const actor={id:"actor",role:"fixture_custom",permissions:["messages.read","notifications.read"]};
 const resolvedTurn=resolveTurnAuthority({actor,oisContext:ctx.oisContext,request:bothInput,frame:parseSemanticFrame(combinedPrompt,"consumer")});
 const bothCtx={...ctx,actor,resolvedTurn,input:bothInput};
 const selection=capabilityService.resolve(bothCtx);
 assert.equal(selection.capability?.key,combined.key);
 assert.ok(selection.authority.allowed);
 assert.equal(capabilityService.resolve({...bothCtx,actor:{...actor,permissions:["notifications.read"]}}).authority.reason,"missing_permission");
 assert.equal(capabilityService.resolve({...bothCtx,actor:{...actor,permissions:["messages.read"]}}).authority.reason,"missing_permission");
 calls=[]; mode="ok";
 const bothEvidence=await selection.capability.collectEvidence(bothCtx);
 assert.equal(bothEvidence.length,2);
 const both=await selection.capability.buildReadResponse(bothCtx,bothEvidence);
 assert.equal(both.status,"answered");
 assert.match(both.answer,/3 unread messages/);
 assert.match(both.answer,/1 is unread/);
 assert.match(both.answer,/Nothing was marked as read/);
 assert.doesNotMatch(both.answer,/Jane|Visitor update|Hello from the estate/);
 assert.deepEqual(calls.find(c=>c.table==="notifications").filters,{user_id:"actor",estate_id:"estate",home_id:"home"});
 assert.equal(calls.find(c=>c.table==="dm_messages").columns,"id");
 assert.doesNotMatch(calls.find(c=>c.table==="notifications").columns,/title/);
 mode="notification-outage";
 const noNotices=await combined.buildReadResponse(bothCtx,await combined.collectEvidence(bothCtx));
 assert.equal(noNotices.status,"unavailable");
 assert.match(noNotices.answer,/3 unread messages.*couldn’t verify your unread notification count/);
 mode="count-error";
 const noMessages=await combined.buildReadResponse(bothCtx,await combined.collectEvidence(bothCtx));
 assert.equal(noMessages.status,"unavailable");
 assert.match(noMessages.answer,/couldn’t verify your unread message count.*1 is unread/);
 calls=[];mode="ok";
 assert.deepEqual(await combined.collectEvidence({...bothCtx,resolvedTurn:{...resolvedTurn,scope:{...resolvedTurn.scope,home_id:"other"}}}),[]);
 assert.equal(calls.length,0);
 mode="denied";assert.deepEqual(await notifications.collectEvidence(ctx),[]);
 mode="outage";assert.equal((await notifications.buildReadResponse(ctx,await notifications.collectEvidence(ctx))).status,"unavailable");
 mode="count-error";assert.equal((await messages.buildReadResponse(ctx,await messages.collectEvidence(ctx))).status,"unavailable");
}finally{supabaseAdmin.from=original;}
console.log("PASS scoped communication evidence, routing, denial and unavailable states");
