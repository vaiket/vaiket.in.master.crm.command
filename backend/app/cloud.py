"""Supabase REST client for the cloud-only FastAPI boundary."""
from __future__ import annotations
import json
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from .config import get_settings

class SupabaseError(RuntimeError):
    def __init__(self, status: int, message: str):
        self.status = status
        super().__init__(message)

class SupabaseREST:
    def __init__(self, token: str | None = None, service: bool = False):
        settings = get_settings()
        if not settings.supabase_url or not settings.supabase_publishable_key:
            raise SupabaseError(503, "Supabase credentials are not configured")
        self.base = settings.supabase_url.rstrip("/")
        self.key = settings.supabase_secret_key if service else settings.supabase_publishable_key
        self.token = token

    def request(self, method: str, path: str, *, params: dict[str, Any] | None = None,
                body: Any = None, prefer: str | None = None) -> Any:
        url = f"{self.base}{path}"
        if params:
            url += "?" + urlencode([(k, str(v)) for k, v in params.items() if v is not None])
        headers = {"apikey": self.key, "Accept": "application/json"}
        if self.token: headers["Authorization"] = f"Bearer {self.token}"
        if body is not None: headers["Content-Type"] = "application/json"
        if prefer: headers["Prefer"] = prefer
        request = Request(url, method=method, headers=headers,
                          data=json.dumps(body).encode() if body is not None else None)
        try:
            with urlopen(request, timeout=20) as response:
                raw = response.read()
                return json.loads(raw) if raw else None
        except HTTPError as error:
            raw = error.read().decode("utf-8", "replace")
            try: detail = json.loads(raw)
            except json.JSONDecodeError: detail = raw
            raise SupabaseError(error.code, str(detail)) from error
        except URLError as error:
            raise SupabaseError(503, f"Supabase request failed: {error.reason}") from error

def user_client(token: str) -> SupabaseREST:
    return SupabaseREST(token=token)
