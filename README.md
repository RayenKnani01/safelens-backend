# SafeLens Backend
FastAPI API for SafeLens (HSE inspection platform, ETAP PFE).

```bash
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload   # http://localhost:8000/health
pytest
```
Full stack (Postgres, Redis, MinIO, Ollama): see the `safelens` hub repo.
