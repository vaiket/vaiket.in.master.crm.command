import { S3Client, GetObjectCommand, HeadObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";

function settings(){const bucket=process.env.TIGRIS_BUCKET??process.env.TIGRIS_BUCKET_NAME; if(!bucket||!process.env.TIGRIS_ACCESS_KEY_ID||!process.env.TIGRIS_SECRET_ACCESS_KEY)throw new Error("Tigris server credentials are not configured");return {bucket,client:new S3Client({endpoint:process.env.TIGRIS_ENDPOINT??"https://fly.storage.tigris.dev",region:process.env.TIGRIS_REGION??"auto",credentials:{accessKeyId:process.env.TIGRIS_ACCESS_KEY_ID,secretAccessKey:process.env.TIGRIS_SECRET_ACCESS_KEY},forcePathStyle:false})};}
export async function getRecordingUrl(objectKey:string){const s=settings();return getSignedUrl(s.client,new GetObjectCommand({Bucket:s.bucket,Key:objectKey}),{expiresIn:Number(process.env.RECORDING_SIGNED_URL_SECONDS??300)});}
export async function putRecording(objectKey:string, body:Uint8Array, contentType="audio/wav", checksumSha256?:string) { const s=settings(); await s.client.send(new PutObjectCommand({Bucket:s.bucket,Key:objectKey,Body:body,ContentType:contentType,Metadata:checksumSha256?{sha256:checksumSha256}:undefined})); return { bucket:s.bucket, objectKey }; }
export async function putRecordingFile(objectKey:string, path:string, contentLength:number, contentType="audio/wav", checksumSha256?:string) { const s=settings(); await s.client.send(new PutObjectCommand({Bucket:s.bucket,Key:objectKey,Body:createReadStream(path),ContentLength:contentLength,ContentType:contentType,Metadata:checksumSha256?{sha256:checksumSha256}:undefined})); return { bucket:s.bucket, objectKey }; }
export async function headRecording(objectKey:string) { const s=settings(); try { const head=await s.client.send(new HeadObjectCommand({Bucket:s.bucket,Key:objectKey})); return {sizeBytes:head.ContentLength??null,checksumSha256:head.Metadata?.sha256??null}; } catch(error) { const status=(error as {$metadata?:{httpStatusCode?:number}}).$metadata?.httpStatusCode; if(status===404)return null; throw error; } }
export async function verifyRecording(objectKey:string, expectedSize:number, expectedSha256:string) {
  const s=settings(); const result=await s.client.send(new GetObjectCommand({Bucket:s.bucket,Key:objectKey}));
  if(!result.Body) return false;
  const hash=createHash("sha256"); let size=0;
  for await(const chunk of result.Body as AsyncIterable<Uint8Array>) { hash.update(chunk); size+=chunk.length; }
  return size===expectedSize && hash.digest("hex")===expectedSha256;
}
