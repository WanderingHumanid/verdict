"""Launch the hosted demo without overwriting the local model configuration."""
import os
import sys

from dotenv import load_dotenv

load_dotenv(".env")
for key in ("DEEPRELAY_API_KEY", "DEEPGRAM_API_KEY"):
    if not os.getenv(key, "").strip():
        raise SystemExit(f"Set {key} in ai-backend/.env or the environment.")

os.environ.update(
    VERDICT_HOSTED="1",
    LLM_PROVIDER="openai",
    LLM_LOCAL_FIRST="0",
    OPENAI_API_KEY=os.environ["DEEPRELAY_API_KEY"].strip(),
    OPENAI_BASE_URL="https://api.deeprelay.ai/v1",
    OPENAI_MODEL="deeprelay/deepseek-v4.1-flash-1214",
    OPENAI_JSON_MODE="json_object",
    OPENAI_REASONING_EFFORT="none",
    STT_PROVIDER="deepgram",
    VOICE_TTS="deepgram",
)

if __name__ == "__main__":
    if "--smoke" in sys.argv:
        from scripts.local_smoke import main

        main(hosted=True)
    else:
        import uvicorn

        public = os.getenv("DEPLOYMENT_ENV", "").strip().lower() in {"production", "public"}
        uvicorn.run(
            "app.main:app",
            host="0.0.0.0" if public else "127.0.0.1",
            port=int(os.getenv("PORT", "8000")) if public else 8000,
        )

