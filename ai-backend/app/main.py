import asyncio
import ipaddress
import json
import logging
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from urllib.parse import urlparse

from fastapi import Depends, FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from httpx import HTTPError
from starlette.requests import Request
from starlette.types import Receive, Scope, Send

from . import byok as _byok
from .agents.debate import check_reply, guard_diagnostics, respond_stream
from .agents.guard import classify_turn, redirect_reply
from .agents.laya_selector import is_available as laya_available
from .agents.llm import chat
from .agents.skills import Findings, SkillCheck, assess_skills, get_skill_history
from .auth import authenticate_request
from .auth import configured as auth_configured
from .local_models import DEFAULT_LOCAL_MODEL, LocalModel
from .providers import (
    ensure_provider,
    hosted_is_local,
    installed_local_models,
    is_available,
    is_loaded,
    list_hosted_models,
    local_model,
    model_name,
    unavailable_hint,
    use_model,
)
from .providers import (
    provider as llm_provider,
)
from .providers import (
    warm as warm_model,
)
from .rate_limit import client_key, enforce_model_rate_limit, request_limiter
from .runtime_config import PUBLIC_ENVIRONMENTS, validate_deployment
from .schemas import (
    AnalysisEnvelope,
    AnalysisRequest,
    BYOKTestRequest,
    ChallengeRequest,
    ChallengeResponse,
    DebateRequest,
    JudgeRequest,
    JudgeVerdict,
    PlanRequest,
    PlanResponse,
    PresentationReport,
    PresentationRequest,
    PresentationTranscriptResponse,
    SkillHistory,
)
from .speech import (
    MAX_AUDIO_MB,
    AudioValidationError,
    check_duration,
    probe_duration,
    transcription_available,
    validate_audio,
)
from .usage_limits import follow_up_limiter
from .voice.routes import router as voice_router
from .voice.routes import warm_local_voice


class HealthCheckTrustedHost(TrustedHostMiddleware):
    """Validate hosts for the app, but let platform probes reach /api/health.

    Free hosts run health checks from internal addresses with a Host header
    that is not the public service hostname. The endpoint only reports status,
    so it can safely skip host validation.
    """

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope.get("path") == "/api/health":
            await self.app(scope, receive, send)
            return
        await super().__call__(scope, receive, send)


# The agent graphs log through logging.info; LOG_LEVEL=WARNING silences them.
LOG_LEVEL = os.getenv("LOG_LEVEL", "INFO").strip().upper() or "INFO"
logging.basicConfig(
    level=getattr(logging, LOG_LEVEL, logging.INFO),
    format="%(levelname)s %(name)s: %(message)s",
)

logger = logging.getLogger(__name__)
# Tests and tiny machines can skip the startup model load; turns still work.
WARMUP_ENABLED = os.getenv("MODEL_WARMUP", "on").strip().lower() not in (
    "off",
    "0",
    "false",
    "no",
)
MAX_ACTIVE_STREAMS = max(1, int(os.getenv("MAX_ACTIVE_STREAMS", "2")))
stream_slots = asyncio.Semaphore(MAX_ACTIVE_STREAMS)
# Serialise warm-ups. Two selected models loading at once can make Ollama evict
# the model that the first request is already using.
warmup_lock = asyncio.Lock()
STREAM_DONE = "data: [DONE]\n\n"
BUSY_MESSAGE = "The opponent could not finish this turn. Please try again."


def sse_event(kind: str, text: str) -> str:
    """One server-sent event keyed by its event kind."""
    return f"data: {json.dumps({kind: text}, ensure_ascii=False)}\n\n"


ANALYSIS_DONE = "event: done\ndata: [DONE]\n\n"


def analysis_event(kind: str, payload: dict) -> str:
    """One named server-sent event for the progressive review."""
    return f"event: {kind}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"


def _analysis_envelope(
    report: dict | None, gaps: list[str], request: AnalysisRequest
) -> dict:
    """Shape a full or rubric-only report the same way the JSON endpoint does."""
    from .agents.conversation import MAX_ANALYSIS_TURNS

    total_turns = len(request.turns)
    data = report or {}
    return {
        "ratings": data.get("ratings"),
        "fallacies": data.get("fallacies", []),
        "strengths": data.get("strengths", []),
        "next_steps": data.get("next_steps", []),
        "counterarguments": data.get("counterarguments", []),
        "gaps": gaps[:3],
        "reviewed_turns": min(total_turns, MAX_ANALYSIS_TURNS),
        "total_turns": total_turns,
        "truncated": total_turns > MAX_ANALYSIS_TURNS,
    }


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    # Verdict is signed in only. An API without usable credentials cannot
    # verify a single learner, so it refuses to serve rather than answering
    # every practice request with an error.
    if not auth_configured():
        raise RuntimeError(
            "SUPABASE_URL or explicit JWKS and issuer URLs are required to verify sign-ins."
        )

    async def warm_until_loaded() -> None:
        for _ in range(20):
            if await is_loaded():
                return
            async with warmup_lock:
                if await is_loaded():
                    return
                await warm_model()
            if await is_loaded():
                return
            await asyncio.sleep(5)

    if os.getenv("VERDICT_HOSTED") == "1":
        from .cloud import connections

        async with connections():
            yield
        return
    warmup = asyncio.create_task(warm_until_loaded()) if WARMUP_ENABLED else None
    voice_warmup = asyncio.create_task(warm_local_voice()) if WARMUP_ENABLED else None
    try:
        yield
    finally:
        for task in (warmup, voice_warmup):
            if task is not None:
                task.cancel()


app = FastAPI(title="Debate Coach AI", version="0.1.0", lifespan=lifespan)
origins = [
    origin.strip()
    for origin in os.getenv("WEB_ORIGIN", "http://127.0.0.1:5173").split(",")
    if origin.strip()
]
if not origins or "*" in origins:
    raise ValueError("WEB_ORIGIN must contain explicit frontend origins.")
allowed_hosts = os.getenv(
    "ALLOWED_HOSTS", "localhost,127.0.0.1,0.0.0.0"
).split(",")
allowed_hosts = [host.strip() for host in allowed_hosts if host.strip()]
if not allowed_hosts or "*" in allowed_hosts:
    raise ValueError("ALLOWED_HOSTS must contain explicit host names.")
DEPLOYMENT_ENV = validate_deployment(
    environment=os.getenv("DEPLOYMENT_ENV", "local"),
    origins=origins,
    allowed_hosts=allowed_hosts,
)
app.add_middleware(HealthCheckTrustedHost, allowed_hosts=allowed_hosts)
app.include_router(voice_router)
@app.middleware("http")
async def byok_headers(request: Request, call_next):
    """Parse and scope a learner's own-key headers to this one request."""
    config = None
    if any(name in request.headers for name in _byok.HEADER_NAMES):
        try:
            config = _byok.byok_from_headers(request.headers)
        except _byok.BYOKError as error:
            return JSONResponse(
                status_code=400,
                content={"detail": f"Your API key settings could not be used: {error}"},
            )
    with _byok.byok_request(config):
        return await call_next(request)

app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_methods=["GET", "POST"],
    allow_headers=[
        "Content-Type",
        "Authorization",
        "X-BYOK-Base-URL",
        "X-BYOK-API-Key",
        "X-BYOK-Model",
    ],
)


@app.middleware("http")
async def add_security_headers(request: Request, call_next):
    response = None
    # Health checks are exempt so an operator can always probe a saturated API.
    if request.url.path.startswith("/api/") and request.url.path != "/api/health":
        allowed, retry_after = request_limiter.allow(client_key(request))
        if not allowed:
            response = JSONResponse(
                status_code=429,
                content={"detail": "Too many requests. Wait a moment and try again."},
                headers={"Retry-After": str(retry_after)},
            )
    if response is None:
        response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    # Streaming responses must not weaken this to no-cache: no-store is the privacy promise.
    response.headers["Cache-Control"] = "no-store"
    return response


@app.get("/api/health")
async def health(model: LocalModel | None = None) -> dict[str, str | bool]:
    # The query parameter lets Settings check the model it is about to use,
    # rather than the process default, before a learner starts a turn.
    with use_model(model):
        available = await is_available()
        loaded = await is_loaded() if available else False
        return {
            "status": "ready" if loaded else "warming" if available else "model_unavailable",
            "provider": llm_provider(),
            "model": model_name(),
            "hint": "" if available else unavailable_hint(),
            "model_available": available,
            "model_loaded": loaded,
            "transcription": "ready" if transcription_available() else "unavailable",
            "speech_recognition": os.getenv("STT_PROVIDER", "local"),
            "speech_synthesis": os.getenv("VOICE_TTS", "auto"),
            "laya_available": laya_available(),
        }


def _is_loopback_request(request: Request) -> bool:
    """True when this request reached the API over the learner's own machine."""
    host = request.url.hostname or ""
    if host in ("localhost", "::1", "[::1]"):
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


@app.get("/api/models")
async def local_models(request: Request) -> dict[str, object]:
    """The local Ollama models this browser can run, and whether it can run any.

    This is the single source of truth for Settings: ``local`` is true only when
    the API itself was reached over loopback on a non-public deployment, i.e.
    the learner is running the app on their own machine. A deployed API answers
    ``local: false`` even if its proxy rewrites the Host header, so a deployed
    Settings screen shows the API-key section instead of a model picker it
    cannot honour.
    """
    await ensure_provider()
    provider = llm_provider()
    local = DEPLOYMENT_ENV not in PUBLIC_ENVIRONMENTS and _is_loopback_request(request)
    models: list[dict[str, object]] = []
    hint = ""
    if os.getenv("VERDICT_HOSTED") == "1":
        local = False
    if local and hosted_is_local():
        # A keyless llama.cpp-style server on this machine is the local model:
        # list what it reports instead of nagging about Ollama.
        models = await list_hosted_models()
        if not models:
            hint = (
                "The local model server is not reachable yet. Start it "
                "(`scripts/dev.ps1` on Windows launches llama-server on port 8080)."
            )
    elif local:
        models = await installed_local_models()
        if not models:
            hint = (
                "Ollama is not reachable on this machine yet. Start it "
                "(`ollama serve`) and pull a model "
                f"(`ollama pull {DEFAULT_LOCAL_MODEL}`)."
            )
        elif provider != "ollama":
            hint = (
                "Ollama is running, but LLM_PROVIDER is set to "
                f"{provider}. Remove it (or set LLM_PROVIDER=ollama) to use "
                "these models."
            )
    installed = [str(model.get("id", "")) for model in models if model.get("id")]
    # The browser falls back to `default` when its stored choice is not pulled.
    # Prefer the configured default when it exists, otherwise the first model
    # this daemon actually has, so a fresh machine still gets a working pick.
    configured = local_model()
    default = configured if configured in installed else (installed[0] if installed else configured)
    return {
        "local": local,
        "provider": provider,
        "default": default if local else DEFAULT_LOCAL_MODEL,
        "models": models,
        "hint": hint,
    }


@app.post(
    "/api/model/warm",
    dependencies=[Depends(authenticate_request)],
)
async def model_warm(model: LocalModel | None = None) -> dict[str, str | bool]:
    """Load the selected local model before the first turn or review.

    The browser calls this when the app opens and immediately after a model
    switch. It is deliberately idempotent: an already resident model returns
    without a second generation. A single lock prevents two warm-ups from
    evicting each other on a small GPU.
    """
    with use_model(model):
        available = await is_available()
        if not available:
            return {
                "status": "model_unavailable",
                "provider": llm_provider(),
                "model": model_name(),
                "hint": unavailable_hint(),
                "model_available": False,
                "model_loaded": False,
            }
        loaded = await is_loaded()
        if not loaded and WARMUP_ENABLED:
            async with warmup_lock:
                if await is_loaded():
                    loaded = True
                else:
                    await warm_model()
                    loaded = await is_loaded()
        return {
            "status": "ready" if loaded else "warming",
            "provider": llm_provider(),
            "model": model_name(),
            "hint": "",
            "model_available": True,
            "model_loaded": loaded,
        }


@app.post(
    "/api/debate/stream",
    dependencies=[Depends(authenticate_request), Depends(enforce_model_rate_limit)],
)
async def debate_stream(request: DebateRequest) -> StreamingResponse:
    # A declined turn never needs the model or a stream slot.
    guard_history = [
        {"speaker": turn.speaker, "content": turn.content} for turn in request.history
    ]
    decision = classify_turn(
        request.learner_argument,
        topic=request.topic,
        history=guard_history,
    )
    if decision.route == "redirect":
        reply = redirect_reply(request.topic)
        logger.info(
            "Guard redirected the turn (%s: %s).", decision.kind, decision.pattern
        )

        async def redirected() -> AsyncIterator[str]:
            yield sse_event("final_delta", reply)
            yield sse_event(
                "diagnostics",
                guard_diagnostics(decision, reply, history_turns=len(guard_history)),
            )
            yield STREAM_DONE

        return StreamingResponse(
            redirected(),
            media_type="text/event-stream",
            headers={"X-Accel-Buffering": "no"},
        )
    with use_model(request.model):
        if not await is_available():
            raise HTTPException(status_code=503, detail=unavailable_hint())
    if stream_slots.locked():
        raise HTTPException(
            status_code=429,
            detail="The local opponent is busy. Please retry in a moment.",
            headers={"Retry-After": "5"},
        )

    async def events() -> AsyncIterator[str]:
        # Acquire inside the generator: if the client disconnects before the
        # response body is first pulled, no slot is ever owned to leak.
        await stream_slots.acquire()
        try:
            with use_model(request.model):
                assembled: list[str] = []
                async for kind, text in respond_stream(
                    {
                        "topic": request.topic,
                        "learner_position": request.learner_position,
                        "persona": request.persona,
                        "difficulty": request.difficulty,
                        "history": [
                            {
                                "speaker": t.speaker,
                                "content": t.content,
                                "kind": t.kind,
                            }
                            for t in request.history
                        ],
                        "latest": request.learner_argument,
                        "memory": [digest.model_dump() for digest in request.memory],
                        "preferences": (
                            request.preferences.model_dump()
                            if request.preferences
                            else None
                        ),
                        "adaptive_tactics": request.adaptive_tactics,
                        "reply_length": request.reply_length,
                    }
                ):
                    if kind == "final_delta":
                        assembled.append(text)
                    yield sse_event(kind, text)
                problem = check_reply("".join(assembled), request.topic)
                if problem is not None:
                    logger.info("Streamed reply flagged (%s); see transcript.", problem)
                yield STREAM_DONE
        except (HTTPError, ValueError) as error:
            yield sse_event("error", BUSY_MESSAGE)
            logger.exception("Model streaming failed: %s", error)
        finally:
            stream_slots.release()

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={"X-Accel-Buffering": "no"},
    )


@app.post(
    "/api/debate/analyze",
    dependencies=[Depends(authenticate_request), Depends(enforce_model_rate_limit)],
    response_model=AnalysisEnvelope,
)
async def debate_analysis(request: AnalysisRequest) -> AnalysisEnvelope:
    with use_model(request.model):
        if not await is_available():
            raise HTTPException(
                status_code=503,
                detail=unavailable_hint(),
            )
        if stream_slots.locked():
            raise HTTPException(
                status_code=429,
                detail="The model is busy. Please retry in a moment.",
            )
        await stream_slots.acquire()
        try:
            from .agents.analysis_graph import analyze_with_graph
            from .agents.conversation import MAX_ANALYSIS_TURNS

            report, gaps = await analyze_with_graph(request)
            if report is None:
                detail = "The model returned an incomplete coaching review. Try the review again."
                if gaps:
                    detail = (
                    f"Incomplete coaching review ({'; '.join(gaps[:3])}). Try the review again."
                )
                raise HTTPException(status_code=502, detail=detail)
            total_turns = len(request.turns)
            return AnalysisEnvelope.model_validate(
                {
                    **report,
                    "gaps": gaps,
                    "reviewed_turns": min(total_turns, MAX_ANALYSIS_TURNS),
                    "total_turns": total_turns,
                    "truncated": total_turns > MAX_ANALYSIS_TURNS,
                }
            )
        except HTTPError as error:
            logger.exception("Model transcript analysis failed: %s", error)
            raise HTTPException(
                status_code=503,
                detail="The model could not finish analysis.",
            ) from error
        except HTTPException:
            raise
        except (ValueError, json.JSONDecodeError) as error:
            logger.exception("Model returned an invalid analysis: %s", error)
            raise HTTPException(
                status_code=502,
                detail="The model returned an incomplete coaching review. Try the review again.",
            ) from error
        finally:
            stream_slots.release()


@app.post(
    "/api/debate/analyze/stream",
    dependencies=[Depends(authenticate_request), Depends(enforce_model_rate_limit)],
)
async def debate_analysis_stream(request: AnalysisRequest) -> StreamingResponse:
    """Stream the rubric first, then the merged review, over SSE."""
    with use_model(request.model):
        if not await is_available():
            raise HTTPException(status_code=503, detail=unavailable_hint())
    if stream_slots.locked():
        raise HTTPException(
            status_code=429,
            detail="The model is busy. Please retry in a moment.",
        )
    async def events() -> AsyncIterator[str]:
        # Same ownership rule as the debate stream: a response that is never
        # iterated must not reserve a model slot.
        await stream_slots.acquire()
        try:
            with use_model(request.model):
                from .agents.analysis_graph import stream_analysis_with_graph

                completed = False
                async for item in stream_analysis_with_graph(request):
                    envelope = AnalysisEnvelope.model_validate(
                        _analysis_envelope(item.get("report"), item.get("gaps", []), request)
                    )
                    if item.get("event") == "review" and envelope.ratings is not None:
                        completed = True
                    yield analysis_event(str(item.get("event")), envelope.model_dump())
                if completed:
                    yield ANALYSIS_DONE
                else:
                    yield analysis_event(
                        "error",
                        {"detail": "The review ended before it was complete. Try again."},
                    )
        except HTTPError as error:
            logger.exception("Model transcript analysis stream failed: %s", error)
            yield analysis_event(
                "error", {"detail": "The model could not finish analysis."}
            )
        except ValueError as error:
            logger.exception("Model returned an invalid analysis stream: %s", error)
            yield analysis_event(
                "error",
                {
                    "detail": (
                        str(error)
                        or "The model returned an incomplete coaching review. "
                        "Try the review again."
                    )
                },
            )
        except Exception as error:
            logger.exception("Analysis stream failed unexpectedly: %s", error)
            yield analysis_event(
                "error",
                {
                    "detail": (
                        "The model returned an incomplete coaching review. "
                        "Try the review again."
                    )
                },
            )
        finally:
            stream_slots.release()

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={"X-Accel-Buffering": "no"},
    )


@app.post(
    "/api/debate/challenge",
    dependencies=[Depends(enforce_model_rate_limit)],
    response_model=ChallengeResponse,
)
async def debate_challenge(
    request: ChallengeRequest,
    subject: str = Depends(authenticate_request),
) -> ChallengeResponse:
    if request.depth >= 2:
        return ChallengeResponse(done=True, depth=request.depth)
    with use_model(request.model):
        if not await is_available():
            raise HTTPException(
                status_code=503,
                detail=unavailable_hint(),
            )
    if stream_slots.locked():
        raise HTTPException(
            status_code=429,
            detail="The model is busy. Please retry in a moment.",
        )
    # The client's depth is a display hint; the follow-up cap is enforced here.
    allowed, depth = follow_up_limiter.claim(subject, request.latest)
    if not allowed:
        raise HTTPException(
            status_code=429,
            detail="This turn already has two follow-ups. Make your next case.",
            headers={"Retry-After": "60"},
        )
    await stream_slots.acquire()
    try:
        from .agents.challenger import challenge_turn

        with use_model(request.model):
            result = await challenge_turn(
                [{"speaker": t.speaker, "content": t.content} for t in request.history],
                request.latest,
                request.topic,
                depth - 1,
                request.preferences.model_dump() if request.preferences else None,
            )
        if result is None:
            follow_up_limiter.release(subject, request.latest)
            return ChallengeResponse(done=True, depth=request.depth)
        return ChallengeResponse(
            done=False,
            target_sentence=result["target_sentence"],
            follow_up=result["follow_up"],
            depth=depth,
        )
    except HTTPError as error:
        follow_up_limiter.release(subject, request.latest)
        logger.exception("Model challenger failed: %s", error)
        raise HTTPException(
            status_code=503,
            detail="The model could not ask a follow-up.",
        ) from error
    finally:
        stream_slots.release()


@app.post("/api/coach/skills", dependencies=[Depends(authenticate_request)])
async def skill_history(request: SkillHistory) -> dict:
    return get_skill_history(request.evidence)


@app.post(
    "/api/coach/assess",
    dependencies=[Depends(authenticate_request), Depends(enforce_model_rate_limit)],
)
async def skill_check(request: SkillCheck) -> Findings:
    if stream_slots.locked():
        raise HTTPException(status_code=429, detail="The coach is busy. Try again shortly.")
    async with stream_slots:
        try:
            with use_model(request.model):
                async with asyncio.timeout(75):
                    return await assess_skills(request)
        except (HTTPError, TimeoutError, ValueError, RuntimeError) as error:
            raise HTTPException(status_code=503, detail="Skill check unavailable.") from error


@app.post(
    "/api/coach/plan",
    dependencies=[Depends(authenticate_request), Depends(enforce_model_rate_limit)],
    response_model=PlanResponse,
)
async def coach_plan_endpoint(request: PlanRequest) -> PlanResponse:
    """The coaching agent: archive in, a grounded practice plan out."""
    from .agents.plan_graph import coach_plan

    # A plan for a learner with nothing saved is deterministic, so it works with the model off.
    with use_model(request.model):
        use_model_for_plan = bool(request.digests) and await is_available()
    if use_model_for_plan and stream_slots.locked():
        raise HTTPException(
            status_code=429,
            detail="The model is busy. Please retry in a moment.",
        )
    if use_model_for_plan:
        await stream_slots.acquire()
    try:
        with use_model(request.model):
            plan, gaps = await coach_plan(request, use_model=use_model_for_plan)
        if plan is None:
            raise HTTPException(
                status_code=502,
                detail=("; ".join(gaps[:3]) if gaps else "The coach could not build a plan.")
                + " Try again.",
            )
        return PlanResponse(plan=plan, gaps=gaps)
    except HTTPError as error:
        logger.exception("Model plan drafting failed: %s", error)
        raise HTTPException(
            status_code=503, detail="The model could not finish your plan."
        ) from error
    except HTTPException:
        raise
    finally:
        if use_model_for_plan:
            stream_slots.release()


@app.post(
    "/api/debate/judge",
    dependencies=[Depends(authenticate_request)],
    response_model=JudgeVerdict,
)
async def debate_judge(request: JudgeRequest) -> JudgeVerdict:
    from .agents.judge import judge_with_graph
    from .agents.scrub import scrub_report

    report_dict = request.report.model_dump()
    delivery_dict = request.delivery.model_dump() if request.delivery else {}
    with use_model(request.model):
        verdict_dict, gaps = await judge_with_graph(
            report_dict,
            delivery_dict,
            [turn.model_dump() for turn in request.turns],
            topic=request.topic,
            learner_position=request.learner_position,
        )
    if verdict_dict is None:
        detail = "; ".join(gaps[:3]) if gaps else "Scoring failed."
        raise HTTPException(status_code=502, detail=f"{detail} Try again.")
    cleaned, _ = scrub_report(verdict_dict)
    return JudgeVerdict.model_validate(cleaned)


async def _validated_presentation_audio(
    audio: UploadFile,
) -> tuple[bytes, str, str]:
    """Read and reject bad uploads before a heavy review or a model slot is used."""
    data = await audio.read(MAX_AUDIO_MB * 1024 * 1024 + 1)
    filename = audio.filename or "talk.webm"
    content_type = audio.content_type or "audio/webm"
    try:
        validate_audio(filename, content_type, data)
        duration = await asyncio.to_thread(probe_duration, data)
        if duration is not None:
            check_duration(duration)
    except AudioValidationError as error:
        too_large = len(data) > MAX_AUDIO_MB * 1024 * 1024
        raise HTTPException(
            status_code=413 if too_large else 400,
            detail=str(error),
        ) from error
    return data, filename, content_type


def _delivery_error(gaps: list[str], kind: str) -> HTTPException:
    detail = "; ".join(gaps[:3]) if gaps else "Delivery review failed."
    status = {"audio": 413, "unavailable": 503, "no_speech": 400}.get(kind, 502)
    if status == 502:
        detail = f"{detail} Try again."
    return HTTPException(status_code=status, detail=detail)


@app.post(
    "/api/presentation/transcribe",
    dependencies=[Depends(authenticate_request), Depends(enforce_model_rate_limit)],
    response_model=PresentationTranscriptResponse,
)
async def presentation_transcribe(
    audio: UploadFile = File(...),  # noqa: B008 - FastAPI reads the upload from this default.
) -> PresentationTranscriptResponse:
    """Return the transcript and signals as soon as speech recognition finishes.

    The verdict flow can then include the closing words in its single argument
    review while delivery coaching runs separately.
    """
    data, filename, content_type = await _validated_presentation_audio(audio)
    if stream_slots.locked():
        raise HTTPException(
            status_code=429,
            detail="The model is busy. Please retry in a moment.",
        )
    await stream_slots.acquire()
    try:
        from .agents.delivery_graph import transcribe_delivery

        result, gaps, kind = await transcribe_delivery(data, filename, content_type)
        if result is None:
            raise _delivery_error(gaps, kind)
        return PresentationTranscriptResponse.model_validate(result)
    except HTTPException:
        raise
    except Exception as error:
        logger.exception("Transcription failed unexpectedly: %s", error)
        raise HTTPException(
            status_code=503,
            detail="Transcription failed. Check the backend logs and try again.",
        ) from error
    finally:
        stream_slots.release()


@app.post(
    "/api/presentation/coach",
    dependencies=[Depends(authenticate_request), Depends(enforce_model_rate_limit)],
    response_model=PresentationReport,
)
async def presentation_coach(request: PresentationRequest) -> PresentationReport:
    """Coach an already-transcribed take without uploading or transcribing it again."""
    if stream_slots.locked():
        raise HTTPException(
            status_code=429,
            detail="The model is busy. Please retry in a moment.",
        )
    await stream_slots.acquire()
    try:
        from .agents.delivery_graph import coach_transcript

        with use_model(request.model):
            report, gaps, kind = await coach_transcript(
                request.topic,
                [segment.model_dump() for segment in request.segments],
                request.signals.model_dump(),
                request.context,
            )
        if report is None:
            raise _delivery_error(gaps, kind)
        return PresentationReport.model_validate(report)
    except HTTPError as error:
        logger.exception("Model delivery coaching failed: %s", error)
        raise HTTPException(
            status_code=503, detail="The model could not finish delivery review."
        ) from error
    except HTTPException:
        raise
    except Exception as error:
        logger.exception("Delivery coaching failed unexpectedly: %s", error)
        raise HTTPException(
            status_code=503,
            detail="Delivery review failed. Check the backend logs and try again.",
        ) from error
    finally:
        stream_slots.release()


def _short(text: str, limit: int = 300) -> str:
    clean = " ".join(str(text).split())
    return clean if len(clean) <= limit else clean[: limit - 1].rstrip() + "…"


@app.post(
    "/api/byok/test",
    dependencies=[Depends(authenticate_request)],
)
async def byok_test(request: BYOKTestRequest) -> dict[str, object]:
    """Check one learner's own key end to end: reach the provider, read a reply.

    The key is used for this request only; nothing about it is stored or logged.
    The reply is a single token, so the call costs the learner's cheapest tier.
    """
    try:
        config = _byok.validate(request.base_url, request.api_key, request.model)
    except _byok.BYOKError as error:
        return {"ok": False, "error": str(error)}
    started = asyncio.get_running_loop().time()
    try:
        with _byok.byok_scope(config):
            await asyncio.wait_for(
                chat(
                    [{"role": "user", "content": "Reply with the single word ready."}],
                    temperature=0,
                    num_predict=64,
                ),
                timeout=30,
            )
    except HTTPError as error:
        status = getattr(error.response, "status_code", None)
        detail = ""
        response = getattr(error, "response", None)
        try:
            detail = response.text if response is not None else str(error)
        except Exception:  # noqa: BLE001 - the provider's body is unreadable
            detail = str(error)
        suffix = f": {_short(detail)}" if detail else ""
        return {"ok": False, "error": f"the provider answered {status or 'an error'}{suffix}"}
    except TimeoutError:
        return {"ok": False, "error": "the provider did not answer within 30 seconds"}
    except Exception as error:  # noqa: BLE001 - the transport can fail in any number of ways
        return {"ok": False, "error": f"{type(error).__name__}: {_short(str(error))}"}
    return {
        "ok": True,
        "model": config.model,
        "host": urlparse(config.base_url).hostname or "",
        "ms": int((asyncio.get_running_loop().time() - started) * 1000),
    }
