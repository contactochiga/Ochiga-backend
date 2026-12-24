import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
import {createRequire} from "node:module";
const realRequire=createRequire(import.meta.url);
let calls=[],rows={},events=[],provision=[],inviteDelivery=0;
const ok = data=>({data,error:null});
function reset(){
 calls=[];events=[];provision=[];inviteDelivery=0;
 rows={homes:[{id:"home",estate_id:"estate",resident_id:"resident",name:"Unit"}],estate_memberships:[{id:"manager-role",estate_id:"estate",user_id:"manager",role:"facility_manager",status:"active"},{id:"resident-role",estate_id:"estate",user_id:"resident",role:"owner",status:"active",permissions:{"staff.manage":true}}],home_memberships:[{id:"resident-home",home_id:"home",user_id:"resident",role:"guest",status:"active"}],users:[{id:"resident",email:"resident@fixture.invalid",full_name:"Resident"}],estates:[{id:"estate",name:"Test estate"}],invites:[],estate_buildings:[]};
}
const db={from(table){
 const op={table,action:"select",filters:[],payload:null}; calls.push(op);
 const q={
 select(){return q},eq(k,v){op.filters.push([k,v]);return q},is(k,v){return q.eq(k,v)},in(k,v){op.filters.push([k,v]);return q},order(){return q},limit(){return q},
 insert(payload){op.action="insert";op.payload=payload;return q},update(payload){op.action="update";op.payload=payload;return q},delete(){op.action="delete";return q},
 upsert(payload){op.action="upsert";op.payload=payload;throw new Error("Unexpected upsert")},
 async single(){return execute(true)},async maybeSingle(){return execute(true)},then(resolve,reject){return Promise.resolve(execute(false)).then(resolve,reject)}
 };
 function execute(single){
  const data=rows[table]||[];let matches=data.filter(row=>op.filters.every(([k,v])=>Array.isArray(v)?v.includes(row[k]):row[k]===v));
  if(op.action==="insert"){const r={id:"synthetic-"+table,...op.payload};data.push(r);rows[table]=data;matches=[r]}
  if(op.action==="update"){matches.forEach(row=>Object.assign(row,op.payload))}
  if(op.action==="delete"){rows[table]=data.filter(row=>!matches.includes(row))}
  return ok(single?matches[0]||null:matches);
 }
 return q;
},async rpc(name,args){calls.push({table:"rpc",action:name,payload:args});return ok([{user_id:"resident"}])}};
const stubs={
 "../supabase/supabaseClient":{supabaseAdmin:db},
 "../services/homeServiceProvisioning":{provisionHomeServices:async p=>{provision.push(p);return {provisionedKeys:[]}},verifiedServiceResident:async(e,h,r)=>rows.home_memberships.some(m=>m.home_id===h&&m.user_id===r&&m.status==="active")&&rows.estate_memberships.some(m=>m.estate_id===e&&m.user_id===r&&m.status==="active")?r:null},
 "../services/serviceRegistryEvents":{emitServiceRegistryEvent:async p=>events.push(p)},
 "../services/estateMembershipRoles":{rankOfMembershipRole:role=>["owner","facility_manager"].includes(role)?90:0},
 "../services/NotificationService":{NotificationService:{sendToUser:async()=>{}}},
 "../services/residentInviteEmailService":{sendResidentInviteEmail:async()=>{inviteDelivery++;return {delivered:true}}},
 "../config/publicUrls":{buildConsumerHomeInviteUrl:()=> "https://fixture.invalid/invite"},
 "../core/foundation/householdPermissions":{HOUSEHOLD_PERMISSION_KEYS:[],householdDeniedPermissions:()=>[]},
 "../core/foundation/permissions":{permissionsForRole:()=>[]},
 "./homeUsers.controller":{},
 "../services/residentInviteActivationService":{},
 qrcode:{toDataURL:async()=> "data:fixture"},
};
const load=file=>{
 const exports={}; const js=ts.transpileModule(fs.readFileSync(file,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,esModuleInterop:true}}).outputText;
 new Function("exports","require",js)(exports,name=>name==="crypto"?realRequire(name):name in stubs?stubs[name]:{});return exports;
};
const fc=load("src/controllers/facility.controller.ts"),hc=load("src/controllers/homeUsers.controller.ts"),ic=load("src/services/invitesService.ts");
function res(){return {statusCode:200,status(code){this.statusCode=code;return this},json(data){this.data=data;return this}}}
const manager={id:"manager",role:"facility_manager"};
const call=async(handler,body,params={homeId:"home"})=>{const response=res();await handler({user:manager,body,params},response);return response};
const writes=()=>calls.filter(c=>c.action!=="select");
reset();assert.equal((await call(fc.createHome,{estate_id:"estate",name:"Other",resident_id:"resident"})).statusCode,409);assert.equal(writes().length,0);
reset();assert.equal((await call(fc.updateHome,{resident_id:"different",name:"new"})).statusCode,409);assert.equal(writes().length,0);
reset();assert.equal((await call(fc.updateHome,{resident_id:"resident",name:"Renamed"})).statusCode,200);assert.deepEqual(writes().map(x=>x.table),["homes"]);assert.equal(provision.length,0);assert.ok(!("resident_id" in writes()[0].payload));
reset();assert.equal((await call(fc.updateHome,{electricity_meter:"TEST"})).statusCode,200);assert.equal(provision[0].residentId,"resident");assert.equal(rows.home_memberships[0].role,"guest");assert.ok(!writes().some(x=>["home_memberships","estate_memberships","users"].includes(x.table)));
reset();rows.home_memberships[0].status="disabled";assert.equal((await call(fc.updateHome,{electricity_meter:"TEST"})).statusCode,200);assert.equal(provision[0].residentId,null);
reset();assert.equal((await call(hc.inviteHomeUser,{email:"resident@fixture.invalid",role:"resident",estate_id:"different"})).statusCode,400);assert.equal(writes().length,0);
reset();assert.equal((await call(hc.inviteHomeUser,{email:"resident@fixture.invalid",role:"resident"})).statusCode,409);assert.equal(writes().length,0);
reset();rows.home_memberships=[];const inv=await call(hc.inviteHomeUser,{email:"resident@fixture.invalid",role:"resident"});assert.equal(inv.statusCode,200);assert.equal(rows.estate_memberships[1].role,"owner");assert.deepEqual(rows.estate_memberships[1].permissions,{"staff.manage":true});assert.equal(rows.home_memberships[0].status,"invited");assert.ok(!writes().some(x=>x.table==="estate_memberships"));assert.equal(inviteDelivery,1);
reset();rows.home_memberships=[];rows.estate_memberships[1].status="suspended";assert.equal((await call(hc.inviteHomeUser,{email:"resident@fixture.invalid",role:"resident"})).statusCode,409);assert.equal(writes().length,0);
reset();rows.home_memberships[0].status="invited";assert.equal((await call(hc.updateHomeUser,{status:"active"},{membershipId:"resident-home"})).statusCode,409);assert.equal(writes().length,0);
reset();assert.equal((await call(hc.updateHomeUser,{email:"attacker@fixture.invalid"},{membershipId:"resident-home"})).statusCode,400);assert.equal(writes().length,0);
reset();rows.invites.push({id:"invite",invited_email:"resident@fixture.invalid",status:"pending",estate_id:"estate",home_id:"home",token_hash:"synthetic-hash",expires_at:new Date(Date.now()+60000).toISOString()});assert.deepEqual(await ic.acceptInvite({inviteId:"invite",userId:"resident",userEmail:"resident@fixture.invalid"}),{ok:true});assert.deepEqual(writes().map(x=>x.table),["rpc"]);assert.equal(writes()[0].payload.p_existing_user_id,"resident");
console.log("PASS 12 isolated registration and invitation API scenarios: role preservation, exact scope, no direct grant or identity edit");
