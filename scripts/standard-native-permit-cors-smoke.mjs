import assert from "node:assert/strict";
import express from "express";
import cors from "cors";
import { once } from "node:events";
import { httpCorsOptions, isAllowedOrigin, isPrivateNativeBrowserRequest, isPrivateNativePermitCors, privateNativePermitCorsOptions } from "../dist/config/originPolicy.js";

const origin = "https://localhost";
const path = "/voice/native/permit";
assert.equal(isAllowedOrigin(origin), false);
for (const [mounted, requestPath, method, requestOrigin] of [
  [false, path, "OPTIONS", origin],
  [true, path, "GET", origin],
  [true, path + "/", "POST", origin],
  [true, "/voice/native/exchange", "POST", origin],
  [true, "/messages/inbox", "OPTIONS", origin],
  [true, path, "POST", "https://localhost.evil.example"],
  [true, path, "POST", undefined],
  [true, path, "POST", "capacitor://localhost.evil.example"],
  [true, path, "OPTIONS", "capacitor://localhost:123"],
  [true, path, "POST", "ionic://localhost"],
]) assert.equal(isPrivateNativePermitCors(mounted, requestPath, method, requestOrigin), false);

const app = express();
const narrow = cors(privateNativePermitCorsOptions);
const general = cors(httpCorsOptions);
let mounted = true;
app.use((req, res, next) => {
  const o=req.get("origin");
  if(isPrivateNativePermitCors(mounted,req.path,req.method,o))return narrow(req,res,next);
  if(isPrivateNativeBrowserRequest(req.path,o))return res.sendStatus(403);
  return general(req,res,next);
});
app.post(path, (_req, res) => res.sendStatus(401));
app.use((_err, _req, res, _next) => res.sendStatus(403));
const server = app.listen(0, "127.0.0.1");
try {
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  const preflight = (p,o=origin) => fetch(base+p, { method: "OPTIONS", headers: {
    Origin: o, "Access-Control-Request-Method": "POST",
    "Access-Control-Request-Headers": "authorization,content-type,x-oyi-native-installation",
  } });
  const ok = await preflight(path);
  assert.equal(ok.status, 204);
  assert.equal(ok.headers.get("access-control-allow-origin"), origin);
  assert.equal(ok.headers.get("access-control-allow-credentials"), null);
  assert.equal(ok.headers.get("access-control-allow-methods"), "POST");
  assert.equal(ok.headers.get("access-control-allow-headers")?.toLowerCase(), "authorization,content-type,x-oyi-native-installation");
  const post = await fetch(base+path, { method: "POST", headers: { Origin: origin } });
  assert.equal(post.status, 401);
  assert.equal(post.headers.get("access-control-allow-origin"), origin);
  for (const p of ["/voice/native/exchange", "/messages/inbox"]) {
    assert.equal((await preflight(p)).headers.get("access-control-allow-origin"), null);
  }
  const capacitor="capacitor://localhost";
  const cap=await preflight(path,capacitor);
  assert.equal(cap.status,204);
  assert.equal(cap.headers.get("access-control-allow-origin"),capacitor);
  assert.equal(cap.headers.get("access-control-allow-credentials"),null);
  assert.equal(cap.headers.get("access-control-allow-methods"),"POST");
  assert.equal(cap.headers.get("access-control-allow-headers")?.toLowerCase(),"authorization,content-type,x-oyi-native-installation");
  const capPost=await fetch(base+path,{method:"POST",headers:{Origin:capacitor}});
  assert.equal(capPost.status,401,"preflight allowance does not satisfy auth");
  const native=await fetch(base+path,{method:"POST"});
  assert.equal(native.status,401,"origin-less path still goes to route auth");
  for(const o of [capacitor,"capacitor://localhost.evil.example","capacitor://localhost:123","ionic://localhost"]){
    for(const p of [path+"/","/voice/native/exchange","/voice/native/register"]){
      const denied=await preflight(p,o);
      assert.equal(denied.status,403);
      assert.equal(denied.headers.get("access-control-allow-origin"),null);
    }
    if(o!==capacitor)assert.equal((await preflight(path,o)).status,403);
  }
  mounted = false;
  assert.equal((await preflight(path)).headers.get("access-control-allow-origin"), null);
  assert.equal((await preflight(path,capacitor)).status,403);
  console.log("Private native permit CORS smoke passed");
} finally { await new Promise((done) => server.close(done)); }
