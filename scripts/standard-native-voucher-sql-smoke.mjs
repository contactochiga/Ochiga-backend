import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const {PGlite}=await import(process.env.PGLITE_MODULE||"@electric-sql/pglite");
const db=new PGlite();
const id=n=>`1463e353-67f6-4156-a648-${String(n).padStart(12,"0")}`;
const args=["ab".repeat(32),...[1,2,3,4,5,6].map(id)];
const consume=(fields=args)=>db.query("select public.consume_native_voice_sandbox_voucher($1,$2,$3,$4,$5,$6,$7) accepted",fields);
try{
  await db.exec("create role anon;create role authenticated;create role service_role;");
  await db.exec(readFileSync(new URL("../supabase/migrations/20261219200000_standard_native_voice_sandbox_vouchers.sql",import.meta.url),"utf8"));
  for(const role of ["anon","authenticated"]){
    await db.exec("set role "+role);
    await assert.rejects(consume(),/permission denied/);
    await assert.rejects(db.query("select * from public.native_voice_sandbox_vouchers"),/permission denied/);
    await db.exec("reset role");
  }
  const insert="insert into public.native_voice_sandbox_vouchers(digest,thread_id,estate_id,home_id,facility_actor_id,resident_actor_id,installation_id,expires_at) values($1,$2,$3,$4,$5,$6,$7,clock_timestamp()+interval ";
  await assert.rejects(db.query(insert+"'11 minutes')",args),/check constraint/);
  await db.query(insert+"'3 minutes')",args);
  await db.exec("set role service_role");
  await assert.rejects(db.query("select * from public.native_voice_sandbox_vouchers"),/permission denied/);
  await assert.rejects(db.query(insert+"'1 minutes')",["cd".repeat(32),...args.slice(1)]),/permission denied/);
  for(let i=0;i<args.length;i++){
    const wrong=[...args];wrong[i]=i===0?"cd".repeat(32):id(42);
    assert.equal((await consume(wrong)).rows[0].accepted,false);
  }
  assert.deepEqual((await Promise.all([consume(),consume()])).map(r=>r.rows[0].accepted).sort(),[false,true]);
  await db.exec("reset role");
  await db.query("insert into public.native_voice_sandbox_vouchers values($1,$2,$3,$4,$5,$6,$7,now()-interval '5 minutes',now()-interval '1 second',null)",["de".repeat(32),...args.slice(1)]);
  await db.exec("set role service_role");
  assert.equal((await consume(["de".repeat(32),...args.slice(1)])).rows[0].accepted,false);
}finally{await db.close();}
console.log("Native sandbox voucher SQL: no direct API access, exact scope, expired/replayed rejected, one durable consume.");
