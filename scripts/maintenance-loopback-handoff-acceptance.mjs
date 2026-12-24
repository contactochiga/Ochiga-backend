// Manual HTTP acceptance against a disposable LOCAL backend and LOCAL database.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";

const env = process.env;
const base = new URL(env.HANDOFF_BASE_URL || "http://127.0.0.1:4000");
assert(base.protocol === "http:" && base.hostname === "127.0.0.1" &&
  base.pathname === "/" && !base.username && !base.password && !base.search && !base.hash,
  "Use a loopback-only URL. No tunneling or port-forwarding to external services.");
assert.equal(env.HANDOFF_DISPOSABLE_LOCAL_STACK, "yes",
  "First verify the backend and database are disposable/local, with push, outbound integrations and real user data absent.");

const names = ["RESIDENT", "OPERATOR", "OTHER_RESIDENT"];
const tokens = Object.fromEntries(names.map(key => [key, env["HANDOFF_" + key + "_TOKEN"]]));
assert(names.every(key => tokens[key]), "Three synthetic session tokens are required.");
assert.equal(new Set(Object.values(tokens)).size, 3, "Use three different sessions.");
async function http(actor, url, {method="GET", payload, statuses=[200]}={}) {
  const res = await fetch(new URL(url, base), {
    method, headers: {Authorization: "Bearer " + tokens[actor], "Content-Type": "application/json", ...(actor==="OPERATOR"?{"x-ochiga-surface":"facility","x-oyi-estate-id":env.HANDOFF_ESTATE_ID}:{})},
    body: payload ? JSON.stringify(payload) : undefined,
    redirect: "error", signal: AbortSignal.timeout(15_000)
  });
  assert(statuses.includes(res.status), method + " " + url + " returned " + res.status);
  return await res.json();
}
const [owner, operator, other] = await Promise.all(names.map(n => http(n, n==="OPERATOR" ? "/me/context/resolved" : "/me/context")));
const idFor = (ctx, key) => ctx[key+"_id"] ?? ctx[key]?.id;
const estate = idFor(owner,"estate");
const home = idFor(owner,"home");
assert(estate && home && idFor(other,"home"), "Select both fixture homes.");
assert.equal(idFor(operator.context,"estate"), estate);
assert.equal(idFor(other,"estate"), estate);
assert.notEqual(idFor(other,"home"), home, "Use a separate home in the same synthetic estate.");
const created = (await http("RESIDENT", "/maintenance", {
  method:"POST", payload:{home_id:home,title:"Synthetic maintenance handoff "+randomUUID()}, statuses:[200,201]
})).request;
assert(created?.id, "Resident creation did not return a request ID.");
const id = encodeURIComponent(created.id);
const residentPath = "/maintenance/"+id;
const facilityPath = "/facility/maintenance/"+id;
async function assertOtherCannotRead() {
  const denial = await http("OTHER_RESIDENT",residentPath,{statuses:[404]});
  assert(!denial.request);
}
await assertOtherCannotRead();
const queue = await http("OPERATOR","/facility/maintenance");
const queued = queue.requests.find(row => row.id===created.id);
assert(queued && queued.home_id===home && queued.status==="open", "New request not visible to operator.");
const completed = (await http("OPERATOR",facilityPath,{
  method:"PATCH", payload:{status:"completed", expected_updated_at:queued.updated_at ?? null,
    completion_summary:"Synthetic repair verified by test operator"}
})).request;
assert.equal(completed?.status,"completed");
assert.equal(completed?.id,created.id);
await http("OPERATOR",facilityPath,{method:"PATCH",payload:{status:"completed",expected_updated_at:queued.updated_at ?? null,completion_summary:"Retry of same transition"},statuses:[409]});
await http("OPERATOR",facilityPath,{method:"PATCH",payload:{status:"closed"},statuses:[409]});
const detail = await http("RESIDENT",residentPath);
assert.equal(detail.request.id,created.id);
assert.equal(detail.request.status,"completed");
assert(detail.items.some(item=>item.to_status==="completed"),"Missing resident-visible completion history.");
const notifications = async (actor)=> (await http(actor,"/notifications")).items;
const matchesRequest = (row) =>
  row.entity_id === created.id || row.payload?.request_id === created.id || row.payload?.entity_id === created.id;
const residentNotices = (await notifications("RESIDENT")).filter(matchesRequest);
assert.equal(residentNotices.filter(row=>row.title==="Maintenance submitted").length,1);
assert.equal(residentNotices.filter(row=>row.title==="Maintenance updated").length,1,
  "Requester must receive one distinct completion inbox notification, including after retry.");
assert(!(await notifications("OTHER_RESIDENT")).some(matchesRequest), "Wrong-unit resident saw the fixture notification.");
await assertOtherCannotRead();
await http("RESIDENT",residentPath+"/review",{method:"POST",payload:{decision:"resolved",rating:5}});
const verified = (await http("RESIDENT",residentPath)).request;
assert.equal(verified.status,"verified");
assert.equal(verified.verified_by_resident,true);
await http("OPERATOR",facilityPath,{method:"PATCH",payload:{status:"closed",expected_updated_at:verified.updated_at}});
assert.equal((await http("RESIDENT",residentPath)).request.status,"closed");
await assertOtherCannotRead();
console.log("PASS: synthetic Consumer request → Facility completion → resident inbox and review → Facility closure; wrong-unit resident excluded.");
