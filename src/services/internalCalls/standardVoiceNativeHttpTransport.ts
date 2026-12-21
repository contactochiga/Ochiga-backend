import { createHash, createPublicKey, randomBytes, randomUUID, verify } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { json, Router, type ErrorRequestHandler } from "express";
import type { createNativeVoiceActorAssertions } from "./standardVoiceNativeActorAssertion";
import { WebSocket, WebSocketServer } from "ws";
import { integratedThreadVoiceEnabled, parseThreadVoiceDeviceCanary } from "./threadVoiceAuthority";
import { openStandardVoiceNativeHandshake } from "./standardVoiceNativeHandshake";

const PREFIX="/voice/native";
const PATH=PREFIX+"/socket";
const ID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const SECRET=/^[A-Za-z0-9_-]{43}$/;
const PIN=/^[a-f0-9]{64}$/;
const BEARER=/^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/;
const MAX_FRAME=32_768;
const AUTH_MS=4_000;
const allowedBody=(body:unknown,keys:string[]):body is Record<string,string>=>{
  if(!body||typeof body!=="object"||Array.isArray(body))return false;
  const b=body as Record<string,unknown>;
  const fields=Object.keys(b);
  return fields.length===keys.length&&keys.every(k=>typeof b[k]==="string"&&b[k].length<=500);
};

type Ports=Parameters<typeof openStandardVoiceNativeHandshake>[1];
type WireHandshake=NonNullable<Awaited<ReturnType<typeof openStandardVoiceNativeHandshake>>>;
type Actor={actorId:string; active():boolean};
type Adapters=Omit<Ports,"generation"|"enrollment">&{
  generation:Ports["generation"]&Pick<import("./standardVoiceNativeGeneration").StandardVoiceNativeGeneration,"exchange"|"revokeCurrent">;
  enrollment:Ports["enrollment"]&Pick<import("./standardVoiceInstallProof").StandardVoiceInstallProof,"issue"|"register">;
  actorAssertions:NonNullable<ReturnType<typeof createNativeVoiceActorAssertions>>;
  // Foreground exchange actor identity only, independently signature-verified, current and
  // audience/type checked. Upgrade omits cookies and ignores Origin entirely.
  verifyConsumerBearer(jwt:string,signal:AbortSignal):Promise<Actor|null>;
};

function onlyHeader(req:IncomingMessage, name:string,max:number) {
  let value:string|undefined;
  for(let i=0;i<req.rawHeaders.length;i+=2){
    if(req.rawHeaders[i]?.toLowerCase()!==name)continue;
    if(value!==undefined)return null;
    value=req.rawHeaders[i+1];
  }
  return value&&value.length<=max ? value : null;
}

export function createStandardVoiceNativeHttpTransport(env:NodeJS.ProcessEnv, deps:Adapters) {
  const enabled=()=>{
    const p=parseThreadVoiceDeviceCanary(env);
    return p && env.OYI_NATIVE_VOIP_SANDBOX_ENABLED==="true" && integratedThreadVoiceEnabled(env) &&
      ID.test(env.OYI_VOIP_SANDBOX_INSTALLATION_ID??"") &&
      PIN.test(env.OYI_VOIP_SANDBOX_INSTALLATION_SPKI_SHA256??"") &&
      deps.pinnedPublicKeySha256===env.OYI_VOIP_SANDBOX_INSTALLATION_SPKI_SHA256 ? p : null;
  };
  if(!enabled() || createHash("sha256").update(deps.pinnedPublicKeySpki).digest("hex")!==deps.pinnedPublicKeySha256)return null;
  let key:ReturnType<typeof createPublicKey>;
  try {
    key=createPublicKey({key:deps.pinnedPublicKeySpki,format:"der",type:"spki"});
    if(key.asymmetricKeyType!=="ec"||key.asymmetricKeyDetails?.namedCurve!=="prime256v1")return null;
  }catch{return null;}

  const router=Router();
  let closed=false, upgradeBusy=false, exchangeBusy=false;
  let mounted:Server|undefined;
  let permit:{value:string; expires:number; actorId:string; installationId:string; active():boolean}|undefined;
  let nextPermit=0;
  const sockets=new Map<string,WireHandshake>();
  const physical=new Set<WebSocket>();
  // noServer means no broad catch-all route. Other HTTP & Engine.IO paths are untouched.
  const wss=new WebSocketServer({noServer:true,maxPayload:MAX_FRAME,perMessageDeflate:false});

  async function foregroundPermission(req:IncomingMessage) {
    const gate=enabled(),install=onlyHeader(req,"x-oyi-native-installation",36);
    const authorization=onlyHeader(req,"authorization",4096);
    const jwt=authorization?.match(BEARER)?.[1];
    if(closed||!gate||!install||install!==env.OYI_VOIP_SANDBOX_INSTALLATION_ID||!jwt)return null;
    const controller=new AbortController();
    let abort:()=>void=()=>{};
    const unavailable=new Promise<null>(resolve=>{abort=()=>{controller.abort();resolve(null);};});
    const timer=setTimeout(abort,AUTH_MS);timer.unref?.();
    try{
      const actor=await Promise.race([deps.verifyConsumerBearer(jwt,controller.signal),unavailable]);
      if(closed||!enabled()||controller.signal.aborted||actor?.actorId!==gate.residentActorId||!actor.active())return null;
      return {actorId:actor.actorId,installationId:install,active:()=>!closed&&!!enabled()&&actor.active()};
    }catch{return null;}
    finally{clearTimeout(timer);}
  }
  const unavailable={error:"not_available"};
  router.use(PREFIX,(req,res,next)=>{
    if(closed||!enabled()||req.originalUrl.includes("?")){res.status(404).json(unavailable);return;}
    res.setHeader("Cache-Control","no-store");
    next();
  },json({limit:4096,strict:true}));
  type Stage="permit"|"exchange"|"challenge"|"register";
  type Result="envelope"|"busy"|"foreground_auth"|"permit"|"install_proof"|"voucher_or_authority"|"native_authority"|"issued"|"unavailable";
  let diagnosticBudget=32;
  const note=(req:IncomingMessage,stage:Stage,result:Result)=>{
    if(env.OYI_VERIFIED_THREAD_VOICE_PRIVATE_DIAGNOSTICS!=="true"||closed||!enabled()||diagnosticBudget<=0||
       onlyHeader(req,"x-oyi-native-installation",36)!==env.OYI_VOIP_SANDBOX_INSTALLATION_ID)return;
    diagnosticBudget--;
    try{console.info(JSON.stringify({message:"private_native_voice_pairing_stage",stage,result}));}catch{}
  };
  router.post(PREFIX+"/permit",async(req,res)=>{
    if(!allowedBody(req.body,["installationId"])){note(req,"permit","envelope");res.status(400).json(unavailable);return;}
    if(exchangeBusy||Date.now()<nextPermit){note(req,"permit","busy");res.status(429).json(unavailable);return;}
    const installationId=req.body.installationId;
    exchangeBusy=true;
    nextPermit=Date.now()+2_000;
    try{
      const p=await foregroundPermission(req);
      const gate=enabled();
      if(!gate||!p?.active()||p.installationId!==installationId||permit&&permit.expires>Date.now()){
        note(req,"permit",gate&&p?.active()&&p.installationId===installationId?"busy":"foreground_auth");
        res.status(403).json(unavailable);return;
      }
      const value=randomBytes(32).toString("base64url"),expires=Math.min(gate.expires,Date.now()+60_000);
      permit={...p,value,expires};
      note(req,"permit","issued");
      res.json({permit:value,expiresAt:new Date(expires).toISOString()});
    }catch{note(req,"permit","unavailable");res.status(503).json(unavailable);}
    finally{exchangeBusy=false;}
  });
  router.post(PREFIX+"/exchange",async(req,res)=>{
    const installation=onlyHeader(req,"x-oyi-native-installation",36);
    if(!allowedBody(req.body,["installationId","bootstrap","permit","signature"])||
      !SECRET.test(req.body.bootstrap)||!SECRET.test(req.body.permit)||!/^[A-Za-z0-9_-]{75,100}$/.test(req.body.signature)||
      req.headers.authorization!==undefined){note(req,"exchange","envelope");res.status(400).json(unavailable);return;}
    const body=req.body;
    const candidate=permit;
    if(exchangeBusy||!candidate||!candidate.active()||candidate.expires<=Date.now()||
      installation!==candidate.installationId||body.installationId!==installation||candidate.value!==body.permit){
      note(req,"exchange","permit");res.status(403).json(unavailable);return;
    }
    const signature=Buffer.from(body.signature,"base64url");
    const proof=["oyi-native-voip-exchange-v1",body.permit,installation,body.bootstrap].join("\n");
    if(signature.toString("base64url")!==body.signature||!verify("sha256",Buffer.from(proof),key,signature)){
      note(req,"exchange","install_proof");res.status(403).json(unavailable);return;
    }
    permit=undefined; // compare-and-consume before awaits, only after pinned proof
    exchangeBusy=true;
    try{
      const issued=await deps.generation.exchange(candidate.actorId,candidate.installationId,body.bootstrap);
      if(!issued||!candidate.active()){note(req,"exchange","voucher_or_authority");res.status(403).json(unavailable);return;}
      const nativeActorAssertion=deps.actorAssertions.issue(issued.session,candidate.installationId);
      if(!nativeActorAssertion){note(req,"exchange","unavailable");res.status(503).json(unavailable);return;}
      note(req,"exchange","issued");
      res.json({nativeToken:issued.nativeToken,nativeActorAssertion,expiresAt:new Date(issued.session.expires).toISOString()});
    }catch{note(req,"exchange","unavailable");res.status(503).json(unavailable);}
    finally{exchangeBusy=false;}
  });
  async function nativePermission(req:IncomingMessage, requestedInstall?:string){
    const gate=enabled(),installationId=onlyHeader(req,"x-oyi-native-installation",36);
    const assertion=onlyHeader(req,"authorization",2100)?.match(BEARER)?.[1];
    const nativeToken=onlyHeader(req,"x-oyi-native-pilot",43);
    if(closed||!gate||!installationId||installationId!==env.OYI_VOIP_SANDBOX_INSTALLATION_ID||
      requestedInstall!==undefined&&requestedInstall!==installationId||!assertion||!nativeToken||!SECRET.test(nativeToken))return null;
    const actor=deps.actorAssertions.verify(assertion);
    if(!actor||actor.actorId!==gate.residentActorId||actor.installationId!==installationId||actor.expires>gate.expires)return null;
    const session=await deps.generation.authenticate(actor.actorId,installationId,nativeToken);
    const active=()=>!closed&&!!enabled()&&!!deps.actorAssertions.verify(assertion);
    if(!session||!active()||session.sessionId!==actor.sessionId||session.expires!==actor.expires)return null;
    return {session,p:{actorId:actor.actorId,installationId,active}};
  }
  router.post(PREFIX+"/challenge",async(req,res)=>{
    if(!allowedBody(req.body,["installationId"])){note(req,"challenge","envelope");res.status(400).json(unavailable);return;}
    try{
      const auth=await nativePermission(req,req.body.installationId);
      const result=auth&&await deps.enrollment.issue(auth.session,auth.p.installationId);
      if(!result||!auth?.p.active()){note(req,"challenge","native_authority");res.status(403).json(unavailable);return;}
      note(req,"challenge","issued");
      res.json(result);
    }catch{note(req,"challenge","unavailable");res.status(503).json(unavailable);}
  });
  router.post(PREFIX+"/register",async(req,res)=>{
    if(!allowedBody(req.body,["installationId","challengeId","publicKeySpki","signature","token"])){note(req,"register","envelope");res.status(400).json(unavailable);return;}
    const candidate={installationId:req.body.installationId,challengeId:req.body.challengeId,publicKeySpki:req.body.publicKeySpki,signature:req.body.signature,token:req.body.token};
    try{
      const auth=await nativePermission(req,candidate.installationId);
      const result=auth&&await deps.enrollment.register(auth.session,candidate);
      if(!result||!auth?.p.active()){note(req,"register","native_authority");res.status(403).json(unavailable);return;}
      note(req,"register","issued");
      res.json(result);
    }catch{note(req,"register","unavailable");res.status(503).json(unavailable);}
  });
  router.post(PREFIX+"/revoke",async(req,res)=>{
    if(!allowedBody(req.body,["installationId"])){res.status(400).json(unavailable);return;}
    try{
      const auth=await nativePermission(req,req.body.installationId);
      if(!auth?.p.active()||!deps.generation.revokeCurrent(auth.session)){res.status(403).json(unavailable);return;}
      res.json({ok:true});
    }catch{res.status(503).json(unavailable);}
  });
  const invalidBody:ErrorRequestHandler=(_error,req,res,next)=>{
    if(!req.path.startsWith(PREFIX+"/")) { next(_error);return; }
    res.status(400).json(unavailable); // Never let JSON parser log its raw body.
  };
  router.use(invalidBody);
  const reject=(socket:Duplex)=>{ if(!socket.destroyed)socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"); };
  const upgrade=(req:IncomingMessage,socket:Duplex,head:Buffer)=>{
    if(req.url?.split("?")[0]!==PATH)return; // Do not consume Socket.IO or non-native upgrades.
    if(req.url!==PATH||req.method!=="GET"||closed||!enabled()||upgradeBusy||physical.size>0){reject(socket);return;}
    const nativeToken=onlyHeader(req,"x-oyi-native-pilot",43);
    if(!nativeToken||!SECRET.test(nativeToken)){reject(socket);return;}
    upgradeBusy=true;
    socket.on("error",()=>{socket.destroy();});
    void (async()=>{
      try{
        const auth=await nativePermission(req);
        const p=auth?.p;
        if(!p?.active()||socket.destroyed){reject(socket);return;}
        wss.handleUpgrade(req,socket,head,ws=>{
          const socketId="voice-native:"+randomUUID();
          physical.add(ws);
          let handshake:WireHandshake|null=null;
          ws.once("close",()=>{physical.delete(ws);sockets.delete(socketId);handshake?.close();});
          ws.on("error",()=>ws.terminate());
          ws.on("message",(data,isBinary)=>{
            if(!handshake||isBinary){ws.close(1008);return;}
            const frame=Buffer.isBuffer(data)?data.toString("utf8"):Buffer.from(data as ArrayBuffer).toString("utf8");
            void handshake.receive(frame);
          });
          void openStandardVoiceNativeHandshake({socketId,authenticatedActorId:p.actorId,nativeToken,installationId:p.installationId,
            activeAuth:p.active,wire:{send:frame=>{if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify(frame));},
              close:()=>ws.close(1000),isOpen:()=>ws.readyState===WebSocket.OPEN}},deps).then(found=>{
            if(!found||ws.readyState!==WebSocket.OPEN){found?.close();ws.close(1008);return;}
            handshake=found;sockets.set(socketId,found);
          }).catch(()=>ws.close(1008));
        });
      }catch{reject(socket);}
      finally{upgradeBusy=false;}
    })();
  };

  return {
    router,
    attach(server:Server){
      if(closed||mounted)throw new Error("native_voice_transport_already_mounted");
      mounted=server;server.on("upgrade",upgrade);
      return ()=>{server.off("upgrade",upgrade);if(mounted===server)mounted=undefined;};
    },
    dispatchEvent(socketId:string,event:string,data:Record<string,unknown>){
      const ws=sockets.get(socketId);
      if(!ws)return false;
      ws.dispatchEvent(event,data);return true;
    },
    close(){closed=true;permit=undefined;mounted?.off("upgrade",upgrade);mounted=undefined;for(const connection of sockets.values())connection.close();for(const ws of physical)ws.terminate();wss.close();},
  };
}
