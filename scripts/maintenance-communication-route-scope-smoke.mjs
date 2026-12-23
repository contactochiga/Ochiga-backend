import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const express=require("express");
function stub(path,exports){
  const id=require.resolve(path);
  require.cache[id]={id,filename:id,loaded:true,exports};
}
const allow=(req,res,next)=>next();
stub("../dist/middleware/auth.js",{
  requireAuth:(req,res,next)=>{
    const role=req.header("x-test-role");
    req.user={id:"staff",role,permissions:role==="maintenance_operator"?["support.read"]:role==="owner"?["community.read","community.write"]:role==="security_operator"?["visitors.manage"]:[]};
    next();
  },
  requirePermission:p=>(req,res,next)=>req.user.permissions.includes(p)?next():res.sendStatus(403),
});
stub("../dist/core/foundation/permissions.js",{hasPermission:(actor,permission)=>actor.permissions.includes(permission)});
stub("../dist/middleware/contextResolver.js",{resolveRequestContext:(req,res,next)=>{
  req.oisContext={estate_id:"test-estate",surface:req.header("x-test-surface")};
  next();
}});
stub("../dist/middleware/audit.js",{auditOnSuccess:()=>allow});
stub("../dist/services/maintenanceCommunicationActions.js",{jobTextProductionReadEnabled:()=>false,jobMessageEnabled:()=>process.env.JOB_ROUTE_TEST==="on"});
stub("../dist/services/maintenanceCommunicationPilot.js",{maintenanceCommunicationPilot:()=>({estate:"test-estate",home:"home",technician:"staff"})});
let authority=true, securityAuthority=true;
stub("../dist/services/securityDeskCommunication.js",{activeSecurityDesk:async(estate,actor)=>securityAuthority&&estate==="test-estate"&&actor==="staff"?{id:actor}:null});
stub("../dist/services/maintenanceAuthority.js",{hasActiveMaintenanceAuthority:async()=>authority});
const handlers=["createOrGetDirectThread","listInbox","listModerationReports","listResidents","listThreadMessages",
  "markThreadRead","pingPresence","reportMessage","resolveModerationReport","sendMessage","setThreadArchived","uploadMessageMedia"];
stub("../dist/controllers/messagesController.js",Object.fromEntries(handlers.map(h=>[h,(req,res)=>res.json({handler:h,maintenanceOnly:res.locals.maintenanceMessagesOnly===true,...(res.locals.securityMessagesOnly?{securityOnly:true}:{})})])));
const server=express().use(require("../dist/routes/messages.js").default).listen(0,"127.0.0.1");
await new Promise((resolve,reject)=>server.once("listening",resolve).once("error",reject));
try{
  const request=(path,method="GET",role="maintenance_operator",surface="facility")=>fetch("http://127.0.0.1:"+server.address().port+path,{method,headers:{"x-test-role":role,"x-test-surface":surface}});
  delete process.env.JOB_ROUTE_TEST;
  assert.equal((await request("/inbox")).status,403);
  process.env.JOB_ROUTE_TEST="on";
  assert.deepEqual(await (await request("/inbox")).json(),{handler:"listInbox",maintenanceOnly:true});
  assert.deepEqual(await (await request("/thread/job/messages","POST")).json(),{handler:"sendMessage",maintenanceOnly:true});
  assert.deepEqual(await (await request("/thread/job/read","POST")).json(),{handler:"markThreadRead",maintenanceOnly:true});
  for(const [path,method] of [["/thread/direct","POST"],["/residents","GET"],["/media/upload","POST"],["/thread/job/archive","POST"]]){
    assert.equal((await request(path,method)).status,403);
  }
  assert.equal((await request("/inbox","GET","maintenance_operator","consumer")).status,403);
  assert.deepEqual(await (await request("/inbox","GET","security_operator")).json(),{handler:"listInbox",maintenanceOnly:false,securityOnly:true});
  assert.deepEqual(await (await request("/thread/desk/messages","POST","security_operator")).json(),{handler:"sendMessage",maintenanceOnly:false,securityOnly:true});
  for(const [path,method] of [["/thread/direct","POST"],["/residents","GET"],["/media/upload","POST"],["/thread/desk/archive","POST"]])assert.equal((await request(path,method,"security_operator")).status,403);
  assert.equal((await request("/inbox","GET","security_operator","consumer")).status,403);
  securityAuthority=false;
  assert.equal((await request("/inbox","GET","security_operator")).status,403);
  authority=false;
  assert.equal((await request("/inbox")).status,403);
  assert.deepEqual(await (await request("/inbox","GET","owner")).json(),{handler:"listInbox",maintenanceOnly:false});
}finally{await new Promise(resolve=>server.close(resolve));}
console.log("Maintenance messaging router: job-only staff scope, no access to general residents/direct/media/archive.");
