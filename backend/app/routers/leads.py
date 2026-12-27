from __future__ import annotations
from fastapi import APIRouter, Depends, HTTPException, Query
from ..cloud import SupabaseError, user_client
from ..schemas import LeadCreate, LeadUpdate
from ..security import get_current_user, require_roles, oauth2_scheme

router = APIRouter(prefix="/api/leads", tags=["leads"])
def cloud_error(error: SupabaseError) -> HTTPException:
    return HTTPException(error.status if error.status in {400,401,403,404,409} else 502, str(error))

@router.get("")
def list_leads(q: str | None = Query(None), status: str | None = None, token: str = Depends(oauth2_scheme), _: dict = Depends(get_current_user)):
    params = {"select":"*", "order":"created_at.desc", "limit":500}
    if status and status != "all": params["status"] = f"eq.{status}"
    if q: params["or"] = f"(name.ilike.*{q}*,company.ilike.*{q}*,email.ilike.*{q}*,phone.ilike.*{q}*)"
    try: return user_client(token).request("GET", "/rest/v1/leads", params=params)
    except SupabaseError as error: raise cloud_error(error)

@router.post("", status_code=201)
def create_lead(payload: LeadCreate, token: str = Depends(oauth2_scheme), user: dict = Depends(get_current_user)):
    body = payload.model_dump(); body["owner_id"] = user["id"]
    try:
        result = user_client(token).request("POST", "/rest/v1/leads", body=body, prefer="return=representation")
        return result[0] if result else None
    except SupabaseError as error: raise cloud_error(error)

@router.patch("/{lead_id}")
def update_lead(lead_id: str, payload: LeadUpdate, token: str = Depends(oauth2_scheme), _: dict = Depends(get_current_user)):
    try:
        result = user_client(token).request("PATCH", "/rest/v1/leads", params={"id":f"eq.{lead_id}"}, body=payload.model_dump(exclude_unset=True), prefer="return=representation")
        if not result: raise HTTPException(404, "Lead not found")
        return result[0]
    except SupabaseError as error: raise cloud_error(error)

@router.delete("/{lead_id}", status_code=204)
def delete_lead(lead_id: str, token: str = Depends(oauth2_scheme), _: dict = Depends(require_roles("admin", "manager"))):
    try: user_client(token).request("DELETE", "/rest/v1/leads", params={"id":f"eq.{lead_id}"})
    except SupabaseError as error: raise cloud_error(error)
