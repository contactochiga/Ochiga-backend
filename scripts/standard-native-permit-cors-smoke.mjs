import assert from "node:assert/strict";
import express from "express";
import cors from "cors";
import { once } from "node:events";
import { httpCorsOptions, isAllowedOrigin, isPrivateNativePermitCors, privateNativePermitCorsOptions } from "../dist/config/originPolicy.js";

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
]) assert.equal(isPrivateNativePermitCors(mounted, requestPath, method, requestOrigin), false);

const app = express();
const narrow = cors(privateNativePermitCorsOptions);
const general = cors(httpCorsOptions);
let mounted = true;
app.use((req, res, next) => (isPrivateNativePermitCors(mounted, req.path, req.method, req.get("origin")) ? narrow : general)(req, res, next));
app.post(path, (_req, res) => res.sendStatus(401));
app.use((_err, _req, res, _next) => res.sendStatus(403));
const server = app.listen(0, "127.0.0.1");
try {
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  const preflight = (p) => fetch(base+p, { method: "OPTIONS", headers: {
    Origin: origin, "Access-Control-Request-Method": "POST",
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
  mounted = false;
  assert.equal((await preflight(path)).headers.get("access-control-allow-origin"), null);
  console.log("Private native permit CORS smoke passed");
} finally { await new Promise((done) => server.close(done)); }
