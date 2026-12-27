# Vaiket AI CRM API

```bash
cd backend
python -m venv .venv
source .venv/bin/activate  # Windows: .venv\\Scripts\\activate
pip install -r requirements.txt
cp .env.example .env
alembic upgrade head
uvicorn app.main:app --reload --port 8000
```

All secrets belong in `.env`; never commit the real file. Protected routes use bearer JWTs. Lead deletion requires `manager` or `admin` role. The WebSocket endpoint is `/ws/events`.
