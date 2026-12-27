from fastapi import Depends,HTTPException,status
from fastapi.security import OAuth2PasswordBearer
from .cloud import SupabaseError, user_client
oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/auth/login")
def get_current_user(token: str = Depends(oauth2_scheme)) -> dict:
    error = HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired Supabase session", headers={"WWW-Authenticate":"Bearer"})
    try:
        user = user_client(token).request("GET", "/auth/v1/user")
        if not user or not user.get("id"): raise error
        profile = user_client(token).request("GET", "/rest/v1/profiles", params={"select":"id,full_name,role", "id":f"eq.{user['id']}", "limit":1})
        user["profile"] = profile[0] if profile else {"role":"agent"}
        return user
    except (SupabaseError, HTTPException): raise error
def require_roles(*roles: str):
    def checker(user: dict = Depends(get_current_user)) -> dict:
        if user.get("profile", {}).get("role") not in roles: raise HTTPException(403, "Insufficient role permissions")
        return user
    return checker
