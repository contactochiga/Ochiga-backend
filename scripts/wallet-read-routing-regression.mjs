import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
process.env.SUPABASE_URL="http://127.0.0.1:1";
process.env.SUPABASE_SERVICE_ROLE_KEY="wallet-routing-fixture-only";
const queueModule=require.resolve("bullmq");
require.cache[queueModule]={id:queueModule,filename:queueModule,loaded:true,exports:{Queue:class{},Worker:class{}}};
const redisModule=require.resolve("ioredis");
class NoNetworkRedis{on(){return this;}quit(){return Promise.resolve();}disconnect(){}}
NoNetworkRedis.default=NoNetworkRedis;NoNetworkRedis.Redis=NoNetworkRedis;
require.cache[redisModule]={id:redisModule,filename:redisModule,loaded:true,exports:NoNetworkRedis};
const {supabaseAdmin}=require("../dist/supabase/supabaseClient.js");
supabaseAdmin.from=()=>{throw Error("routing must not read database")};
supabaseAdmin.rpc=()=>{throw Error("routing must not call RPC")};
const {ensureRegistered}=require("../dist/oyi-core/orchestration/ConversationOrchestrator.js");
const {capabilityRegistry}=require("../dist/oyi-core/capabilities/CapabilityRegistry.js");
const {capabilityService}=require("../dist/oyi-core/capabilities/CapabilityService.js");
const {parseSemanticFrame}=require("../dist/oyi-core/interpretation/SemanticFrameParser.js");
ensureRegistered();
const actor={id:"wallet-test",role:"resident",permissions:["wallets.read"],estate_id:"estate-test",home_id:"home-test"};
const oisContext={actor_id:actor.id,role:actor.role,surface:"consumer",estate_id:actor.estate_id,home_id:actor.home_id};
function select(frame){return capabilityService.resolve({actor,oisContext,input:{message:frame.rawText,surface:"consumer",estate_id:actor.estate_id,home_id:actor.home_id,thread_id:"existing-wallet-history-thread"},resolvedTurn:{request_id:"wallet-routing-test",semantic_frame:frame,target:null}})}
for(const prompt of ["Show my wallet balance","What is my wallet balance?","Check my wallet balance","Show my current wallet balance"]){
 const frame=parseSemanticFrame(prompt);
 assert.equal(frame.domain,"wallet",prompt);
 assert.equal(frame.operation,"inspect",prompt);
 for(const operation of ["inspect","list"]){
  const candidate={...frame,operation};
  assert.equal(capabilityRegistry.get("wallet.transactions.read").supports(candidate),false,prompt+" "+operation);
  assert.equal(select(candidate).matched_capability?.key,"wallet.balance.read",prompt+" "+operation);
 }
}
for(const prompt of ["Show my recent wallet transactions","Show wallet history","List wallet transactions"]){
 assert.equal(select(parseSemanticFrame(prompt)).matched_capability?.key,"wallet.transactions.read",prompt);
}
assert.equal(capabilityRegistry.get("wallet.balance.read").supports({...parseSemanticFrame("Show my wallet balance"),mutationIntent:true}),false);
console.log("PASS wallet routing: explicit balance, production list frame, history and mutation guard");
process.exit(0);
