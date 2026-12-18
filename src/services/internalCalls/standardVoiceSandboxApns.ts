import { connect as connectHttp2 } from "node:http2";
import type { NativeVoiceEnvelope } from "./standardVoiceNativeRendezvous";

const SANDBOX = "https://api.sandbox.push.apple.com";
const TOPIC = "com.ochiga.oyios.voip";
const TIMEOUT_MS = 2500;
const MAX_RING_MS = 30_000;
const ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const HEX_TOKEN = /^(?:[a-f0-9]{2}){16,128}$/;
const HANDOFF = /^[A-Za-z0-9_-]{43}$/;
const AUTHORIZATION = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const INSTANT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

export type SandboxVoipDelivery = { token:string; sandbox:true; topic:typeof TOPIC; payload:NativeVoiceEnvelope };
export type SandboxApnsResult = "accepted" | "expired" | "invalid" | "not_ready" | "unregistered" | "rejected" | "unavailable";
type Request = { origin:typeof SANDBOX; headers:Readonly<Record<string,string>>; payload:string };
type Ports = {
  // A reviewed, injected ES256 token signer receives no device/call details.
  providerToken(): Promise<string>;
  send(request:Request, signal:AbortSignal): Promise<{status:number}>;
  now?():number;
};

// No environment key reader, signer or call registration. Callers explicitly
// inject signing and transport; never share with general notifications.
export async function sendSandboxVoip(input:SandboxVoipDelivery,ports:Ports):Promise<SandboxApnsResult> {
  if (!input || input.sandbox!==true || input.topic!==TOPIC || typeof input.token!=="string" ||
      !HEX_TOKEN.test(input.token)) return "invalid";
  const token=input.token;
  const p=input.payload;
  if (!p || p.v!==1 || typeof p.callId!=="string" || !ID.test(p.callId) ||
      typeof p.handoff!=="string" || !HANDOFF.test(p.handoff) ||
      typeof p.expiresAt!=="string" || !INSTANT.test(p.expiresAt)) return "invalid";
  const deadline=Date.parse(p.expiresAt);
  const now=ports.now??Date.now;
  if (!Number.isFinite(deadline) || deadline-now()>MAX_RING_MS) return "invalid";
  if (deadline<=now()) return "expired";

  // Reconstruct the payload; even an oversized extra field must not go to
  // the provider. No home/thread/actor IDs, no generic fanout, no replay.
  const payload=JSON.stringify({aps:{},v:1,callId:p.callId,expiresAt:p.expiresAt,handoff:p.handoff});
  const abort=new AbortController();
  const timer=setTimeout(()=>abort.abort(),Math.min(TIMEOUT_MS,deadline-now()));
  let onAbort:(()=>void)|undefined;
  try {
    const timedOut=new Promise<SandboxApnsResult>(resolve=>{
      onAbort=()=>resolve(deadline<=now()?"expired":"unavailable");
      abort.signal.addEventListener("abort",onAbort,{once:true});
    });
    const operation=(async ():Promise<SandboxApnsResult>=>{
      let jwt:string;
      try { jwt=await ports.providerToken(); } catch { return "not_ready"; }
      if (abort.signal.aborted || deadline<=now()) return "expired";
      if (typeof jwt!=="string" || jwt.length>4096 || !AUTHORIZATION.test(jwt)) return "not_ready";
      try {
        const {status}=await ports.send({origin:SANDBOX,headers:{
          ":method":"POST",":path":"/3/device/"+token,
          "content-type":"application/json","authorization":"bearer "+jwt,
          "apns-push-type":"voip","apns-topic":TOPIC,"apns-priority":"10","apns-expiration":"0",
        },payload},abort.signal);
        if (status===200) return "accepted"; // APNs accepted, not device delivery/ringing.
        if (status===410) return "unregistered"; // Caller must authenticate any exact binding invalidation.
        if (status===429 || status>=500) return "unavailable";
        return "rejected";
      } catch { return "unavailable"; }
    })();
    return await Promise.race([operation,timedOut]);
  } finally {
    clearTimeout(timer);
    if (onAbort) abort.signal.removeEventListener("abort",onAbort);
  }
}


// Opt-in transport implementation for future reviewed wiring. No singleton,
// startup hook, retry or ability to select any non-sandbox destination.
export function sandboxVoipHttp2(request:Request,signal:AbortSignal):Promise<{status:number}> {
  const auth=request.headers.authorization;
  if (typeof auth!=="string" || !auth.startsWith("bearer ") || auth.length>4103 ||
      !AUTHORIZATION.test(auth.slice(7)) || Buffer.byteLength(request.payload)>1024 ||
      request.origin!==SANDBOX || request.headers["apns-topic"]!==TOPIC ||
      request.headers["apns-push-type"]!=="voip" || request.headers[":method"]!=="POST" ||
      !HEX_TOKEN.test(request.headers[":path"]?.slice("/3/device/".length)??"") ||
      !request.headers[":path"]?.startsWith("/3/device/") || signal.aborted) {
    return Promise.reject(new Error("sandbox_voip_invalid_request"));
  }
  return new Promise((resolve,reject)=>{
    const session=connectHttp2(SANDBOX);
    let done=false;
    function finish(status?:number) {
      if (done) return;
      done=true;
      signal.removeEventListener("abort",abort);
      session.destroy();
      if (status===undefined) reject(new Error("sandbox_voip_transport_failed"));
      else resolve({status});
    }
    const abort=()=>finish();
    signal.addEventListener("abort",abort,{once:true});
    session.on("error",()=>finish());
    session.on("close",()=>finish());
    try {
      const stream=session.request({
        ":method":"POST",":path":request.headers[":path"],
        "content-type":"application/json","authorization":auth,
        "apns-push-type":"voip","apns-topic":TOPIC,"apns-priority":"10","apns-expiration":"0",
      });
      stream.on("error",()=>finish());
      stream.on("response",headers=>{
        const status=headers[":status"];
        finish(typeof status==="number" ? status : undefined);
      });
      stream.on("end",()=>finish());
      stream.end(request.payload);
    } catch { finish(); }
  });
}
