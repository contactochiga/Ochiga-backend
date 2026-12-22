import {createHash,X509Certificate} from "node:crypto";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {mkdtemp,writeFile,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,isAbsolute} from "node:path";
import {appleCertificateExtension,verifyAppleReceiptPayload,type AppleAttestPolicy} from "./appleAppAttestVerifier";
// Public Apple trust anchors. See developer.apple.com/devicecheck validation
// and fraud-risk guides; these distinct roots must never be interchangeable.
export const APPLE_APP_ATTEST_ROOT=Buffer.from(`-----BEGIN CERTIFICATE-----
MIICITCCAaegAwIBAgIQC/O+DvHN0uD7jG5yH2IXmDAKBggqhkjOPQQDAzBSMSYw
JAYDVQQDDB1BcHBsZSBBcHAgQXR0ZXN0YXRpb24gUm9vdCBDQTETMBEGA1UECgwK
QXBwbGUgSW5jLjETMBEGA1UECAwKQ2FsaWZvcm5pYTAeFw0yMDAzMTgxODMyNTNa
Fw00NTAzMTUwMDAwMDBaMFIxJjAkBgNVBAMMHUFwcGxlIEFwcCBBdHRlc3RhdGlv
biBSb290IENBMRMwEQYDVQQKDApBcHBsZSBJbmMuMRMwEQYDVQQIDApDYWxpZm9y
bmlhMHYwEAYHKoZIzj0CAQYFK4EEACIDYgAERTHhmLW07ATaFQIEVwTtT4dyctdh
NbJhFs/Ii2FdCgAHGbpphY3+d8qjuDngIN3WVhQUBHAoMeQ/cLiP1sOUtgjqK9au
Yen1mMEvRq9Sk3Jm5X8U62H+xTD3FE9TgS41o0IwQDAPBgNVHRMBAf8EBTADAQH/
MB0GA1UdDgQWBBSskRBTM72+aEH/pwyp5frq5eWKoTAOBgNVHQ8BAf8EBAMCAQYw
CgYIKoZIzj0EAwMDaAAwZQIwQgFGnByvsiVbpTKwSga0kP0e8EeDS4+sQmTvb7vn
53O5+FRXgeLhpJ06ysC5PrOyAjEAp5U4xDgEgllF7En3VcE3iexZZtKeYnpqtijV
oyFraWVIyd/dganmrduC1bmTBGwD
-----END CERTIFICATE-----`);
export const APPLE_G3_RECEIPT_ROOT=Buffer.from(`-----BEGIN CERTIFICATE-----
MIICQzCCAcmgAwIBAgIILcX8iNLFS5UwCgYIKoZIzj0EAwMwZzEbMBkGA1UEAwwS
QXBwbGUgUm9vdCBDQSAtIEczMSYwJAYDVQQLDB1BcHBsZSBDZXJ0aWZpY2F0aW9u
IEF1dGhvcml0eTETMBEGA1UECgwKQXBwbGUgSW5jLjELMAkGA1UEBhMCVVMwHhcN
MTQwNDMwMTgxOTA2WhcNMzkwNDMwMTgxOTA2WjBnMRswGQYDVQQDDBJBcHBsZSBS
b290IENBIC0gRzMxJjAkBgNVBAsMHUFwcGxlIENlcnRpZmljYXRpb24gQXV0aG9y
aXR5MRMwEQYDVQQKDApBcHBsZSBJbmMuMQswCQYDVQQGEwJVUzB2MBAGByqGSM49
AgEGBSuBBAAiA2IABJjpLz1AcqTtkyJygRMc3RCV8cWjTnHcFBbZDuWmBSp3ZHtf
TjjTuxxEtX/1H7YyYl3J6YRbTzBPEVoA/VhYDKX1DyxNB0cTddqXl5dvMVztK517
IDvYuVTZXpmkOlEKMaNCMEAwHQYDVR0OBBYEFLuw3qFYM4iapIqZ3r6966/ayySr
MA8GA1UdEwEB/wQFMAMBAf8wDgYDVR0PAQH/BAQDAgEGMAoGCCqGSM49BAMDA2gA
MGUCMQCD6cHEFl4aXTQY2e3v9GwOAEZLuN+yRhHFD/3meoyhpmvOwgPUnPWTxnS4
at+qIxUCMG1mihDK1A3UT82NQz60imOlM27jbdoXt2QfyFMm+YhidDkLF1vLUagM
6BgD56KyKA==
-----END CERTIFICATE-----`);
export const APPLE_APP_ATTEST_ROOT_SHA256="1cb9823ba28ba6ad2d33a006941de2ae4f513ef1d4e831b9f7e0fa7b6242c932";
export const APPLE_G3_RECEIPT_ROOT_SHA256="63343abfb89a6a03ebb57e9b3f5fa7be7c4f5c756f3017b3a8c488c3653e9179";
const run=promisify(execFile);
const hash=(x:Buffer)=>createHash("sha256").update(x).digest("hex");
const signerMarker=Buffer.from("2a864886f763640c0f","hex");
function anchorMatches(root:Buffer,pin:string){try{return hash(new X509Certificate(root).raw)===pin;}catch{return false;}}
type ReceiptInput=Parameters<AppleAttestPolicy["verifyReceipt"]>[0];
/** Trusted absolute executable only. No shell, user file paths, network or
 * secrets. Temporary files contain public certificates and signed receipts,
 * removed on every outcome; all errors fail closed. */
export function createOpenSslPathVerifier(executable:string){
 return async (input:{leaf:Buffer;intermediates:Buffer[];root:Buffer;now:number})=>{
  if(!isAbsolute(executable)||input.intermediates.length!==1||!Number.isSafeInteger(input.now))return false;
  let dir:string|undefined;
  try{
    dir=await mkdtemp(join(tmpdir(),"oyi-app-attest-path-"));
    const put=async(name:string,b:Buffer)=>writeFile(join(dir!,name),new X509Certificate(b).toString(),{mode:0o600});
    await Promise.all([put("root.pem",input.root),put("leaf.pem",input.leaf),put("intermediate.pem",input.intermediates[0])]);
    // Apple's own published App Attest leaf lacks AKI, so openssl's optional
    // x509_strict rejects it. Standard PKIX verification remains enabled, with
    // exactly the supplied trusted root, strong authentication and depth.
    await run(executable,["verify","-trusted","root.pem","-untrusted","intermediate.pem","-no-CApath","-no-CAstore","-verify_depth","1","-purpose","any","-auth_level","2","-attime",String(Math.floor(input.now/1000)),"leaf.pem"],{cwd:dir,timeout:3000,maxBuffer:4096});
    return true;
  }catch{return false;}finally{if(dir)await rm(dir,{recursive:true,force:true}).catch(()=>{});}
 };
}
/** Validate the CMS, exact Apple receipt signer purpose and signed payload.
 * This port intentionally requires durable encrypted receipt retention from a
 * reviewed caller before attestation acceptance (no raw receipt in key table). */
export function createAppleReceiptVerifier(options:{opensslPath:string;retainVerifiedReceipt(input:ReceiptInput):Promise<boolean>}){
 return async(input:ReceiptInput)=>{
  if(!isAbsolute(options.opensslPath)||input.receipt.length>64*1024||!anchorMatches(APPLE_G3_RECEIPT_ROOT,APPLE_G3_RECEIPT_ROOT_SHA256))return false;
  let dir:string|undefined;
  try{
    dir=await mkdtemp(join(tmpdir(),"oyi-app-attest-receipt-"));
    await Promise.all([writeFile(join(dir,"root.pem"),APPLE_G3_RECEIPT_ROOT,{mode:0o600}),writeFile(join(dir,"receipt.der"),input.receipt,{mode:0o600})]);
    await run(options.opensslPath,["cms","-verify","-binary","-inform","DER","-in","receipt.der","-CAfile","root.pem","-no-CApath","-no-CAstore","-purpose","any","-x509_strict","-auth_level","2","-attime",String(Math.floor(input.now/1000)),"-out","payload.der","-signer","signer.pem"],{cwd:dir,timeout:3000,maxBuffer:4096});
    const signer=await readFile(join(dir,"signer.pem")),payload=await readFile(join(dir,"payload.der"));
    if(signer.toString().match(/-----BEGIN CERTIFICATE-----/g)?.length!==1||payload.length>64*1024)return false;
    const cert=new X509Certificate(signer);
    // The published Apple receipt sample uses this signer-purpose extension.
    // PKIX alone to general G3 root is not sufficient receipt authority.
    if(cert.ca||!appleCertificateExtension(cert,signerMarker).equals(Buffer.from("0500","hex"))||
       !verifyAppleReceiptPayload(payload,input))return false;
    return await options.retainVerifiedReceipt(input)===true;
  }catch{return false;}finally{if(dir)await rm(dir,{recursive:true,force:true}).catch(()=>{});}
 };
}
export function createPinnedAppleAttestPolicy(options:{appId:string;allowedValidationCategories:readonly number[];allowedBundleVersions:readonly string[];opensslPath:string;retainVerifiedReceipt(input:ReceiptInput):Promise<boolean>}):AppleAttestPolicy|null{
 if(!anchorMatches(APPLE_APP_ATTEST_ROOT,APPLE_APP_ATTEST_ROOT_SHA256)||!isAbsolute(options.opensslPath)||
 !options.allowedValidationCategories.length||!options.allowedValidationCategories.every(v=>v===2||v===4))return null;
 return {appId:options.appId,allowedValidationCategories:options.allowedValidationCategories,allowedBundleVersions:options.allowedBundleVersions,
 rootCertificate:APPLE_APP_ATTEST_ROOT,rootSha256:APPLE_APP_ATTEST_ROOT_SHA256,
 verifyCertificatePath:createOpenSslPathVerifier(options.opensslPath),verifyReceipt:createAppleReceiptVerifier(options)};
}
