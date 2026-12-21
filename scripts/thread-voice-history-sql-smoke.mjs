import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const {PGlite}=await import(process.env.PGLITE_MODULE || "@electric-sql/pglite");
const db=new PGlite();
const id=n=>`1463e353-67f6-4156-a648-${String(n).padStart(12,"0")}`;
try {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table homes(id uuid primary key,estate_id uuid not null);
    create table estate_memberships(user_id uuid,estate_id uuid,role text,status text,permissions jsonb default '{}',unique(user_id,estate_id));
    create table home_memberships(user_id uuid,home_id uuid references homes(id),role text,status text,permissions jsonb default '{}',unique(user_id,home_id));
    create table dm_threads(id uuid primary key,estate_id uuid,home_id uuid references homes(id),kind text,is_archived bool,user_a_id uuid,user_b_id uuid,last_message_at timestamptz,updated_at timestamptz);
    create table dm_thread_members(user_id uuid,thread_id uuid references dm_threads(id),estate_id uuid,home_id uuid,is_active bool);
    create table dm_messages(id uuid primary key,thread_id uuid references dm_threads(id),estate_id uuid not null,home_id uuid,sender_id uuid,body text not null,message_type text,metadata jsonb,created_at timestamptz,updated_at timestamptz);
    create table notifications(user_id uuid,estate_id uuid,home_id uuid,title text,message text,type text,payload jsonb,delivery_channel text,notification_key text,source_type text,source_id text,destination text,target jsonb,actionability text,attention_eligible bool,queue_eligible bool,acknowledgement_required bool);
    grant select, update, insert on all tables in schema public to service_role;
  `);
  for (const n of [0,10]) {
    const [estate,home,thread,facility,resident]=[1,2,3,4,5].map(i=>id(n+i));
    await db.exec(`
      insert into homes values ('${home}','${estate}');
      insert into estate_memberships(user_id,estate_id,role,status) values ('${facility}','${estate}','facility_manager','active'),('${resident}','${estate}','member','active');
      insert into home_memberships(user_id,home_id,role,status) values ('${resident}','${home}','owner','active');
      insert into dm_threads values ('${thread}','${estate}','${home}','direct',false,'${facility}','${resident}',null,null);
      insert into dm_thread_members values ('${facility}','${thread}','${estate}','${home}',true),('${resident}','${thread}','${estate}','${home}',true);
    `);
  }
  await db.exec(readFileSync(new URL("../supabase/migrations/20261218165500_standard_verified_thread_voice_history.sql",import.meta.url),"utf8"));
  await db.exec(readFileSync(new URL("../supabase/migrations/20261218190000_standard_voice_history_duration.sql",import.meta.url),"utf8"));
  async function append({call=100,n=0,caller=n+4,home=n+2,reason="missed",duration,at=new Date().toISOString()}={}) {
    return (await db.query(duration===undefined ? "select append_verified_thread_voice_history_v1($1,$2,$3,$4,$5,$6,$7,$8,$9) recorded" : "select append_verified_thread_voice_history_v2($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) recorded",
      [id(call),id(n+3),id(n+1),id(home),id(n+4),id(n+5),id(caller),reason,at,...(duration===undefined?[]:[duration])])).rows[0].recorded;
  }
  await db.exec(readFileSync(new URL("../supabase/migrations/20261221120500_private_missed_voice_alert_outbox.sql",import.meta.url),"utf8"));
  const qArgs=[100,3,1,2,5,201,202].map(id);
  const enqueue=(args=qArgs)=>db.query("select public.queue_private_missed_voice_alert($1,$2,$3,$4,$5,$6,$7,now()+interval '5 minutes') ok",args).then(r=>r.rows[0].ok);
  const claim=(args=qArgs,lease=203)=>db.query("select public.claim_private_missed_voice_alert($1,$2,$3,$4,$5,$6,$7,$8) ok",[...args,id(lease)]).then(r=>r.rows[0].ok);
  const finish=(lease=203,outcome="unknown")=>db.query("select public.finish_private_missed_voice_alert($1,$2,$3) ok",[id(100),id(lease),outcome]).then(r=>r.rows[0].ok);
  for(const role of ["anon","authenticated"]){
    await db.exec("set role "+role);
    await assert.rejects(()=>append(),/permission denied/);
    await assert.rejects(()=>enqueue(),/permission denied/);
    await assert.rejects(()=>claim(),/permission denied/);
    await assert.rejects(()=>finish(),/permission denied/);
    await assert.rejects(()=>append({reason:"accepted",duration:15}),/permission denied/);
    await db.exec("reset role");
  }
  await db.exec("set role service_role");
  assert.equal(await append({home:12}),false);
  assert.equal(await append({caller:14}),false);
  assert.equal(await append({reason:"connected"}),false);
  assert.equal(await append({at:"2000-01-01T00:00:00Z"}),false);
  assert.equal(await append(),true);
  assert.equal(await append({reason:"declined"}),false);
  assert.equal(await append({call:101,n:10,caller:15}),true);
  assert.equal(await append({call:102,n:10,caller:15,reason:"cancelled"}),true);
  assert.equal(await append({call:105,reason:"accepted",duration:18}),true);
  assert.equal(await append({call:105,reason:"accepted",duration:44}),false);
  assert.equal(await append({call:106,reason:"accepted",duration:301}),false);
  assert.equal(await append({call:106,reason:"missed",duration:10}),false);
  await assert.rejects(()=>db.query("select * from public.private_missed_voice_alert_outbox"),/permission denied/);
  assert.equal(await enqueue([105,...qArgs.slice(1)].map((x,i)=>i===0?id(x):x)),false,"answered call cannot enqueue");
  assert.equal(await enqueue(qArgs.map((x,i)=>i===4?id(4):x)),false,"caller is not recipient");
  assert.equal(await enqueue(qArgs.map((x,i)=>i===3?id(12):x)),false,"wrong home");
  assert.deepEqual((await Promise.all([enqueue(),enqueue()])).sort(),[false,true]);
  assert.equal(await claim(qArgs.map((x,i)=>i===5?id(500):x)),false,"wrong install");
  assert.equal(await claim(qArgs.map((x,i)=>i===6?id(501):x)),false,"wrong generation");
  assert.deepEqual((await Promise.all([claim(),claim(qArgs,204)])).sort(),[false,true]);
  assert.equal(await finish(499),false);
  assert.equal(await finish(203,"sensitive arbitrary error"),false);
  assert.equal(await finish()||await finish(204),true);
  assert.equal(await finish()||await finish(204),false,"ambiguous result never overwritten");
  assert.equal(await claim(qArgs,205),false,"unknown provider outcome is never retried");

  assert.equal(await append({call:107,n:10,caller:15,reason:"accepted",duration:27}),true);
  assert.equal(await append({call:107,n:10,caller:15,reason:"accepted",duration:27}),false);
  assert.equal(await append({call:101,n:10,caller:15}),false);
  await db.exec(`update estate_memberships set permissions='{"community.write":false}' where user_id='${id(4)}'`);
  assert.equal(await append({call:103}),false);
  await db.exec(`update home_memberships set status='suspended' where user_id='${id(15)}'`);
  assert.equal(await append({call:104,n:10}),false);
  const rows=(await db.query("select sender_id,metadata,message_type from dm_messages order by id")).rows;
  assert.deepEqual(rows.map(m=>[m.sender_id,m.message_type,m.metadata.call.mode,m.metadata.call.callerId,m.metadata.call.outcome]),[
    [null,"system_call","standard",id(4),"missed"],[null,"system_call","standard",id(15),"missed"],[null,"system_call","standard",id(15),"cancelled"],[null,"system_call","standard",id(4),"accepted"],[null,"system_call","standard",id(15),"accepted"],
  ]);
  assert.deepEqual(rows.map(m=>m.metadata.call.durationSeconds),[undefined,undefined,undefined,18,27]);
  const notifications=(await db.query("select user_id,home_id,payload,notification_key,target from notifications order by user_id")).rows;
  assert.deepEqual(notifications.map(r=>[r.user_id,r.home_id,r.payload.home_id,r.target.target_id,r.payload.push_ready]),[
    [id(5),id(2),id(2),id(3),false],[id(14),null,id(12),id(13),false],
  ]);
  assert.ok(notifications.every(row=>row.notification_key.startsWith("thread-voice:v1:")));
  const countMissed = async ({n=0,home=n+2,peer=n+4,through=null}={}) => (await db.query(`
    select count(*)::int count from dm_messages
    where thread_id=$1 and estate_id=$2 and home_id=$3 and sender_id is null and message_type='system_call'
      and metadata->'call'->>'kind'='voice' and metadata->'call'->>'mode'='standard' and metadata->'call'->>'outcome'='missed'
      and metadata->'call'->>'callerId'=$4 and ($5::timestamptz is null or created_at > $5)
    `,[id(n+3),id(n+1),id(home),id(peer),through])).rows[0].count;
  assert.equal(await countMissed(),1);
  assert.equal(await countMissed({peer:5}),0);
  assert.equal(await countMissed({home:12}),0);
  assert.equal(await countMissed({n:10,peer:15}),1);
  assert.equal(await countMissed({n:10,peer:14}),0);
  const viewed=(await db.query("select created_at::text from dm_messages where id=$1",[id(100)])).rows[0].created_at;
  assert.equal(await countMissed({through:viewed}),0);
  console.log("Standard voice SQL: scoped lockers, role revocation, service-only ACL, caller direction, idempotency and exact in-app route passed.");
} finally {await db.close();}
