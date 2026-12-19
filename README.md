# SafeLens Backend
FastAPI API for SafeLens (HSE inspection platform, ETAP PFE).

## Run locally
```bash
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env            # set JWT_SECRET, ADMIN_PASSWORD
alembic upgrade head            # create / update tables
python -m app.scripts.seed      # admin + 1 demo user per role
uvicorn app.main:app --reload   # http://localhost:8000/docs
pytest
```
With Docker (full stack), use the `safelens` hub repo.

## Auth (Sprint 1)
| Endpoint | Who | What |
|---|---|---|
| `POST /auth/login` | all | JSON `{email, password}` → JWT |
| `POST /auth/token` | all | OAuth2 form (Swagger "Authorize") |
| `GET /auth/me` | logged in | current profile |
| `POST /auth/me/password` | logged in | change password |
| `GET/POST /users`, `PATCH /users/{id}` | admin | manage accounts and roles |

Roles: `inspector`, `supervisor`, `hse_manager`, `admin`, `viewer`.
Protect a route: `dependencies=[Depends(require_roles(Role.supervisor, Role.hse_manager))]`.

Demo accounts (password `Demo@2026`): `inspecteur@`, `superviseur@`, `hse@`, `direction@safelens.tn`.

## Migrations
After changing `app/models`: `alembic revision --autogenerate -m "what changed"`, review it, then `alembic upgrade head`.
