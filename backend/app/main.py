from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from .config import get_settings
from .routers import auth,leads,recordings,ws,operations
s=get_settings();app=FastAPI(title="Vaiket AI CRM API",version="1.0.0")
app.add_middleware(CORSMiddleware,allow_origins=[s.frontend_origin],allow_credentials=True,allow_methods=["*"],allow_headers=["*"])
app.include_router(auth.router);app.include_router(leads.router);app.include_router(recordings.router);app.include_router(ws.router);app.include_router(operations.router)
@app.get("/health",tags=["system"])
def health():return {"status":"ok","service":"vaiket-crm-api","architecture":"cloud-only","dialing_enabled":False}
