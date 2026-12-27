from __future__ import annotations
import os, tempfile
from pathlib import Path
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from ..cloud import SupabaseError, user_client
from ..config import get_settings
from ..security import get_current_user, oauth2_scheme
from ..storage.tigris import RecordingStorageSettings, signed_audio_url, upload_recording

router = APIRouter(prefix="/api/recordings", tags=["recordings"])

@router.post("/upload", status_code=201)
async def upload(file: UploadFile = File(...), direction: str = Form(...), call_history_id: str | None = Form(None), lead_id: str | None = Form(None),
                 token: str = Depends(oauth2_scheme), _: dict = Depends(get_current_user)):
    if direction not in {"incoming", "outgoing"}: raise HTTPException(400, "direction must be incoming or outgoing")
    raw = await file.read()
    if not raw or len(raw) > 100 * 1024 * 1024: raise HTTPException(400, "Recording must be between 1 byte and 100 MB")
    temp: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=Path(file.filename or "recording").suffix) as handle:
            temp = Path(handle.name); handle.write(raw)
        result = upload_recording(temp, os.urandom(8).hex(), RecordingStorageSettings())
        client = user_client(token)
        existing = client.request("GET", "/rest/v1/recordings", params={"select":"id,status,object_key", "checksum_sha256":f"eq.{result['checksum_sha256']}", "limit":1})
        if existing: return {"id":existing[0]["id"], "status":existing[0]["status"], "object_key":existing[0]["object_key"], "deduplicated":True}
        body = {"call_history_id":call_history_id, "lead_id":lead_id, "direction":direction, "status":"ready",
                "object_key":result["object_key"], "original_filename":file.filename, "content_type":"audio/mpeg", "format":"mp3",
                "bitrate_kbps":32, "sample_rate_hz":16000, "channels":1, "size_bytes":result["size_bytes"],
                "checksum_sha256":result["checksum_sha256"], "upload_attempts":result["upload_attempts"]}
        rows = client.request("POST", "/rest/v1/recordings", body=body, prefer="return=representation")
        return {"id":rows[0]["id"], "status":"ready", "object_key":result["object_key"], "deduplicated":False}
    except SupabaseError as error:
        raise HTTPException(error.status if error.status in {400,401,403,409} else 502, str(error)) from error
    except Exception as error:
        raise HTTPException(502, f"Recording upload failed: {error}") from error
    finally:
        if temp: temp.unlink(missing_ok=True)

@router.get("/{recording_id}/url")
def recording_url(recording_id: str, token: str = Depends(oauth2_scheme), _: dict = Depends(get_current_user)):
    try:
        rows = user_client(token).request("GET", "/rest/v1/recordings", params={"select":"object_key,status", "id":f"eq.{recording_id}", "limit":1})
    except SupabaseError as error:
        raise HTTPException(error.status if error.status in {401,403,404} else 502, str(error)) from error
    if not rows or rows[0]["status"] != "ready" or not rows[0].get("object_key"): raise HTTPException(404, "Recording is not ready")
    return {"url":signed_audio_url(rows[0]["object_key"], RecordingStorageSettings())}
