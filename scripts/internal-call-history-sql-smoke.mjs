// Run with PGLITE_MODULE pointing to an installed @electric-sql/pglite package entry.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const { PGlite } = await import(process.env.PGLITE_MODULE || "@electric-sql/pglite");
const db = new PGlite();
const id = n => `d56bc86d-8a19-401f-a5a1-${String(n).padStart(12, "0")}`;
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create table dm_threads(id uuid primary key, estate_id uuid, home_id uuid, kind text, is_archived bool, user_a_id uuid, user_b_id uuid, last_message_at timestamptz, updated_at timestamptz);
  create table dm_thread_members(thread_id uuid references dm_threads(id), estate_id uuid, home_id uuid, user_id uuid, is_active bool);
  create table dm_messages(id uuid primary key, thread_id uuid references dm_threads(id), estate_id uuid not null, home_id uuid, sender_id uuid, body text not null,
    message_type text not null, metadata jsonb, created_at timestamptz, updated_at timestamptz);
  create table notifications(user_id uuid, estate_id uuid, home_id uuid, title text, message text, type text, payload jsonb, delivery_channel text,
    notification_key text, source_type text, source_id text, destination text, target jsonb, actionability text, attention_eligible bool, queue_eligible bool, acknowledgement_required bool);
  grant select, update, insert on all tables in schema public to service_role;
  insert into dm_threads values ('${id(10)}','${id(1)}','${id(2)}','direct',false,'${id(3)}','${id(4)}','2030-01-01',null);
  insert into dm_thread_members values
    ('${id(10)}','${id(1)}','${id(2)}','${id(3)}',true),
    ('${id(10)}','${id(1)}','${id(2)}','${id(4)}',true);
`);
await db.exec(readFileSync(new URL("../supabase/migrations/20261218163000_internal_call_thread_history.sql", import.meta.url), "utf8"));
const append = async (call, outcome, home=2, recipient=4) => (await db.query(
  "select append_internal_call_thread_history($1,$2,$3,$4,$5,$6,$7,$8) as saved",
  [id(call), id(10), id(1), id(home), id(3), id(recipient), outcome, "2026-12-18T16:30:00Z"]
)).rows[0].saved;
await db.exec("set role authenticated");
await assert.rejects(() => append(100, "missed"), /permission denied/);
await db.exec("set role service_role");
assert.equal(await append(100, "missed", 9), false);
assert.equal(await append(100, "missed", 2, 8), false);
assert.equal(await append(100, "connected"), false);
assert.equal(await append(100, "missed"), true);
assert.equal(await append(100, "cancelled"), false);
assert.equal(await append(101, "cancelled"), true);
assert.equal(await append(102, "accepted"), true);
await db.exec("update dm_thread_members set is_active = false where user_id = '" + id(4) + "'");
assert.equal(await append(103, "missed"), false);
await db.exec("update dm_thread_members set is_active = true; update dm_threads set is_archived = true");
assert.equal(await append(103, "missed"), false);
const history = (await db.query("select id, body, message_type, sender_id, metadata from dm_messages order by id")).rows;
assert.deepEqual(history.map(x => [x.body, x.message_type, x.sender_id]), [
  ["Missed voice call", "system_call", null], ["Voice call cancelled", "system_call", null], ["Voice call answered", "system_call", null],
]);
assert.deepEqual(history.map(x => [x.metadata.call.kind, x.metadata.call.callerId, x.metadata.call.outcome]), [
  ['voice', id(3), 'missed'], ['voice', id(3), 'cancelled'], ['voice', id(3), 'accepted'],
]);
const [notice] = (await db.query("select * from notifications")).rows;
assert.equal(notice.user_id, id(4));
assert.equal(notice.home_id, id(2));
assert.equal(notice.payload.thread_id, id(10));
assert.equal(notice.target.target_id, id(10));
assert.equal(notice.payload.push_ready, false);
assert.equal(notice.delivery_channel, "in_app");
assert.equal((await db.query("select count(*)::int count from notifications")).rows[0].count, 1);
assert.equal((await db.query("select extract(year from last_message_at)::int as last_year from dm_threads")).rows[0].last_year, 2030);
await db.exec("reset role");
await db.exec(readFileSync(new URL("../supabase/migrations/20261218164500_bidirectional_call_thread_history.sql", import.meta.url), "utf8"));
await db.exec("update dm_threads set is_archived = false");
const appendV2 = async (call, caller, outcome) => (await db.query(
  "select append_internal_call_thread_history_v2($1,$2,$3,$4,$5,$6,$7,$8,$9) as saved",
  [id(call), id(10), id(1), id(2), id(3), id(4), id(caller), outcome, "2026-12-18T16:30:00Z"]
)).rows[0].saved;
await db.exec("set role authenticated");
await assert.rejects(() => appendV2(110, 4, "missed"), /permission denied/);
await db.exec("set role service_role");
assert.equal(await appendV2(110, 6, "missed"), false);
assert.equal(await appendV2(110, 4, "missed"), true);
assert.equal(await appendV2(110, 4, "missed"), false);
assert.equal(await appendV2(111, 4, "cancelled"), true);
assert.equal(await appendV2(112, 3, "missed"), true);
const directional = (await db.query("select user_id,home_id,payload from notifications")).rows.filter(row => [id(110), id(112)].includes(row.payload.messageId));
assert.deepEqual(directional.map(row => [row.payload.messageId, row.user_id]).sort(), [[id(110),id(3)],[id(112),id(4)]]);
assert.ok(directional.every(row => !row.payload.push_ready && row.payload.thread_id === id(10) && row.payload.home_id === id(2)));
assert.equal(directional.find(row=>row.user_id===id(3)).home_id,null);
assert.equal(directional.find(row=>row.user_id===id(4)).home_id,id(2));
assert.equal((await db.query("select metadata from dm_messages where id=$1",[id(110)])).rows[0].metadata.call.callerId,id(4));
await db.close();
console.log("Internal call history SQL authorization, idempotency and in-app routing passed.");
