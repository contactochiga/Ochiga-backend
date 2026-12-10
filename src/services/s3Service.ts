// src/services/s3Service.ts
import AWS from "aws-sdk";

const accessKeyId =
  process.env.AWS_ACCESS_KEY ||
  process.env.AWS_ACCESS_KEY_ID ||
  process.env.S3_ACCESS_KEY;
const secretAccessKey =
  process.env.AWS_SECRET_KEY ||
  process.env.AWS_SECRET_ACCESS_KEY ||
  process.env.S3_SECRET_KEY;
const region = process.env.AWS_REGION || process.env.S3_REGION;
const bucket =
  process.env.AWS_S3_BUCKET ||
  process.env.S3_BUCKET ||
  process.env.AWS_BUCKET;

const s3 = new AWS.S3({
  accessKeyId,
  secretAccessKey,
  region,
});

export async function uploadToS3(filename: string, buffer: Buffer, mime: string): Promise<string> {
  if (!bucket) {
    throw new Error("Media storage is not configured (missing AWS_S3_BUCKET/S3_BUCKET).");
  }

  const params = {
    Bucket: bucket,
    Key: filename,
    Body: buffer,
    ContentType: mime,
    ACL: "public-read",
  };

  await s3.putObject(params).promise();

  return `https://${bucket}.s3.amazonaws.com/${filename}`;
}

/** Only sign objects in the configured bucket, and only after callers authorize the post. */
export function communityMediaKey(url:string,estateId:string):string|null {
 if(!bucket||!estateId)return null;
 try {
  const parsed=new URL(url);
  const hosts=[`${bucket}.s3.amazonaws.com`,`${bucket}.s3.${region}.amazonaws.com`,`${bucket}.s3-${region}.amazonaws.com`];
  if(parsed.protocol!=="https:"||!hosts.includes(parsed.hostname)||parsed.username||parsed.password||parsed.port)return null;
  const key=decodeURIComponent(parsed.pathname.slice(1));
  const prefix="community/"+estateId.toLowerCase().replace(/[^a-z0-9-_]/g,"-")+"/";
  if(!key.startsWith(prefix)||!/^community\/[a-z0-9_-]+\/[a-z0-9_-]+\/(images|videos)\/[a-z0-9_.-]+$/.test(key))return null;
  return key;
 } catch{return null;}
}
export async function signedCommunityMediaUrl(url:string,estateId:string):Promise<string|null>{
 const key=communityMediaKey(url,estateId);
 if(!key||!bucket)return null;
 try {
  await s3.headObject({Bucket:bucket,Key:key}).promise();
 } catch(error) {
  throw Object.assign(new Error("Community object verification failed"),{code:(error as any)?.code||"HeadObjectFailed",storageStage:"head_object"});
 }
 try {
  return await s3.getSignedUrlPromise("getObject",{Bucket:bucket,Key:key,Expires:300});
 } catch(error) {
  throw Object.assign(new Error("Community media signing failed"),{code:(error as any)?.code||"SigningFailed",storageStage:"sign_url"});
 }
}
export async function uploadPrivateCommunityMedia(key:string,buffer:Buffer,mime:string):Promise<string>{
 if(!bucket)throw new Error("Community media storage unavailable");
 await s3.putObject({Bucket:bucket,Key:key,Body:buffer,ContentType:mime}).promise();
 return `https://${bucket}.s3.amazonaws.com/${key}`;
}
