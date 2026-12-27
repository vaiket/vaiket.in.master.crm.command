"""Private Tigris S3-compatible storage for normalized call recordings."""
from __future__ import annotations
import hashlib, os, shutil, subprocess, tempfile
from dataclasses import dataclass
from pathlib import Path
import boto3
from botocore.config import Config
@dataclass(frozen=True)
class RecordingStorageSettings:
    endpoint:str=os.getenv("TIGRIS_ENDPOINT","https://fly.storage.tigris.dev"); bucket:str=os.getenv("TIGRIS_BUCKET",os.getenv("TIGRIS_BUCKET_NAME","")); access_key:str=os.getenv("TIGRIS_ACCESS_KEY_ID",""); secret_key:str=os.getenv("TIGRIS_SECRET_ACCESS_KEY",""); ffmpeg_bin:str=os.getenv("FFMPEG_BIN","ffmpeg"); signed_url_seconds:int=int(os.getenv("RECORDING_SIGNED_URL_SECONDS","300"))
def _client(s:RecordingStorageSettings):return boto3.client("s3",endpoint_url=s.endpoint,aws_access_key_id=s.access_key,aws_secret_access_key=s.secret_key,region_name="auto",config=Config(signature_version="s3v4"))
def normalize_to_mp3(source:Path,target:Path,s:RecordingStorageSettings)->None:
    if shutil.which(s.ffmpeg_bin):
        command=[s.ffmpeg_bin,"-y","-i",str(source),"-vn","-codec:a","libmp3lame","-b:a","32k","-ac","1","-ar","16000",str(target)]
    elif shutil.which("sox"):
        command=["sox",str(source),"-r","16000","-c","1","-C","32",str(target)]
    else:
        raise RuntimeError("No audio encoder available: install ffmpeg (preferred) or sox")
    result=subprocess.run(command,capture_output=True,text=True)
    if result.returncode:raise RuntimeError(f"ffmpeg conversion failed: {result.stderr[-500:]}")
def object_key(call_id:str,checksum:str)->str:return f"recordings/{checksum}.mp3"
def upload_recording(source:Path,call_id:str,s:RecordingStorageSettings,attempts:int=3)->dict[str,str|int]:
    if not s.bucket or not s.access_key or not s.secret_key:raise RuntimeError("Tigris storage credentials are not configured")
    with tempfile.TemporaryDirectory() as tmp:
        target=Path(tmp)/f"{call_id}.mp3";normalize_to_mp3(source,target,s);checksum=hashlib.sha256(target.read_bytes()).hexdigest();key=object_key(call_id,checksum);client=_client(s)
        for attempt in range(1,attempts+1):
            try:client.head_object(Bucket=s.bucket,Key=key);return {"object_key":key,"checksum_sha256":checksum,"size_bytes":target.stat().st_size,"upload_attempts":attempt,"deduplicated":1}
            except client.exceptions.ClientError as e:
                if e.response.get("ResponseMetadata",{}).get("HTTPStatusCode") not in (400,404):raise
            try:client.upload_file(str(target),s.bucket,key,ExtraArgs={"ContentType":"audio/mpeg","Metadata":{"bitrate":"32","sample-rate":"16000","channels":"1"}});return {"object_key":key,"checksum_sha256":checksum,"size_bytes":target.stat().st_size,"upload_attempts":attempt,"deduplicated":0}
            except Exception:
                if attempt==attempts:raise
        raise RuntimeError("Tigris upload failed after retries")
def signed_audio_url(key:str,s:RecordingStorageSettings)->str:return _client(s).generate_presigned_url("get_object",Params={"Bucket":s.bucket,"Key":key},ExpiresIn=s.signed_url_seconds)
def delete_recording(key:str,s:RecordingStorageSettings)->None:
    if not key:return
    _client(s).delete_object(Bucket=s.bucket,Key=key)
