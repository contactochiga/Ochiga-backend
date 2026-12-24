import assert from "node:assert/strict";
import fs from "node:fs";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {PGlite}=await import(process.env.PGLITE_MODULE || "@electric-sql/pglite");
const db=new PGlite();
const id=n=>"aa100000-0000-4000-8000-"+String(n).padStart(12,"0");
const [estate,otherEstate,home,home2,foreignHome,user,other,restricted,newUser]=[1,2,3,4,5,6,7,8,9].map(id);
let count=0;
try{
 await db.exec(`
 create role anon; create role authenticated; create role service_role;
 create type membership_role as enum ('owner','admin','resident','member','guest','viewer','facility_manager');
 create table estates(id uuid primary key,name text);
 create table homes(id uuid primary key,estate_id uuid,name text,block text,unit text);
 create table users(id uuid primary key,email text,username text,password_hash text,onboarding_complete boolean,account_status text check (account_status in ('active','suspended')),estate_id uuid,home_id uuid,updated_at timestamptz);
 create table estate_memberships(id uuid primary key default gen_random_uuid(),estate_id uuid,user_id uuid,role membership_role,status text,permissions jsonb default '{}',updated_at timestamptz,unique(estate_id,user_id));
 create table home_memberships(id uuid primary key default gen_random_uuid(),home_id uuid,user_id uuid,role membership_role,status text,permissions jsonb default '{}',updated_at timestamptz,unique(home_id,user_id));
 create table invites(id uuid primary key default gen_random_uuid(),estate_id uuid,home_id uuid,role membership_role,status text,token_hash text not null unique,invited_email text,expires_at timestamptz,revoked_at timestamptz,claimed_by uuid,claimed_at timestamptz,updated_at timestamptz);
 `);
 await db.exec(fs.readFileSync(new URL("../supabase/migrations/20261224083914_guard_resident_invite_membership_activation.sql",import.meta.url),"utf8"));
 await db.query("insert into estates values($1,'Estate A'),($2,'Estate B')",[estate,otherEstate]);
 await db.query("insert into homes values($1,$4,'A1','A','1'),($2,$4,'A2','A','2'),($3,$5,'B1','B','1')",[home,home2,foreignHome,estate,otherEstate]);
 await db.query("insert into users values($1,'owner@fixture.invalid','owner','original',true,'active',$5,$6,now()),($2,'other@fixture.invalid','other','original',true,'active',$5,$6,now()),($3,'restricted@fixture.invalid','restricted','original',true,'suspended',null,null,now()),($4,'new@fixture.invalid',null,null,false,'active',null,null,now())",[user,other,restricted,newUser,estate,home]);
 await db.query("insert into estate_memberships(estate_id,user_id,role,status,permissions) values($1,$2,'owner','active','{\"staff.manage\":true}'),($1,$3,'resident','suspended','{}')",[estate,user,other]);
 await db.query("insert into home_memberships(home_id,user_id,role,status,permissions) values($1,$2,'owner','active','{}'),($3,$2,'resident','invited','{\"devices.control\":false}')",[home,user,home2]);
 const invite=async(token,email,estateId=estate,homeId=home2,role="resident",status="pending",expired=false)=>{
  await db.query("insert into invites(estate_id,home_id,role,status,token_hash,invited_email,expires_at) values($1,$2,$3,$4,$5,$6,$7)",[estateId,homeId,role,status,token,email,new Date(Date.now()+(expired?-60000:60000)).toISOString()]);
 };
 const accept=(token,actor=user)=>db.query("select * from activate_resident_invite($1,null,null,$2)",[token,actor]);
 const check=async(fn)=>{await fn();count++};
 await invite("valid","owner@fixture.invalid");
 await check(async()=>{const result=await accept("valid");assert.equal(result.rows[0].home_id,home2);assert.equal(result.rows[0].user_id,user)});
 await check(async()=>{const r=await db.query("select role,status,permissions from estate_memberships where user_id=$1 and estate_id=$2",[user,estate]);assert.deepEqual(r.rows[0],{role:"owner",status:"active",permissions:{"staff.manage":true}})});
 await check(async()=>{const r=await db.query("select username,password_hash,home_id,estate_id from users where id=$1",[user]);assert.deepEqual(r.rows[0],{username:"owner",password_hash:"original",home_id:home,estate_id:estate})});
 await check(async()=>{const r=await db.query("select role,status,permissions from home_memberships where user_id=$1 and home_id=$2",[user,home2]);assert.deepEqual(r.rows[0],{role:"resident",status:"active",permissions:{"devices.control":false}})});
 await check(async()=>assert.rejects(accept("valid"),/not pending/i));
 await invite("wrong-email","other@fixture.invalid");await check(async()=>assert.rejects(accept("wrong-email"),/email/i));
 await invite("restricted-estate","other@fixture.invalid");await check(async()=>assert.rejects(accept("restricted-estate",other),/Estate membership requires review/i));
 await invite("suspended-account","restricted@fixture.invalid");await check(async()=>assert.rejects(accept("suspended-account",restricted),/Account access is restricted/i));
 await invite("duplicate","owner@fixture.invalid",estate,home2,"owner");await check(async()=>assert.rejects(accept("duplicate"),/membership changed/i));
 await invite("foreign","owner@fixture.invalid",estate,foreignHome);await check(async()=>assert.rejects(accept("foreign"),/does not belong/i));
 await invite("revoked","owner@fixture.invalid",estate,home2,"resident","revoked");await check(async()=>assert.rejects(accept("revoked"),/not pending/i));
 await invite("expired","owner@fixture.invalid",estate,home2,"resident","pending",true);await check(async()=>assert.rejects(accept("expired"),/expired/i));
 await invite("new","new@fixture.invalid",otherEstate,foreignHome,"owner");
 await check(async()=>{const r=await db.query("select * from activate_resident_invite('new','newuser','dummyhash',null)");assert.equal(r.rows[0].home_id,foreignHome);assert.equal(r.rows[0].role,"owner")});
 await check(async()=>{const r=await db.query("select role from estate_memberships where user_id=$1 and estate_id=$2",[newUser,otherEstate]);assert.equal(r.rows[0].role,"resident")});
 await check(async()=>{const rows=await db.query("select status from invites where token_hash in ('restricted-estate','suspended-account','wrong-email','foreign','duplicate')");assert.ok(rows.rows.every(r=>r.status==="pending"));});
 // Existing member explicitly suspended after invitation generation: no reactivation.
 await db.query("update home_memberships set status='disabled' where user_id=$1 and home_id=$2",[user,home2]);
 await invite("disabled-home","owner@fixture.invalid",estate,home2);await check(async()=>assert.rejects(accept("disabled-home"),/membership changed/i));
 await db.exec("set role authenticated");await check(async()=>assert.rejects(accept("disabled-home"),/permission denied/i));await db.exec("reset role");
 console.log(`PASS ${count} transactional SQL registration and invitation scenarios (synthetic, no network)`);
}finally{await db.close()}
