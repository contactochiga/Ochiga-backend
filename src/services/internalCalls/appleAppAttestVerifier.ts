import {createHash,createPublicKey,X509Certificate,verify} from "node:crypto";

const sha=(value:Buffer|string)=>createHash("sha256").update(value).digest();
const HEX=/^[a-f0-9]{64}$/;
const NONCE_OID=Buffer.from("2a864886f763640802","hex");
const PROD_AAGUID=Buffer.concat([Buffer.from("appattest"),Buffer.alloc(7)]);
const MAX=128*1024;
type Cbor=number|string|Buffer|Cbor[]|Map<string|number,Cbor>;

/** Bounded definite-length CBOR subset used by App Attest. Reject duplicate
 * keys, tags, floats, indefinite-length containers and trailing data. */
class CborReader{
 offset=0;private count=0;
 constructor(private bytes:Buffer){}
 private read(n:number){if(n<0||this.offset+n>this.bytes.length)throw Error("CBOR bounds");const r=this.bytes.subarray(this.offset,this.offset+n);this.offset+=n;return r;}
 private size(ai:number){if(ai<24)return ai;if(ai===24)return this.read(1)[0];if(ai===25)return this.read(2).readUInt16BE();if(ai===26)return this.read(4).readUInt32BE();throw Error("CBOR length");}
 value(depth=0):Cbor{
   if(depth>10||++this.count>512)throw Error("CBOR limit");
   const head=this.read(1)[0],major=head>>5,n=this.size(head&31);
   if(major===0)return n;if(major===1)return -1-n;
   if(major===2)return this.read(n);
   if(major===3){const b=this.read(n),s=b.toString("utf8");if(!Buffer.from(s).equals(b))throw Error("CBOR UTF8");return s;}
   if(major===4){if(n>64)throw Error("CBOR array");return Array.from({length:n},()=>this.value(depth+1));}
   if(major===5){if(n>64)throw Error("CBOR map");const m=new Map<string|number,Cbor>();for(let i=0;i<n;i++){const k=this.value(depth+1);if((typeof k!=="string"&&typeof k!=="number")||m.has(k))throw Error("CBOR key");m.set(k,this.value(depth+1));}return m;}
   throw Error("CBOR type");
 }
}
function whole(b:Buffer){if(!b.length||b.length>MAX)throw Error("CBOR size");const r=new CborReader(b),v=r.value();if(r.offset!==b.length)throw Error("CBOR trailing");return map(v);}
function map(v:unknown){if(!(v instanceof Map))throw Error("Expected map");return v as Map<string|number,Cbor>;}
function bytes(v:unknown,max=MAX){if(!Buffer.isBuffer(v)||!v.length||v.length>max)throw Error("Expected bytes");return v;}
function fields(m:Map<string|number,Cbor>,expected:string[]){if(m.size!==expected.length||!expected.every(k=>m.has(k)))throw Error("Unexpected map fields");}
function b64id(v:string){const b=Buffer.from(v,"base64");if(b.length!==32||b.toString("base64")!==v)throw Error("App Attest key ID");return b;}

type Der={tag:number;value:Buffer;next:number};
function der(b:Buffer,i=0):Der{
 if(i+2>b.length)throw Error("DER bounds");const tag=b[i++];if((tag&31)===31)throw Error("DER high tag");let len=b[i++];
 if(len&128){const n=len&127;if(!n||n>3||i+n>b.length||b[i]===0)throw Error("DER length");len=b.readUIntBE(i,n);i+=n;if(len<128)throw Error("DER noncanonical");}
 if(i+len>b.length)throw Error("DER bounds");return {tag,value:b.subarray(i,i+len),next:i+len};
}
function children(b:Buffer){let i=0;const a:Der[]=[];while(i<b.length){if(a.length>64)throw Error("DER items");const t=der(b,i);a.push(t);i=t.next;}return a;}
function exactDer(b:Buffer,tag:number){const v=der(b);if(v.tag!==tag||v.next!==b.length)throw Error("DER syntax");return v.value;}
/** Extract the single Apple nonce extension from the signed leaf certificate,
 * not a substring match. Strict nested SEQUENCE/[1]/OCTET STRING. */
export function appleCertificateExtension(cert:X509Certificate,oid:Buffer){
 const outer=children(exactDer(cert.raw,0x30));if(outer.length!==3||outer[0].tag!==0x30)throw Error("certificate");
 const extensions=children(outer[0].value).filter(x=>x.tag===0xa3);
 if(extensions.length!==1)throw Error("certificate extensions");
 const matches=children(exactDer(extensions[0].value,0x30)).filter(x=>x.tag===0x30).map(x=>children(x.value)).filter(x=>x[0]?.tag===6&&x[0].value.equals(oid));
 if(matches.length!==1)throw Error("nonce extension");
 const ext=matches[0];if(!(ext.length===2||ext.length===3&&ext[1].tag===1)||ext.at(-1)?.tag!==4)throw Error("nonce extension");
 return ext.at(-1)!.value;
}
function certNonce(cert:X509Certificate){
 const nonce=exactDer(exactDer(exactDer(appleCertificateExtension(cert,NONCE_OID),0x30),0xa1),4);
 if(nonce.length!==32)throw Error("nonce size");return nonce;
}
export type AppleAttestPolicy={
 appId:string;rootCertificate:Buffer;rootSha256:string;
 allowedValidationCategories:readonly number[];allowedBundleVersions:readonly string[];
 /** An independently reviewed full PKIX path verifier anchored solely to the
  * configured Apple App Attest root is mandatory; Node's lightweight X509
  * signatures alone do not implement all path/critical-extension checks. */
 verifyCertificatePath(input:{leaf:Buffer;intermediates:Buffer[];root:Buffer;now:number}):Promise<boolean>;
 /** Independently validate the Apple receipt and retain it securely before
  * trusting attestation. No permissive default. */
 verifyReceipt(input:{receipt:Buffer;appId:string;keyId:string;publicKeySpki:Buffer;clientDataHash:Buffer;now:number}):Promise<boolean>;
};
function policyValid(p:AppleAttestPolicy){
 return /^[A-Z0-9]{10}\.[A-Za-z0-9.-]{1,200}$/.test(p.appId)&&HEX.test(p.rootSha256)&&p.allowedValidationCategories.length>0&&p.allowedBundleVersions.length>0;
}
function extensionPolicy(m:Map<string|number,Cbor>,p:AppleAttestPolicy){
 // Newer iOS versions expose signed launch category/bundle version. Require
 // both for this candidate production verifier rather than silent downgrade.
 const encoded=m.get("apple_validation_category_01");
 // Apple's published example encodes the UInt32 as four little-endian
 // bytes, not a CBOR integer, and appends extensions with flags 0x40.
 const category=Buffer.isBuffer(encoded)&&encoded.length===4?encoded.readUInt32LE(0):encoded;
 return typeof category==="number"&&Number.isInteger(category)&&p.allowedValidationCategories.includes(category)&&
  typeof m.get("apple_bundle_version_01")==="string"&&p.allowedBundleVersions.includes(m.get("apple_bundle_version_01") as string);
}
function parsedAuth(auth:Buffer,p:AppleAttestPolicy,attestation:boolean){
 if(auth.length<37||!auth.subarray(0,32).equals(sha(p.appId)))throw Error("RP ID");
 const flags=auth[32],counter=auth.readUInt32BE(33);
 if(attestation){
   if(!(flags&0x40)||auth.length<87||counter!==0||!auth.subarray(37,53).equals(PROD_AAGUID))throw Error("attestation auth state");
   const len=auth.readUInt16BE(53);if(len!==32)throw Error("credential ID");
   const credentialId=auth.subarray(55,87);const r=new CborReader(auth.subarray(87));
   const cose=map(r.value());if(cose.size!==5||cose.get(1)!==2||cose.get(3)!==-7||cose.get(-1)!==1)throw Error("COSE key");
   const x=bytes(cose.get(-2),32),y=bytes(cose.get(-3),32);if(x.length!==32||y.length!==32)throw Error("COSE coordinate");
   const pub=Buffer.concat([Buffer.from([4]),x,y]);const extensions=map(r.value());
   if(r.offset!==auth.length-87||!extensionPolicy(extensions,p))throw Error("signed app policy");
   return {counter,credentialId,pub};
 }
 if(flags&0x40||!extensionPolicy(whole(auth.subarray(37)),p))throw Error("assertion auth state");
 return {counter,credentialId:null,pub:null};
}
function ecPoint(key:ReturnType<typeof createPublicKey>){
 const j=key.export({format:"jwk"});if(j.kty!=="EC"||j.crv!=="P-256"||!j.x||!j.y)throw Error("P-256");
 return Buffer.concat([Buffer.from([4]),Buffer.from(j.x,"base64url"),Buffer.from(j.y,"base64url")]);
}
export function appleAppAttestRegistrationClientHash(transcriptDigest:string,publicKeyDigest:string){
 if(!HEX.test(transcriptDigest)||!HEX.test(publicKeyDigest))throw Error("invalid proof digest");
 return sha("oyi-app-attest-install-v1\n"+transcriptDigest+"\n"+publicKeyDigest);
}
export type VerifiedAppleAttestation={keyId:string;publicKeySpki:Buffer;keyDigest:string;receiptDigest:string;counter:0};
/** Candidate verifier, no route or production policy configured. Current
 * Apple receipt verification and full PKIX trust are independent hard gates. */
export async function verifyAppleAppAttestation(input:{attestation:Buffer;keyId:string;clientDataHash:Buffer},p:AppleAttestPolicy,now=Date.now()):Promise<VerifiedAppleAttestation|null>{
 try{
   if(!policyValid(p)||input.clientDataHash.length!==32)return null;
   const keyId=b64id(input.keyId),obj=whole(input.attestation);fields(obj,["fmt","attStmt","authData"]);if(obj.get("fmt")!=="apple-appattest")return null;
   const stmt=map(obj.get("attStmt"));fields(stmt,["x5c","receipt"]);const chain=stmt.get("x5c"),receipt=bytes(stmt.get("receipt"),64*1024);
   if(!Array.isArray(chain)||chain.length!==2)return null;
   const leaf=new X509Certificate(bytes(chain[0],12*1024)),intermediate=new X509Certificate(bytes(chain[1],12*1024)),root=new X509Certificate(p.rootCertificate);
   if(sha(root.raw).toString("hex")!==p.rootSha256||leaf.ca||!intermediate.ca||!root.ca||
      !leaf.checkIssued(intermediate)||!leaf.verify(intermediate.publicKey)||!intermediate.checkIssued(root)||!intermediate.verify(root.publicKey))return null;
   if([leaf,intermediate,root].some(c=>Date.parse(c.validFrom)>now||Date.parse(c.validTo)<now))return null;
   if(!await p.verifyCertificatePath({leaf:leaf.raw,intermediates:[intermediate.raw],root:root.raw,now}))return null;
   const auth=bytes(obj.get("authData"),2048),parsed=parsedAuth(auth,p,true);
   const point=ecPoint(leaf.publicKey),spki=Buffer.from(leaf.publicKey.export({type:"spki",format:"der"}));
   if(!parsed.credentialId?.equals(keyId)||!parsed.pub?.equals(point)||!sha(point).equals(keyId)||
     !certNonce(leaf).equals(sha(Buffer.concat([auth,input.clientDataHash]))))return null;
   if(!await p.verifyReceipt({receipt,appId:p.appId,keyId:input.keyId,publicKeySpki:spki,clientDataHash:input.clientDataHash,now}))return null;
   return {keyId:input.keyId,publicKeySpki:spki,keyDigest:sha(point).toString("hex"),receiptDigest:sha(receipt).toString("hex"),counter:0};
 }catch{return null;}
}
/** Assertion verifies the bound request and signed counter; caller must use
 * atomic durable compare-and-swap against the previous counter before grant. */
export function verifyAppleAppAssertion(input:{assertion:Buffer;clientDataHash:Buffer;publicKeySpki:Buffer;previousCounter:number},p:AppleAttestPolicy):{counter:number}|null{
 try{
   if(!policyValid(p)||input.clientDataHash.length!==32||!Number.isInteger(input.previousCounter)||input.previousCounter<0)return null;
   const obj=whole(input.assertion);fields(obj,["signature","authenticatorData"]);
   const auth=bytes(obj.get("authenticatorData"),2048),sig=bytes(obj.get("signature"),80),parsed=parsedAuth(auth,p,false);
   if(parsed.counter<=input.previousCounter)return null;
   const key=createPublicKey({key:input.publicKeySpki,type:"spki",format:"der"});ecPoint(key);
   if(!Buffer.from(key.export({type:"spki",format:"der"})).equals(input.publicKeySpki)||
      !verify("sha256",Buffer.concat([auth,input.clientDataHash]),{key,dsaEncoding:"der"},sig))return null;
   return {counter:parsed.counter};
 }catch{return null;}
}

/** Apple App Attest receipt payload: SET of (field integer, version integer,
 * octet string). Reject duplicates, unsupported version and ambiguous values. */
export function parseAppleReceiptPayload(payload:Buffer){
 const result=new Map<number,Buffer>();
 for(const seq of children(exactDer(payload,0x31))){
   if(seq.tag!==0x30)throw Error("receipt fields");
   const a=children(seq.value);if(a.length!==3||a[0].tag!==2||a[0].value.length!==1||a[1].tag!==2||!a[1].value.equals(Buffer.from([1]))||a[2].tag!==4)throw Error("receipt syntax");
   const id=a[0].value[0];if(result.has(id))throw Error("receipt duplicate field");result.set(id,a[2].value);
 }
 return result;
}
export function verifyAppleReceiptPayload(payload:Buffer,input:{appId:string;publicKeySpki:Buffer;clientDataHash:Buffer;now:number}){
 try{
   const r=parseAppleReceiptPayload(payload),creation=Date.parse(r.get(12)?.toString("utf8")||""),expiry=Date.parse(r.get(21)?.toString("utf8")||"");
   const cert=new X509Certificate(bytes(r.get(3),12*1024));
   return r.get(2)?.equals(Buffer.from(input.appId))===true&&
     r.get(4)?.equals(input.clientDataHash)===true&&r.get(6)?.equals(Buffer.from("ATTEST"))===true&&
     r.get(7)?.equals(Buffer.from("production"))===true&&Number.isFinite(creation)&&creation<=input.now&&input.now-creation<=5*60_000&&
     Number.isFinite(expiry)&&expiry>input.now&&Buffer.from(cert.publicKey.export({type:"spki",format:"der"})).equals(input.publicKeySpki);
 }catch{return false;}
}
