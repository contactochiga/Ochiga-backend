import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {parseSemanticFrame}=require("../dist/oyi-core/interpretation/SemanticFrameParser.js");
const {buildFacilityOccupancyCapability}=require("../dist/oyi-core/capabilities/FacilityOccupancyCapability.js");
const {capabilityService}=require("../dist/oyi-core/capabilities/CapabilityService.js");
const {capabilityRegistry}=require("../dist/oyi-core/capabilities/CapabilityRegistry.js");
const {supabaseAdmin}=require("../dist/supabase/supabaseClient.js");
const capability=buildFacilityOccupancyCapability();
capabilityRegistry.register(capability);
const text="Show an occupancy summary for this facility.";
const actor={id:"actor",estate_id:"estate",role:"facility_manager",permissions:["homes.read"]};
const scope={surface:"facility",actor_id:"actor",estate_id:"estate",role:"facility_manager",home_id:null};
const frame=parseSemanticFrame(text,"facility");
const ctx={actor,oisContext:scope,input:{message:text,surface:"facility",estate_id:"estate"},
  resolvedTurn:{request_id:"occupancy-fixture",semantic_frame:frame,scope:{estate_id:"estate",home_id:null}}};
assert.equal(capabilityService.resolve(ctx).capability?.key,capability.key);
assert.ok(capabilityService.resolve(ctx).authority.allowed);
assert.ok(!capability.supports(parseSemanticFrame(text,"consumer")));
assert.ok(!capability.supports(parseSemanticFrame("Show occupancy and open the gate","facility")));
assert.ok(!capabilityService.canUse(capability.key,{actor:{id:"actor",role:"custom"},oisContext:scope,surface:"facility",scope:ctx.resolvedTurn.scope}).allowed);

const original=supabaseAdmin.from;
let mode="full", requests=[];
const houses=[{id:"a",estate_id:"estate"},{id:"b",estate_id:"estate"},{id:"c",estate_id:"estate"}];
supabaseAdmin.from=(table)=>{
  const q={table,filters:{}};requests.push(q);
  return {
    select(fields){q.fields=fields;return this},
    eq(k,v){q.filters[k]=v;return this},
    in(k,v){q.filters[k]=v;return this},
    maybeSingle(){return Promise.resolve({data:{status:mode==="denied"?"inactive":"active"}})},
    limit(){
      if(table==="homes")return Promise.resolve({data:mode==="empty"?[]:mode==="foreign"?[{id:"x",estate_id:"other"}]:houses});
      if(mode==="failure"||mode==="invitefailure"&&table==="invites")return Promise.resolve({error:{message:"unavailable"}});
      if(table==="invites")return Promise.resolve({data:mode==="expired"?[{home_id:"b",status:"pending",expires_at:new Date(Date.now()-1000).toISOString()}]:[{home_id:"b",status:"pending",expires_at:new Date(Date.now()+60000).toISOString()}]});
      return Promise.resolve({data:[{home_id:"a",status:"active"},{home_id:"a",status:"invited"},{home_id:"b",status:"invited"}]});
    }
  };
};
try{
  const result=async(c=ctx)=>capability.buildReadResponse(c,await capability.collectEvidence(c));
  const full=await result();
  assert.match(full.answer,/3 homes, 1 marked occupied, 1 pending activation, and 1 marked vacant/);
  assert.match(full.answer,/not physical presence/);
  assert.deepEqual(requests.map(r=>[r.table,r.fields,r.filters]),[
    ["estate_memberships","status",{estate_id:"estate",user_id:"actor"}],
    ["homes","id,estate_id",{estate_id:"estate"}],
    ["home_memberships","home_id,status",{home_id:["a","b","c"]}],
    ["invites","home_id,status,expires_at",{estate_id:"estate",home_id:["a","b","c"],status:"pending"}],
  ]);
  for(const value of ["failure","foreign","invitefailure"]){mode=value;const r=await result();assert.equal(r.status,"unavailable");assert.doesNotMatch(r.answer,/0 homes/);}
  mode="expired";assert.match((await result()).answer,/1 marked occupied, 0 pending activation, and 2 marked vacant/);
  mode="empty";assert.match((await result()).answer,/0 homes/);
  mode="denied";requests=[];assert.equal((await result()).status,"permission_restricted");assert.equal(requests.length,1);
  requests=[];assert.equal((await result({...ctx,oisContext:{...scope,estate_id:"other"}})).status,"permission_restricted");assert.equal(requests.length,0);
  console.log("PASS scoped Facility occupancy registry, fail-closed data and read-only projections");
} finally {supabaseAdmin.from=original}
