from __future__ import annotations
from datetime import datetime, timezone
from fastapi import APIRouter, Depends, HTTPException
from ..config import get_settings
from ..security import get_current_user, oauth2_scheme
from ..cloud import SupabaseError, user_client

router = APIRouter(prefix="/api/operations", tags=["operations"])

@router.get("/status")
def status(_: dict = Depends(get_current_user)):
    s = get_settings()
    return {
        "checked_at": datetime.now(timezone.utc).isoformat(),
        "architecture": "cloud-only",
        "providers": {
            "supabase": bool(s.supabase_url and s.supabase_publishable_key),
            "groq_whisper_large_v3_turbo": bool(s.groq_api_key),
            "openai": bool(s.openai_api_key),
            "google_chirp_3_hd": bool(s.google_cloud_project and s.google_application_credentials),
            "tigris": bool(s.recording_storage_limit_bytes),
            "asterisk": bool(s.asterisk_ari_base_url),
        },
        "dialing": {"enabled": bool(s.dialing_enabled and s.audio_injection_verified),
                    "configured_enabled": s.dialing_enabled,
                    "audio_injection_verified": s.audio_injection_verified,
                    "concurrency_per_sim": 1},
        "recording_storage_limit_bytes": s.recording_storage_limit_bytes,
    }

@router.get("/usage")
def usage(token: str = Depends(oauth2_scheme), _: dict = Depends(get_current_user)):
    try:
        client = user_client(token)
        rows = client.request("GET", "/rest/v1/integration_usage", params={"select":"*", "order":"created_at.desc", "limit":500})
        limits = client.request("GET", "/rest/v1/spending_limits", params={"select":"*"})
        return {"usage": rows, "limits": limits}
    except SupabaseError as error:
        raise HTTPException(error.status if error.status in {401,403,404} else 502, str(error)) from error
