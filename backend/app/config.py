from functools import lru_cache
from pydantic_settings import BaseSettings, SettingsConfigDict

class Settings(BaseSettings):
    supabase_url: str = ""
    supabase_publishable_key: str = ""
    supabase_secret_key: str = ""
    database_url: str = ""
    jwt_secret_key: str = ""
    jwt_algorithm: str = "HS256"
    access_token_expire_minutes: int = 30
    frontend_origin: str = "http://localhost:3000"
    groq_api_key: str = ""
    openai_api_key: str = ""
    google_cloud_project: str = ""
    google_application_credentials: str = ""
    asterisk_ari_base_url: str = ""
    asterisk_ari_username: str = ""
    asterisk_ari_password: str = ""
    dialing_enabled: bool = False
    audio_injection_verified: bool = False
    recording_storage_limit_bytes: int = 5368709120
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

@lru_cache
def get_settings() -> Settings:
    return Settings()
