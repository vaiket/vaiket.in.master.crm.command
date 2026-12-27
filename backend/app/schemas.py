from datetime import datetime
from pydantic import BaseModel, ConfigDict, EmailStr, Field
class Token(BaseModel): access_token:str; token_type:str="bearer"
class UserCreate(BaseModel): email:EmailStr; full_name:str=Field(min_length=2,max_length=120); password:str=Field(min_length=8,max_length=128); role:str="member"
class UserRead(BaseModel): model_config=ConfigDict(from_attributes=True); id:int; email:EmailStr; full_name:str; role:str
class LeadBase(BaseModel):
    name:str=Field(min_length=1,max_length=120)
    company:str=""
    email:str|None=None
    phone:str|None=None
    source:str="Manual"
    status:str="new"
    consented_to_call:bool=False
    consented_at:datetime|None=None
    do_not_contact:bool=False
    consent_source:str|None=None
    notes:str=""
    metadata:dict=Field(default_factory=dict)
class LeadCreate(LeadBase): pass
class LeadUpdate(BaseModel):
    name:str|None=None; company:str|None=None; email:str|None=None; phone:str|None=None; source:str|None=None; status:str|None=None
    consented_to_call:bool|None=None; consented_at:datetime|None=None; do_not_contact:bool|None=None; consent_source:str|None=None; notes:str|None=None; metadata:dict|None=None
class LeadRead(LeadBase): model_config=ConfigDict(from_attributes=True); id:str; owner_id:str|None; created_at:datetime; updated_at:datetime
