import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const fixture=[
 {estate_id:"a",user_id:"manager",status:"active",role:"facility_manager"},
 {estate_id:"a",user_id:"resident",status:"active",role:"resident"},
 {estate_id:"a",user_id:"inactive",status:"inactive",role:"facility_manager"},
 {estate_id:"b",user_id:"other",status:"active",role:"admin"},
 {estate_id:"a",user_id:"tech",status:"active",role:"maintenance_operator"},
 {estate_id:"a",user_id:"finance",status:"active",role:"finance_operator"}
];
let unavailable=false;
let calls=0;
const db=require.resolve("../dist/supabase/supabaseClient.js");
require.cache[db]={id:db,filename:db,loaded:true,exports:{supabaseAdmin:{from(table){
 assert.equal(table,"estate_memberships");calls++;
 const filters={};const q={select(fields){assert.equal(fields,"role");return q;},eq(k,v){filters[k]=v;return q;},then(resolve){assert.deepEqual(Object.keys(filters).sort(),["estate_id","status","user_id"]);resolve(unavailable?{error:{message:"unavailable"}}:{data:fixture.filter(row=>Object.entries(filters).every(([k,v])=>row[k]===v))});}};return q;
}}}};
const {hasActiveMaintenanceAuthority}=require("../dist/services/maintenanceAuthority.js");
for(const [estate,user,expected] of [["a","manager",true],["a","tech",true],["a","resident",false],["a","inactive",false],["a","other",false],["a","finance",false],["b","other",true],["a","missing",false]])assert.equal(await hasActiveMaintenanceAuthority(estate,user),expected,user);
const before=calls;assert.equal(await hasActiveMaintenanceAuthority("","manager"),false);assert.equal(await hasActiveMaintenanceAuthority("a",""),false);assert.equal(calls,before);
unavailable=true;await assert.rejects(()=>hasActiveMaintenanceAuthority("a","manager"),/authority lookup unavailable/);
console.log("Maintenance Facility authority regression passed");
