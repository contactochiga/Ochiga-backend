import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const {PGlite} = await import(process.env.PGLITE_MODULE || "@electric-sql/pglite");
const db = new PGlite();
const id = n => `240b028a-6d9f-41b1-a333-${String(n).padStart(12,"0")}`;
const [job,estate,home,resident,technician,newTech,wrongHome,otherJob] = [1,2,3,4,5,6,7,8].map(id);
const accept = async (request=job, e=estate,h=home,t=technician) =>
  (await db.query("select public.accept_maintenance_communication_binding($1,$2,$3,$4) id",[request,e,h,t])).rows[0].id;
const open = async (assignment,request=job,e=estate,h=home,actor=resident) =>
  (await db.query("select public.open_maintenance_communication_thread($1,$2,$3,$4,$5) id",[assignment,request,e,h,actor])).rows[0].id;
try {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table maintenance_requests (id uuid primary key, estate_id uuid, home_id uuid,
      resident_id uuid, assigned_to uuid, status text, title text);
    create table homes (id uuid primary key, estate_id uuid);
    create table home_memberships (home_id uuid, user_id uuid, status text);
    create table estate_memberships (estate_id uuid, user_id uuid, status text, role text);
    create table dm_threads (id uuid default gen_random_uuid() primary key, estate_id uuid, home_id uuid,
      scope text, kind text, user_a_id uuid, user_b_id uuid, created_by uuid, title text, is_archived boolean default false,
      constraint dm_threads_kind_chk check (kind in ('direct','group')));
    create unique index direct_pair on dm_threads(estate_id,home_id,user_a_id,user_b_id) where kind='direct';
    create table dm_thread_members(thread_id uuid, estate_id uuid, home_id uuid, user_id uuid, role text, is_active boolean);
  `);
  await db.query("insert into maintenance_requests values($1,$2,$3,$4,$5,'accepted','Electrical issue'),($6,$2,$3,$4,$5,'accepted','Plumbing issue')",[job,estate,home,resident,technician,otherJob]);
  await db.query("insert into homes values($1,$2)",[home,estate]);
  await db.query("insert into home_memberships values($1,$2,'active')",[home,resident]);
  await db.query("insert into estate_memberships values($1,$2,'active','maintenance_operator'),($1,$3,'active','maintenance_operator')",[estate,technician,newTech]);
  await db.query("insert into dm_threads(estate_id,home_id,scope,kind,user_a_id,user_b_id,created_by) values($1,$2,'home','direct',$3,$4,$3)",[estate,home,resident,technician]);
  await db.exec(readFileSync(new URL("../supabase/migrations/20261221173000_maintenance_communication_binding.sql",import.meta.url),"utf8"));
  for(const role of ["anon","authenticated"]){
    await db.exec("set role "+role);
    await assert.rejects(accept(),/permission denied/);
    await assert.rejects(open(id(99)),/permission denied/);
    await assert.rejects(db.query("select * from maintenance_communication_bindings"),/permission denied/);
    await db.exec("reset role");
  }
  await db.exec("set role service_role");
  await assert.rejects(db.query("delete from maintenance_communication_bindings"),/permission denied/);
  assert.equal(await open(id(99)),null,"accepted job status is not acceptance by assignee");
  assert.equal(await accept(job,estate,home,resident),null,"cannot accept on behalf of technician");
  assert.equal(await accept(job,estate,wrongHome),null,"wrong home");
  const a = await accept();
  assert.ok(a);
  assert.equal(await accept(),a);
  assert.equal(await open(a,otherJob),null);
  assert.equal(await open(a,job,estate,home,newTech),null);
  const [t,again] = await Promise.all([open(a),open(a,job,estate,home,technician)]);
  assert.ok(t);
  assert.equal(again,t,"retry uses same job thread");
  const t2=await open(await accept(otherJob),otherJob);
  assert.ok(t2);
  assert.notEqual(t,t2,"two jobs for same pair are distinct");
  await db.exec("reset role");
  assert.deepEqual((await db.query("select kind, count(*)::int as n from dm_threads group by kind order by kind")).rows,[{kind:"direct",n:1},{kind:"maintenance",n:2}]);
  assert.equal((await db.query("select title from dm_threads where id=$1",[t])).rows[0].title,"Electrical issue");
  assert.equal((await db.query("select count(*)::int n from dm_thread_members where thread_id=$1",[t])).rows[0].n,2);
  await db.query("update maintenance_requests set assigned_to=$2 where id=$1",[job,newTech]);
  await db.exec("set role service_role");
  assert.equal(await open(a),null,"reassignment retires old thread for contact");
  assert.equal(await accept(),null,"old technician cannot reopen job");
  const newAssignment=await accept(job,estate,home,newTech);
  assert.notEqual(newAssignment,a);
  const replacementThread=await open(newAssignment);
  assert.ok(replacementThread);
  assert.notEqual(replacementThread,t);
  await db.exec("reset role");
  await db.query("update maintenance_requests set status='closed' where id=$1",[job]);
  await db.exec("set role service_role");
  assert.equal(await open(newAssignment),null);
  assert.equal(await accept(job,estate,home,newTech),null);
  assert.equal((await db.query("select count(*)::int n from maintenance_communication_bindings where request_id=$1",[job])).rows[0].n,2,"retired history persists");
  await db.exec("reset role");
  await db.query("update home_memberships set status='inactive' where home_id=$1 and user_id=$2",[home,resident]);
  await db.exec("set role service_role");
  assert.equal(await accept(otherJob),null);
} finally { await db.close(); }
console.log("Maintenance job bindings: exact parties, access, idempotent open, separate jobs and preserved revoked history passed.");
