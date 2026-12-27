import { S3Client, GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

function settings(){const bucket=process.env.TIGRIS_BUCKET??process.env.TIGRIS_BUCKET_NAME; if(!bucket||!process.env.TIGRIS_ACCESS_KEY_ID||!process.env.TIGRIS_SECRET_ACCESS_KEY)throw new Error("Tigris server credentials are not configured");return {bucket,client:new S3Client({endpoint:process.env.TIGRIS_ENDPOINT??"https://fly.storage.tigris.dev",region:process.env.TIGRIS_REGION??"auto",credentials:{accessKeyId:process.env.TIGRIS_ACCESS_KEY_ID,secretAccessKey:process.env.TIGRIS_SECRET_ACCESS_KEY},forcePathStyle:false})};}
export async function getRecordingUrl(objectKey:string){const s=settings();return getSignedUrl(s.client,new GetObjectCommand({Bucket:s.bucket,Key:objectKey}),{expiresIn:Number(process.env.RECORDING_SIGNED_URL_SECONDS??300)});}
export async function putRecording(objectKey:string, body:Uint8Array, contentType="audio/wav") { const s=settings(); await s.client.send(new PutObjectCommand({Bucket:s.bucket,Key:objectKey,Body:body,ContentType:contentType})); return { bucket:s.bucket, objectKey }; }
