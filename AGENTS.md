# Repository Guidelines

## Project Structure & Module Organization
- `extension/` bundles the Manifest V3 Chrome extension: `content-script.js` scrapes tweets, `service-worker.js` orchestrates batching, and the `*.html`/`*.js` pairs back the side panel, history view, and options UI.
- `backend/` hosts the FastAPI service. Core logic lives in `app/` (`main.py`, `models.py`, `schemas.py`, `database.py`), persistent SQLite data under `data/`, and request logs in `logs/`.
- Keep configuration JSON in the extension directory and backend-only assets under `backend/` to prevent accidental cross-dependencies.

## Build, Test, and Development Commands
- `cd backend; docker compose up --build -d` builds the API container, applies migrations (via SQLAlchemy metadata creation), and starts FastAPI on `http://localhost:8000`.
- `cd backend; python -m venv .venv && .\.venv\Scripts\activate && pip install -r requirements.txt` prepares a local dev environment; run with `uvicorn app.main:app --reload --port 8000`.
- `curl http://localhost:8000/health` confirms backend availability; `curl -X POST http://localhost:8000/ingest -d @sample.json -H "Content-Type: application/json"` validates ingest paths.
- Load the extension via `chrome://extensions` → “加载已解压的扩展程序” → select `extension/`; use the side panel to trigger manual flushes during testing.

## Coding Style & Naming Conventions
- Python modules follow PEP 8: 4-space indents, snake_case functions, type hints (see `app/main.py`), and explicit logger usage. Add new ORM models to `models.py` and align schema names with JSON payload keys.
- JavaScript files prefer `const`/`let`, camelCase helpers, single quotes, terminating semicolons, and plain objects for state. Extend shared utilities near the top-level constants to keep batching logic centralized.

## Testing Guidelines
- No automated suite exists yet; when adding tests, place FastAPI/SQLAlchemy cases under `backend/tests/` and use `pytest` + `httpx.AsyncClient` to hit routes.
- For manual checks, seed payloads in `backend/data/` and verify queue behaviour through the side panel plus `GET /batches` and `GET /tweets` diffing against the database.

## Commit & Pull Request Guidelines
- Recent history uses short summaries (e.g., “update”, “添加后端服务/前端渲染界面”); keep messages brief, present-tense, and scoped to the change, optionally including Chinese context when helpful.
- Pull requests should describe user-visible behaviour, list tested commands (Docker and local uvicorn), attach side panel screenshots for UI tweaks, and reference related issues or tickets before requesting review.

## Security & Configuration Tips
- Keep backend endpoints private in production; restrict CORS and protect the `backend/data/ingest.db` file when deploying.
- Avoid hardcoding secrets in the extension; rely on the options UI and `chrome.storage` for runtime configuration, and clear queues before sharing debug bundles.
