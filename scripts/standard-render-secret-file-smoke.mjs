import assert from "node:assert/strict";
import fs,{constants} from "node:fs";
import {syncBuiltinESMExports} from "node:module";
import {createHash} from "node:crypto";
import {pathToFileURL} from "node:url";
import {resolve} from "node:path";

process.env.SUPABASE_URL ||= "http://127.0.0.1:65534";
process.env.SUPABASE_SERVICE_ROLE_KEY ||= "fixture-not-a-credential";
process.env.SUPABASE_ANON_KEY ||= "fixture-not-a-credential";
process.env.APP_JWT_SECRET ||= "fixture-not-a-credential";
const {secretFile} = await import(pathToFileURL(resolve(process.argv[2] || "./dist/services/internalCalls/standardVoiceNativeDeployment.js")));
const slot="/etc/secrets/oyi_voip_assertion", apns="/etc/secrets/oyi_voip_apns.p8", target="/run/managed/secret";
const render={RENDER:"true"}, content=Buffer.from("only a synthetic fixture");
const basePaths=["/","/etc","/etc/secrets","/run","/run/managed"];
const item=(kind,overrides={})=>({uid:0,mode:kind==="dir"?0o755:0o600,dev:1,ino:2,size:content.length,
  isDirectory:()=>kind==="dir",isSymbolicLink:()=>kind==="link",isFile:()=>kind==="file",...overrides});
const paths=new Map();
const reset=()=>{
  paths.clear();
  for(const p of basePaths)paths.set(p,item("dir"));
  paths.set(slot,item("link",{link:target}));paths.set(target,item("file"));
};
const error=(code)=>Object.assign(new Error("fixture"),{code});
const get=(p)=>{const s=paths.get(p); if(!s)throw error("ENOENT");return s};
const originals={};let fdStat, swapped=false, actual=content;
const replace=(k,f)=>{originals[k]=fs[k];fs[k]=f};
replace("openSync",(p,flags)=>{
  assert.ok(flags&constants.O_NOFOLLOW);assert.ok(flags&constants.O_NONBLOCK);
  const row=get(p);if(row.isSymbolicLink())throw error("ELOOP");
  fdStat=swapped?{...row,ino:999}:row;return 100;
});
replace("lstatSync",get);
replace("readlinkSync",(p)=>get(p).link);
replace("realpathSync",(p)=>get(p).link || p);
replace("fstatSync",()=>fdStat);
replace("readSync",(_,out,offset,len,start)=>actual.copy(out,offset,start,Math.min(start+len,actual.length)));
replace("closeSync",()=>{});
syncBuiltinESMExports();
try {
  assert.equal(secretFile("/tmp/unapproved","/tmp/unapproved",128,render).reason,"path_mismatch");
  reset();paths.set(slot,item("file"));
  assert.deepEqual(secretFile(slot,slot,128,{}).bytes,content);
  reset(); assert.equal(secretFile(slot,slot,128,{}).reason,"symlink");
  if(process.platform==="linux"){
    assert.deepEqual(secretFile(slot,slot,128,render).bytes,content);
    paths.set(apns,item("link",{link:"../../run/managed/secret"}));
    assert.deepEqual(secretFile(apns,apns,128,render).bytes,content);
    reset(); paths.set("/run/managed",item("dir",{mode:0o775}));
    assert.equal(secretFile(slot,slot,128,render).reason,"untrusted_mount");
    reset(); paths.set("/run/managed",item("dir",{uid:1234}));
    assert.equal(secretFile(slot,slot,128,render).reason,"untrusted_mount");
    reset(); paths.set(slot,item("link",{link:target,uid:1234}));
    assert.equal(secretFile(slot,slot,128,render).reason,"untrusted_mount");
    reset(); paths.set(target,item("file",{mode:0o664}));
    assert.equal(secretFile(slot,slot,128,render).reason,"untrusted_mount");
    reset(); paths.set(target,item("link",{link:slot}));
    assert.equal(secretFile(slot,slot,128,render).reason,"untrusted_mount");
    reset(); paths.set(target,item("special"));
    assert.equal(secretFile(slot,slot,128,render).reason,"untrusted_mount");
    reset(); paths.set("/run/managed",item("dir",{mode:0o775}));
    const pin=createHash("sha256").update(content).digest("hex");
    const pinned={...render,OYI_VOIP_SANDBOX_ASSERTION_FILE_SHA256:pin};
    assert.deepEqual(secretFile(slot,slot,128,pinned).bytes,content);
    // Both mounted formats are pinned separately; choosing the wrong hash
    // or a fallback path not vetted by its pin cannot reach either signer.
    assert.equal(secretFile(slot,slot,128,{...render,OYI_VOIP_SANDBOX_PRIVATE_KEY_FILE_SHA256:pin}).reason,"untrusted_mount");
    assert.equal(secretFile(slot,slot,128,{...render,OYI_VOIP_SANDBOX_ASSERTION_FILE_SHA256:"00".repeat(32)}).reason,"file_pin_mismatch");
    actual=Buffer.from("  only a synthetic fixture\r\n");
    assert.deepEqual(secretFile(slot,slot,128,pinned).bytes,content);
    actual=Buffer.from("different content");
    assert.equal(secretFile(slot,slot,128,pinned).reason,"file_pin_mismatch");
    actual=content;
    paths.set(target,item("file",{mode:0o664}));
    assert.equal(secretFile(slot,slot,128,pinned).reason,"unsafe_mode");
    reset(); swapped=true;
    assert.equal(secretFile(slot,slot,128,render).reason,"untrusted_mount");swapped=false;
  }
  reset();paths.set(slot,item("file"));actual=Buffer.alloc(200);
  assert.equal(secretFile(slot,slot,32,{}).reason,"size");
  console.log("Private voice secret loader: direct file, scoped managed links, protection checks, loops, identity and bounded reads passed.");
} finally {
  Object.assign(fs,originals);
  syncBuiltinESMExports();
}
