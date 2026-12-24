# Local development commands. Run `make api` and `make web` in two terminals.
.PHONY: sync sync-laya api api-laya web test e2e eval-laya eval-laya-holdout eval-fallacies build

sync:
	cd ai-backend && uv sync
	cd web && npm ci

sync-laya:
	cd ai-backend && uv sync --extra laya

api:
	cd ai-backend && env -u OPENAI_API_KEY -u OPENAI_BASE_URL -u OPENAI_API_BASE -u OPENAI_MODEL uv run python -m uvicorn app.main:app --reload --env-file .env --host 127.0.0.1 --port 8000

api-laya:
	cd ai-backend && env -u OPENAI_API_KEY -u OPENAI_BASE_URL -u OPENAI_API_BASE -u OPENAI_MODEL ENABLE_LAYA_TACTICS=true uv run --extra laya uvicorn app.main:app --reload --env-file .env --host 127.0.0.1 --port 8000

web:
	cd web && npm run dev

test:
	cd ai-backend && uv run ruff check . && uv run python -m pytest
	cd web && npx tsc -b

e2e:
	cd web && npm run test:e2e

eval-laya:
	cd ai-backend && ENABLE_LAYA_TACTICS=true uv run --extra laya python evals/evaluate_laya.py

eval-laya-holdout:
	cd ai-backend && ENABLE_LAYA_TACTICS=true uv run --extra laya python evals/evaluate_laya.py --data evals/laya_holdout.jsonl

eval-fallacies:
	cd ai-backend && uv run python evals/evaluate_fallacies.py

build:
	cd web && npm run build
