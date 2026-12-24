import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const src = fs.readFileSync("src/controllers/servicesController.ts", "utf8");
const start = src.indexOf("function replyToRecordedElectricityPurchase(");
const end = src.indexOf("export async function createServiceTransaction(", start);
assert.ok(start >= 0 && end > start);
const code = ts.transpileModule(src.slice(start, end), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const rows = new Map();
let debitCalls = 0, providerOpen = true, writeFails = false, debitFails = false, signalFails = false;
let simulationAllowed = true;
const deps = {
  isolatedElectricitySimulationAllowed: () => simulationAllowed,
  resolveElectricityPurchaseContext: async () => ({ estateId: "estate", homeId: "flat", wallet: {id:"wallet"}, walletScope:{}, config:{} }),
  findServiceTransactionByIdempotency: async ({idempotencyKey}) => rows.get(idempotencyKey),
  buildElectricityQuote: () => ({ amount:2500, total_deduction:2500, units:10, merchant:null, meter:{}, wallet:{sufficient:true}, purchase_available:providerOpen, unavailable_reason:"provider_not_configured", fulfilment:{test_mode:true} }),
  insertServiceTransactionRecord: async (input) => {
    const tx = {id:input.idempotencyKey,status:input.status,failure_code:input.failureCode,receipt_reference:input.receiptReference,metadata:input.metadata};
    rows.set(input.idempotencyKey, tx);
    return tx;
  },
  debitHomeWallet: async () => { debitCalls++; if(debitFails) throw new Error("Fixture RPC transport failure"); return {balance:100,transaction_id:"fake-ledger-row"}; },
  randomBytes: n => Buffer.alloc(n,1),
  serviceReceiptFromPurchase: ({testMode,token}) => ({test_mode:testMode,token_code:token}),
  supabaseAdmin: {from(table){ return { update(patch){ return {eq(k,id){
    if(table==="wallet_transactions") return Promise.resolve({});
    assert.equal(table,"service_transactions");
    return {select(){ return { async single(){
      if(writeFails) return {error:{message:"Fixture lost completion write"}};
      Object.assign(rows.get(id),patch);
      return {data:rows.get(id)};
    }};}};
  }};}}; }},
  handleSignal: async () => { if(signalFails) throw new Error("Fixture signal failure"); },
  SIGNAL_SCHEMA_VERSION:1,
  NotificationService:{sendToUser:async()=>{}},
  sendServiceReceiptEmail:async()=>{},
  emitServiceRegistryEvent:async()=>{},
  serviceTransactionErrorResponse: (...args) => { throw args[2]; },
  logger:{error(){},warn(){}},
};
const {confirmElectricityPurchase} = new Function("exports", ...Object.keys(deps), code + "\nreturn exports;")({},...Object.values(deps));
async function purchase(key){
  const res={statusCode:200,status(c){this.statusCode=c;return this;},json(body){this.body=body;return this;}};
  await confirmElectricityPurchase({user:{id:"resident"},body:{amount:2500,idempotency_key:key},headers:{}},res);
  return res;
}

providerOpen=false;
const pending=await purchase("pending-provider");
const replay=await purchase("pending-provider");
assert.deepEqual([pending.statusCode,replay.statusCode,replay.body.ok,replay.body.wallet_charged,replay.body.idempotent,debitCalls],[409,409,false,false,true,0]);
assert.equal(replay.body.transaction.status,"pending_provider");
assert.equal(replay.body.code,"provider_not_configured");
assert.equal(replay.body.receipt,undefined);

providerOpen=true;
writeFails=true;
const unconfirmed=await purchase("post-debit");
assert.deepEqual([unconfirmed.statusCode,unconfirmed.body.ok,unconfirmed.body.wallet_charged,debitCalls],[409,false,true,1]);
assert.equal(unconfirmed.body.code,"electricity_purchase_reconciliation_required");
assert.match(unconfirmed.body.error,/Your wallet was charged/);
assert.equal(unconfirmed.body.receipt,undefined);
const unconfirmedReplay=await purchase("post-debit");
assert.deepEqual([unconfirmedReplay.statusCode,unconfirmedReplay.body.wallet_charged,debitCalls],[409,null,1]);
assert.match(unconfirmedReplay.body.error,/could not verify whether your wallet was charged/);

writeFails=false; debitFails=true;
const unknown=await purchase("lost-debit-result");
assert.deepEqual([unknown.statusCode,unknown.body.wallet_charged,debitCalls],[409,null,2]);
await purchase("lost-debit-result");
assert.equal(debitCalls,2);

debitFails=false;signalFails=true;
const settled=await purchase("settled-signal-failure");
const settledReplay=await purchase("settled-signal-failure");
assert.deepEqual([settled.statusCode,settled.body.ok,settled.body.wallet_charged,settledReplay.statusCode,debitCalls],[200,true,true,200,3]);
assert.equal(settled.body.receipt.token_code,settledReplay.body.receipt.token_code);
console.log("PASS electricity reconciliation: pending provider, known/unknown debit, zero retry debits, durable receipt after secondary failure");

simulationAllowed=false;
const disabled=await purchase("simulation-disabled");
assert.deepEqual([disabled.statusCode,disabled.body.code,disabled.body.wallet_charged,debitCalls],[409,"electricity_simulation_disabled",false,3]);
assert.equal(rows.has("simulation-disabled"),false);

// This route rejects legitimate callers being directed to the retired entry
// point, before loading any accounts or invoking a payment provider.
const legacyStart = src.indexOf("export async function createServiceTransaction(");
const legacyEnd = src.indexOf("\nexport ", legacyStart + 1);
assert.ok(legacyStart >= 0 && legacyEnd > legacyStart);
const legacyCode = ts.transpileModule(src.slice(legacyStart, legacyEnd), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const legacy = new Function("exports", "VALID_SERVICE_KEYS", "transactionTypeForService", legacyCode + "\nreturn exports;")(
  {}, new Set(["utility_token", "water_service"]), () => "electricity_purchase",
);
const legacyRes = {statusCode:200,status(c){this.statusCode=c;return this;},json(body){this.body=body;return this;}};
await legacy.createServiceTransaction({user:{id:"fixture"},body:{service_key:"utility_token",amount:2500}},legacyRes);
assert.deepEqual([legacyRes.statusCode,legacyRes.body.code,legacyRes.body.wallet_charged],[400,"electricity_purchase_requires_vending",false]);
console.log("PASS simulated charge guard and dedicated electricity path");
