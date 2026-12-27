"""Server-side AI provider boundaries; no model is downloaded locally."""
from __future__ import annotations
from dataclasses import dataclass
from .config import get_settings

@dataclass(frozen=True)
class ProviderAvailability:
    groq_whisper_large_v3_turbo: bool
    openai: bool
    google_chirp_3_hd: bool

def provider_availability() -> ProviderAvailability:
    settings = get_settings()
    return ProviderAvailability(bool(settings.groq_api_key), bool(settings.openai_api_key), bool(settings.google_cloud_project and settings.google_application_credentials))

def require_provider(name: str) -> None:
    if not getattr(provider_availability(), name, False):
        raise RuntimeError(f"{name} credentials are not configured")
