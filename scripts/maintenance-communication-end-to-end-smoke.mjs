import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const require=createRequire(import.meta.url);
const express=require("express");
const {PGlite}=await import(process.env.PGLITE_MODULE||"@electric-sql/pglite");
const db=new PGlite();
const production=process.argv.includes("--production-text");
delete process.env.OYI_MAINTENANCE_COMMUNICATION_PRODUCTION_TEXT_ENABLED;
delete process.env.OYI_MAINTENANCE_COMMUNICATION_PILOT;
const id=n=>`8aefd458-8096-407a-a89c-${String(n).padStart(12,"0")}`;
const [job,estate,home,resident,tech,replacement,intruder,direct]=[1,2,3,4,5,6,7,8].map(id);
const key=s=>{assert.match(s,/^[a-z_][a-z_0-9]*$/);return '"'+s+'"';};
function stub(path,exports){
  const f=require.resolve(path);
  require.cache[f]={id:f,filename:f,loaded:true,exports};
}
function builder(table){
  let select="*",count=false,limit=null,method="select",payload=null;
  const clauses=[],params=[],sort=[];
  const val=v=>{params.push(v);return "$"+params.length;};
  async function run(cardinality){
    if(table==="user_presence")return {data:cardinality==="many"?[]:null,error:null};
    try{
      const where=clauses.length?" where "+clauses.join(" and "):"";
      const projection=select==="*"?"*":select.split(",").map(c=>key(c.trim())).join(",");
      const source="public."+key(table);
      let sql;
      if(method==="select"){
        sql="select "+(count?"count(*)::int as count":projection)+" from "+source+where;
        if(!count&&sort.length)sql+=" order by "+sort.join(",");
        if(!count&&limit!==null)sql+=" limit "+Number(limit);
      }else if(method==="insert"){
        const cols=Object.keys(payload);
        const vs=Object.values(payload).map(v=>val(v&&typeof v==="object"?JSON.stringify(v):v));
        sql=`insert into ${source} (${cols.map(key).join(",")}) values (${vs.join(",")}) returning ${projection}`;
      }else if(method==="update"){
        const sets=Object.entries(payload).map(([k,v])=>key(k)+"="+val(v));
        sql=`update ${source} set ${sets.join(",")}${where} returning ${projection}`;
      }else throw Error("unexpected query method");
      const result=await db.query(sql,params);
      const rows=result.rows.map(row=>Object.fromEntries(Object.entries(row).map(([k,v])=>[k,v instanceof Date?v.toISOString():v])));
      if(count)return {data:null,error:null,count:rows[0].count};
      if(cardinality==="single"&&rows.length!==1||cardinality==="maybe"&&rows.length>1)throw Error("fixture cardinality mismatch");
      return {data:cardinality==="many"?rows:rows[0]??null,error:null};
    }catch(error){return {data:null,error};}
  }
  return {select(s,o){select=s??"*";count=o?.count==="exact";return this;},
    eq(k,v){clauses.push(key(k)+"="+val(v));return this;},
    neq(k,v){clauses.push(key(k)+"<>"+val(v));return this;},
    gt(k,v){clauses.push(key(k)+">"+val(v));return this;},
    is(k,v){assert.equal(v,null);clauses.push(key(k)+" is null");return this;},
    in(k,vs){clauses.push(vs.length?key(k)+" in ("+vs.map(val).join(",")+")":"false");return this;},
    order(k,opt){sort.push(key(k)+(opt?.ascending===false?" desc":" asc")+(opt?.nullsFirst===false?" nulls last":""));return this;},
    limit(n){limit=n;return this;},
    insert(p){method="insert";payload=p;return this;},
    upsert(p){assert.equal(table,"user_presence");method="insert";payload=p;return this;},
    update(p){method="update";payload=p;return this;},
    maybeSingle(){return run("maybe");},single(){return run("single");},then(resolve,reject){return run("many").then(resolve,reject);}};
}
const alerts=[];
stub("../dist/supabase/supabaseClient.js",{supabaseAdmin:{from:builder,async rpc(name,args){
  const names={accept_maintenance_communication_binding:["p_request","p_estate","p_home","p_technician"],
    open_maintenance_communication_thread:["p_assignment","p_request","p_estate","p_home","p_actor"]};
  try{const {rows}=await db.query("select public."+key(name)+"("+names[name].map((_,i)=>"$"+(i+1)).join(",")+") result",names[name].map(k=>args[k]));
    return {data:rows[0].result,error:null};}catch(error){return {data:null,error};}
}}});
stub("../dist/services/NotificationService.js",{NotificationService:{async sendToUser(receiver,payload){alerts.push({receiver,thread:payload.payload.threadId});}}});
stub("../dist/services/s3Service.js",{uploadToS3:()=>{throw Error("no uploads in test");}});
stub("../dist/realtime/io.js",{getIO:()=>null});
const identity={
  resident:{id:resident,username:"Test resident",permissions:["support.read","community.read","community.write"]},
  technician:{id:tech,username:"Test technician",permissions:["support.read"]},
  replacement:{id:replacement,username:"Test replacement",permissions:["support.read"]},
  intruder:{id:intruder,username:"Test outsider",permissions:["support.read"]},
};
const testAuth=(req,res,next)=>{const name=req.header("x-smoke-seat");req.user=identity[name];req.testSeat=name;if(!req.user)return res.sendStatus(401);next();};
const scope=(req,_res,next)=>{req.oisContext={estate_id:estate,home_id:req.testSeat==="resident"?(req.header("x-smoke-home")||home):null,
  surface:req.testSeat==="resident"?"consumer":"facility"};next();};
const permit=p=>(req,res,next)=>req.user.permissions.includes(p)?next():res.sendStatus(403);
stub("../dist/middleware/auth.js",{requireAuth:testAuth,requirePermission:permit});
stub("../dist/middleware/contextResolver.js",{resolveRequestContext:scope});
stub("../dist/middleware/audit.js",{auditOnSuccess:()=>(_req,_res,next)=>next()});
const {maintenanceCommunicationAction}=require("../dist/services/maintenanceCommunicationActions.js");
const {readExactMaintenanceCard}=require("../dist/oyi-core/domains/maintenance/maintenanceCardHydration.js");
const app=express().use(express.json());
app.use("/messages",require("../dist/routes/messages.js").default);
app.get("/oyi/runtime/maintenance/:requestId/card",testAuth,scope,async(req,res)=>{
 const result=await readExactMaintenanceCard({requestId:req.params.requestId,actorId:req.user.id,context:{...req.oisContext,actor_id:req.user.id,permissions:req.user.permissions}});
 res.status(result.status).json(result.body);
});
app.post("/facility/maintenance/:id/communication/accept",testAuth,scope,permit("support.read"),maintenanceCommunicationAction("accept","facility"));
app.post("/facility/maintenance/:id/communication/thread",testAuth,scope,permit("support.read"),maintenanceCommunicationAction("thread","facility"));
app.post("/maintenance/:id/communication/thread",testAuth,scope,permit("support.read"),permit("community.write"),maintenanceCommunicationAction("thread","consumer"));
let server;
try{
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table maintenance_requests(id uuid primary key,estate_id uuid,home_id uuid,resident_id uuid,assigned_to text,status text,title text,
      room_id uuid,description text,category text,priority text,created_at timestamptz default now(),updated_at timestamptz default now(),
      scheduled_at timestamptz,scheduled_end_at timestamptz,appointment_status text,accepted_at timestamptz,completed_at timestamptz,verified_at timestamptz,closed_at timestamptz,cancelled_at timestamptz);
    create table maintenance_request_timeline(id uuid default gen_random_uuid(),maintenance_request_id uuid,estate_id uuid,action text,from_status text,to_status text,created_at timestamptz default now());
    create table homes(id uuid primary key,estate_id uuid);
    create table home_memberships(id uuid default gen_random_uuid(),home_id uuid,user_id uuid,status text,role text);
    create table estate_memberships(user_id uuid,estate_id uuid,role text,status text,maintenance_specialization text);
    create table users(id uuid primary key,estate_id uuid,home_id uuid,username text,full_name text,role text,account_status text,avatar_url text,profile_image_url text);
    create table dm_threads(id uuid primary key default gen_random_uuid(),estate_id uuid,home_id uuid,kind text,scope text,title text,
      user_a_id uuid,user_b_id uuid,created_by uuid,is_archived boolean default false,last_message_at timestamptz,updated_at timestamptz,
      constraint dm_threads_kind_chk check(kind in ('direct','group')));
    create table dm_thread_members(id uuid primary key default gen_random_uuid(),thread_id uuid,estate_id uuid,home_id uuid,user_id uuid,role text,is_active boolean,
      muted_until timestamptz,last_read_at timestamptz,joined_at timestamptz default clock_timestamp());
    create table dm_messages(id uuid primary key default gen_random_uuid(),thread_id uuid,estate_id uuid,home_id uuid,sender_id uuid,
      body text,message_type text,metadata jsonb,is_hidden boolean default false,created_at timestamptz default clock_timestamp());
    grant select on all tables in schema public to service_role;
    grant update on maintenance_requests,dm_threads,dm_thread_members,home_memberships,estate_memberships to service_role;
    grant insert,select on dm_messages to service_role;
  `);
  await db.query("insert into homes values($1,$2)",[home,estate]);
  await db.query("insert into home_memberships(home_id,user_id,status,role) values($1,$2,'active','resident')",[home,resident]);
  await db.query("insert into estate_memberships(user_id,estate_id,role,status) values($1,$4,'maintenance_operator','active'),($2,$4,'maintenance_operator','active'),($3,$4,'maintenance_operator','active')",[tech,replacement,intruder,estate]);
  for(const [key,x] of Object.entries(identity)){
    await db.query("insert into users(id,estate_id,home_id,username,full_name,role,account_status) values($1,$2,$3,$4,$4,$5,'active')",
      [x.id,estate,key==="resident"?home:null,x.username,key==="resident"?"resident":"maintenance_operator"]);
  }
  await db.query("insert into maintenance_requests(id,estate_id,home_id,resident_id,assigned_to,status,title) values($1,$2,$3,$4,$5,'accepted','Electrical issue')",[job,estate,home,resident,tech]);
  await db.query("insert into dm_threads(id,estate_id,home_id,kind,scope,user_a_id,user_b_id,created_by) values($1,$2,$3,'direct','home',$4,$5,$4)",[direct,estate,home,resident,tech]);
  await db.query("insert into dm_thread_members(thread_id,estate_id,home_id,user_id,role,is_active) values($1,$2,$3,$4,'member',true),($1,$2,$3,$5,'member',true)",[direct,estate,home,resident,tech]);
  for(const m of ["20261221173000_maintenance_communication_binding.sql","20261221174500_maintenance_communication_text_guard.sql"])await db.exec(readFileSync(new URL("../supabase/migrations/"+m,import.meta.url),"utf8"));
  await db.exec("set role service_role");
  server=app.listen(0,"127.0.0.1");
  await new Promise((r,j)=>server.once("listening",r).once("error",j));
  const request=async(seat,path,body,homeOverride)=>{
    const method=body===undefined?"GET":"POST";
    const r=await fetch("http://127.0.0.1:"+server.address().port+path,{method,
      headers:{"x-smoke-seat":seat,"content-type":"application/json",...(homeOverride?{"x-smoke-home":homeOverride}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:r.status,body:await r.json().catch(()=>null)};
  };
  const base="/maintenance/"+job+"/communication/thread";
  const staff="/facility/maintenance/"+job+"/communication/";
  const expect=async(p,status)=>{const r=await p;assert.equal(r.status,status,JSON.stringify(r));return r.body;};
  delete process.env.OYI_MAINTENANCE_COMMUNICATION_MESSAGE_ENABLED;
  await expect(request("resident",base,{}),404);
  process.env.OYI_MAINTENANCE_COMMUNICATION_MESSAGE_ENABLED="true";
  process.env.OYI_MAINTENANCE_COMMUNICATION_READ_ENABLED="true";
const pilotFor=(seat,from=Date.now()-60000,to=Date.now()+60000)=>[estate,home,job,resident,seat,new Date(from).toISOString(),new Date(to).toISOString()].join(",");
if(production){
    await expect(request("resident",base,{}),404);
    process.env.OYI_MAINTENANCE_COMMUNICATION_PRODUCTION_TEXT_ENABLED="true";
  }else process.env.OYI_MAINTENANCE_COMMUNICATION_PILOT=pilotFor(tech);
  await expect(request("resident",base,{}),409);
  await expect(request("resident",base,{},id(90)),404);
  await expect(request("intruder",staff+"accept",{}),404);
  await db.query("update maintenance_requests set assigned_to=$2 where id=$1",[job,"Old Technician Display Name"]);
  await expect(request("technician",staff+"accept",{}),404);
  await db.query("update maintenance_requests set assigned_to=$2 where id=$1",[job,tech]);
  await expect(request("technician",staff+"accept",{}),200);
  const a=(await expect(request("resident",base,{}),200)).thread_id;
  assert.ok(a);assert.notEqual(a,direct);
  assert.equal((await expect(request("technician",staff+"thread",{}),200)).thread_id,a);
  if(production){
    const url="/oyi/runtime/maintenance/"+job+"/card";
    const r=await expect(request("resident",url),200);
    assert.equal(r.card.request_id,job);assert.equal(r.card.contact.id,tech);assert.deepEqual(r.card.communication,{message:true,call:false});
    assert.equal((await expect(request("technician",url),200)).card.contact.id,tech);
    await expect(request("intruder",url),404);
    await expect(request("resident",url,undefined,id(90)),404);
  }
  const threadURL="/messages/thread/"+a+"/messages";
  const send=(seat,text)=>request(seat,threadURL,{body:text});
  await expect(send("resident","The breaker trips when I turn the light on."),200);
  await expect(send("technician","I will inspect the switch first."),200);
  assert.deepEqual(alerts,[{receiver:tech,thread:a},{receiver:resident,thread:a}]);
  for(const seat of ["resident","technician"]){
    const {messages}=await expect(request(seat,threadURL),200);
    assert.deepEqual(messages.map(m=>m.body),["The breaker trips when I turn the light on.","I will inspect the switch first."]);
    const inbox=(await expect(request(seat,"/messages/inbox"),200)).threads;
    assert.equal(inbox.find(t=>t.id===a).context.title,"Electrical issue");
    assert.equal(inbox.find(t=>t.id===a).context.contact_state,"active");
    if(seat==="technician")assert.deepEqual(inbox.map(t=>t.id),[a]);
  }
  await expect(request("technician","/messages/thread/"+direct+"/messages"),404);
  await expect(request("intruder",threadURL),403);
  await expect(request("resident",threadURL,{body:"attachment",metadata:{caption:"no media"}}),400);
  await db.query("update maintenance_requests set assigned_to=$2 where id=$1",[job,replacement]);
  await expect(send("resident","Do not deliver this to the former technician."),409);
  await expect(send("technician","Former technician cannot send."),409);
  assert.equal((await expect(request("resident","/messages/inbox"),200)).threads.find(t=>t.id===a).context.contact_state,"history_only");
  if(production){
    await expect(request("resident",base,{}),409);
    await expect(request("intruder",staff+"accept",{}),404);
    assert.equal((await expect(request("technician","/messages/inbox"),200)).threads.find(t=>t.id===a).context.contact_state,"history_only");
    await expect(request("resident",threadURL,undefined,id(90)),403);
  }else{
    await expect(request("replacement",staff+"accept",{}),404);
    await expect(request("resident",base,{}),404);
    // An independent, explicitly authorized test window is required for a new technician.
    process.env.OYI_MAINTENANCE_COMMUNICATION_PILOT=pilotFor(replacement);
  }
  await expect(request("replacement",staff+"accept",{}),200);
  const next=(await expect(request("resident",base,{}),200)).thread_id;
  assert.notEqual(next,a);
  await expect(send("replacement","Cannot reach the old thread."),403);
  if(production){
    const projection=await require("../dist/services/maintenanceCommunicationActions.js").projectMaintenanceCommunication([{id:job,estate_id:estate,home_id:home,resident_id:resident,assigned_to:replacement,status:"accepted"}],resident,estate,"consumer");
    assert.deepEqual(projection.get(job),{can_accept:false,can_message:true,can_call:false});
    const url="/oyi/runtime/maintenance/"+job+"/card";
    await expect(request("technician",url),404);assert.equal((await expect(request("resident",url),200)).card.contact.id,replacement);
    assert.deepEqual((await expect(request("resident",url),200)).card.communication,{message:true,call:false});
  }
  await expect(request("replacement","/messages/thread/"+next+"/messages",{body:"I am the new assigned technician."}),200);
  assert.deepEqual(alerts.at(-1),{receiver:resident,thread:next});
  assert.equal(alerts.length,3);
  if(production){
    // Membership loss invalidates the exact participant, regardless of a current binding.
    await db.query("update estate_memberships set status='inactive' where user_id=$1",[replacement]);
    await expect(request("replacement","/messages/thread/"+next+"/messages"),403);
    await expect(request("resident","/messages/thread/"+next+"/messages",{body:"Not after role loss."}),409);
    await expect(request("resident",base,{}),404);
    await db.query("update estate_memberships set status='active' where user_id=$1",[replacement]);
    await db.query("update home_memberships set status='inactive' where user_id=$1",[resident]);
    await expect(request("resident","/messages/thread/"+next+"/messages"),403);
    await expect(request("replacement","/messages/thread/"+next+"/messages",{body:"Not after resident removal."}),409);
    await db.query("update home_memberships set status='active' where user_id=$1",[resident]);
    await db.query("update maintenance_requests set status='completed' where id=$1",[job]);
    await expect(request("resident","/messages/thread/"+next+"/messages",{body:"Not after completion."}),409);
    assert.deepEqual((await expect(request("resident","/oyi/runtime/maintenance/"+job+"/card"),200)).card.communication,{message:false,call:false});
    assert.equal((await expect(request("resident","/messages/inbox"),200)).threads.find(t=>t.id===next).context.contact_state,"history_only");
  }
  assert.equal((await db.query("select count(*)::int as n from dm_messages")).rows[0].n,3);
  console.log("Combined job messaging: real Express message routes + local Postgres migrations; exact participants, two-way text, inbox history and reassignment passed.");
}finally{
  if(server)await new Promise(r=>server.close(r));
  await db.close();
}
