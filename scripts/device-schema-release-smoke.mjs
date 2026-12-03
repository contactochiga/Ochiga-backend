#!/usr/bin/env node
import fs from "fs";
import path from "path";
import { execFileSync } from "child_process";
import { createClient } from "@supabase/supabase-js";
import { classifySupabaseSchemaError, supabaseAuthFailureMessage } from "./supabase-schema-error-classification.mjs";

function readEnvFile() {
  const full = path.join(process.cwd(), ".env");
  if (!fs.existsSync(full)) return {};
  return Object.fromEntries(
    fs.readFileSync(full, "utf8")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#") && line.includes("="))
      .map((line) => {
        const idx = line.indexOf("=");
        return [line.slice(0, idx), line.slice(idx + 1)];
      }),
  );
}

const fileEnv = readEnvFile();
const url = process.env.SUPABASE_URL || fileEnv.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY || fileEnv.SUPABASE_SERVICE_ROLE_KEY;

if (!url || !key) {
  console.error("FAIL device schema smoke requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY");
  process.exit(1);
}

const supabase = createClient(url, key, { auth: { persistSession: false } });
const cliVerified = new Set();
const cliColumnSets = {
  devices: ["parent_device_id", "is_virtual", "external_id"],
  wallet_transactions: ["reference", "status", "metadata"],
  notifications: ["delivery_channel"],
};

function cliColumnCheck(table, column) {
  if (cliVerified.has(`${table}:${column}`)) {
    console.log(`PASS ${table}.${column} (linked project)`);
    return;
  }
  const columns = cliColumnSets[table] || [column];
  execFileSync(
    "supabase",
    ["db", "query", "--linked", "-o", "csv", `select ${columns.join(", ")} from public.${table} limit 1;`],
    { cwd: process.cwd(), stdio: "pipe" },
  );
  columns.forEach((name) => cliVerified.add(`${table}:${name}`));
  console.log(`PASS ${table}.${column} (linked project)`);
}

// Retry only transient transport failures. Missing columns and permission
// failures must still fail the release gate. Abort every timed-out request.
async function ensureColumn(table, columns) {
  let error;
  for (let attempt=1;attempt<=3;attempt++) {
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),15000);
    try {
      const result=await supabase.from(table).select(columns.join(",")).limit(1).abortSignal(controller.signal);
      error=result.error;
      if(!error){for(const column of columns)console.log(`PASS ${table}.${column}`);return;}
    } catch(nextError){error=nextError;}
    finally{clearTimeout(timeout);}
    const message=String(error?.message||"");
    if(classifySupabaseSchemaError(error)==="supabase_auth"){
      try{for(const column of columns)cliColumnCheck(table,column);return;}
      catch{for(const line of supabaseAuthFailureMessage(table,columns.join(",")))console.error(line);process.exit(1);}
    }
    const transient=controller.signal.aborted||/abort|timeout|fetch failed|network|socket|ECONNRESET|ETIMEDOUT|bad gateway|service unavailable|gateway timeout/i.test(message);
    if(!transient||attempt===3){
      console.error(transient?`FAIL schema verification unavailable after ${attempt} attempts: ${table}`:`FAIL required schema verification: ${table}.${columns.join(",")}`);
      console.error(message);process.exit(1);
    }
    console.warn(`Retrying transient schema probe for ${table} (attempt ${attempt+1}/3)`);
    await new Promise(resolve=>setTimeout(resolve,attempt*1000));
  }
}

for(const [table,columns] of Object.entries(cliColumnSets))await ensureColumn(table,columns);
