from __future__ import annotations
import json
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from fastapi import APIRouter, Depends, HTTPException, status
from ..config import get_settings
from ..security import get_current_user

router = APIRouter(prefix="/api/auth", tags=["auth"])

@router.post("/register", status_code=403)
def register_disabled():
    raise HTTPException(403, "Public signup is disabled for this private CRM")

@router.post("/login")
def login(payload: dict):
    settings = get_settings()
    if not settings.supabase_url or not settings.supabase_publishable_key:
        raise HTTPException(503, "Supabase credentials are not configured")
    email, password = payload.get("email"), payload.get("password")
    if not email or not password: raise HTTPException(400, "Email and password are required")
    request = Request(f"{settings.supabase_url.rstrip('/')}/auth/v1/token?grant_type=password", method="POST",
        headers={"apikey":settings.supabase_publishable_key,"Content-Type":"application/json"},
        data=json.dumps({"email":email,"password":password}).encode())
    try:
        with urlopen(request, timeout=20) as response: return json.loads(response.read())
    except HTTPError as error:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid email or password") from error

@router.get("/me")
def me(user: dict = Depends(get_current_user)): return user
