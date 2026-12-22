import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const {PGlite}=await import(process.env.PGLITE_MODULE||"@electric-sql/pglite");
const db=new PGlite();
const id=n=>`8aefd458-8096-407a-a89c-${String(n).padStart(12,"0")}`;
const [job,estate,home,resident,tech,other]=[1,2,3,4,5,6].map(id);
try{
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table maintenance_requests(id uuid primary key,estate_id uuid,home_id uuid,resident_id uuid,assigned_to text,status text,title text);
    create table homes(id uuid primary key,estate_id uuid);
    create table home_memberships(id uuid default gen_random_uuid(),home_id uuid,user_id uuid,status text,role text,permissions jsonb default '{}');
    create table estate_memberships(user_id uuid,estate_id uuid,role text,status text,permissions jsonb default '{}');
    create table users(id uuid primary key,estate_id uuid,home_id uuid,username text,full_name text,role text,account_status text,avatar_url text,profile_image_url text);
    create table dm_threads(id uuid primary key default gen_random_uuid(),estate_id uuid,home_id uuid,kind text,scope text,title text,
      user_a_id uuid,user_b_id uuid,created_by uuid,is_archived boolean default false,last_message_at timestamptz,updated_at timestamptz,
      constraint dm_threads_kind_chk check(kind in ('direct','group')));
    create table dm_thread_members(id uuid primary key default gen_random_uuid(),thread_id uuid,estate_id uuid,home_id uuid,user_id uuid,role text,is_active boolean,
      muted_until timestamptz,last_read_at timestamptz,joined_at timestamptz default clock_timestamp());
    create table dm_messages(id uuid primary key default gen_random_uuid(),thread_id uuid,estate_id uuid,home_id uuid,sender_id uuid,
      body text,message_type text,metadata jsonb,is_hidden boolean default false,created_at timestamptz default clock_timestamp(),updated_at timestamptz);
    grant select on all tables in schema public to service_role;
    grant update on maintenance_requests,dm_threads,dm_thread_members to service_role;
    grant insert,select on dm_messages to service_role;
  `);

  await db.query("insert into homes values($1,$2)",[home,estate]);
  await db.query("insert into users(id,account_status) values($1,'active'),($2,'active')",[resident,tech]);
  await db.query("insert into home_memberships(home_id,user_id,status,role) values($1,$2,'active','resident')",[home,resident]);
  await db.query("insert into estate_memberships(user_id,estate_id,role,status) values($1,$3,'maintenance_operator','active'),($2,$3,'resident','active')",[tech,resident,estate]);
  await db.query("insert into maintenance_requests values($1,$2,$3,$4,$5,'accepted','Test')",[job,estate,home,resident,tech]);
  for(const m of ["20261221173000_maintenance_communication_binding.sql","20261221174500_maintenance_communication_text_guard.sql","20261222073815_maintenance_voice_terminal_history_guard.sql"])await db.exec(readFileSync(new URL("../supabase/migrations/"+m,import.meta.url),"utf8"));
  await db.exec("set role service_role");
  const a=(await db.query("select accept_maintenance_communication_binding($1,$2,$3,$4) as id",[job,estate,home,tech])).rows[0].id;
  const thread=(await db.query("select open_maintenance_communication_thread($1,$2,$3,$4,$5) as id",[a,job,estate,home,resident])).rows[0].id;
  assert(a&&thread);
  const write=async ({call=id(10),scope=home,request=job,assignment=a,sender=tech,outcome="accepted",duration=12,when=new Date().toISOString()}={})=>(await db.query("select append_maintenance_voice_terminal_history($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) as ok",[call,thread,estate,scope,request,assignment,tech,resident,sender,outcome,when,duration])).rows[0].ok;
  for(const role of ["anon","authenticated"]){
    await db.exec("reset role;set role "+role);
    await assert.rejects(()=>write(),/permission denied/);
  }
  await db.exec("reset role;set role service_role");
  await assert.rejects(()=>db.query("insert into dm_messages(id,thread_id,estate_id,home_id,body,message_type,metadata) values($1,$2,$3,$4,'fake','system_call',$5)",[id(11),thread,estate,home,{call:{kind:"voice",mode:"standard",outcome:"accepted",callerId:tech,maintenanceRequestId:job,assignmentId:a}}]), /no longer authorized/);
  for(const mismatch of [{scope:other},{request:other},{assignment:other},{sender:other},{duration:301},{outcome:"missed",duration:8},{when:"2001-01-01T00:00:00Z"}])assert.equal(await write(mismatch),false);
  assert.equal(await write(),true);
  assert.equal(await write(),false);
  assert.equal(await write({call:id(12),outcome:"missed",duration:null,sender:resident}),true);
  const rows=(await db.query("select sender_id,message_type,metadata from dm_messages where thread_id=$1 order by id",[thread])).rows;
  assert.equal(rows.length,2);assert.equal(rows[0].sender_id,null);assert.equal(rows[0].message_type,"system_call");assert.equal(rows[0].metadata.call.durationSeconds,12);assert.equal(rows[0].metadata.call.assignmentId,a);
  // Normal service-role text remains accepted.
  await db.query("insert into dm_messages(id,thread_id,estate_id,home_id,sender_id,body,message_type,metadata) values($1,$2,$3,$4,$5,'test','text','{}')",[id(13),thread,estate,home,resident]);
  await db.query("update maintenance_requests set assigned_to=$1 where id=$2",[other,job]);
  assert.equal(await write({call:id(14)}),false);
  assert.equal((await db.query("select count(*)::int n from dm_messages")).rows[0].n,3);
  console.log("Atomic maintenance terminal history: exact current job, service-only RPC, direct system row denied, duplicate/reassignment denied, normal text preserved.");
}finally{await db.close();}
