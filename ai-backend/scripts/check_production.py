"""Exercise production routing on loopback using temporary test-only keys."""

import json
import os
import socket
import threading
import time

import httpx
import jwt
import uvicorn
from cryptography.hazmat.primitives.asymmetric import ec
from websockets.exceptions import ConnectionClosed
from websockets.sync.client import connect

SITE = "https://verdict-teams.pages.dev"
HOST = "verdict-api-m3yf.onrender.com"


def main():
    os.environ.update(
        DEPLOYMENT_ENV="production",
        WEB_ORIGIN=SITE,
        ALLOWED_HOSTS=HOST,
        DEEPRELAY_API_KEY="fixture",
        DEEPGRAM_API_KEY="fixture",
        SUPABASE_URL="https://fixture.invalid",
        SUPABASE_JWKS_URL="https://fixture.invalid/keys",
        SUPABASE_JWT_ISSUER="https://fixture.invalid/auth/v1",
    )
    import scripts.hosted  # noqa: F401
    from app import auth
    from app.main import app

    private = ec.generate_private_key(ec.SECP256R1())
    public = jwt.algorithms.ECAlgorithm.to_jwk(private.public_key(), as_dict=True)
    public.update(kid="fixture", alg="ES256", use="sig")
    auth.jwks_client.fetch_data = lambda: {"keys": [public]}
    token = jwt.encode(
        dict(sub="demo", aud="authenticated", iss=auth.JWT_ISSUER, exp=int(time.time()) + 60),
        private,
        algorithm="ES256",
        headers={"kid": "fixture"},
    )
    server = uvicorn.Server(uvicorn.Config(app, log_level="warning"))
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
        thread = threading.Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
        thread.start()
        try:
            for _ in range(200):
                if server.started:
                    break
                time.sleep(0.05)
            assert server.started
            base = f"http://127.0.0.1:{port}"
            with httpx.Client(base_url=base, headers={"Origin": SITE, "Host": HOST}) as client:
                health = client.get("/api/health").json()
                assert health["model"] == "deeprelay/deepseek-v4.1-flash-1214"
                assert health["transcription"] == "ready"
                assert client.get("/api/models").json()["local"] is False
                preflight = client.options(
                    "/api/debate/stream",
                    headers={
                        "Access-Control-Request-Method": "POST",
                        "Access-Control-Request-Headers": "authorization,content-type",
                    },
                )
                assert preflight.headers["access-control-allow-origin"] == SITE
                assert client.post("/api/model/warm").status_code == 401
                client.headers["Authorization"] = f"Bearer {token}"
                assert client.post("/api/model/warm").json()["status"] == "ready"

            def room(origin):
                # Route the production hostname to the isolated loopback listener.
                return connect(
                    f"ws://{HOST}/ws/voice",
                    origin=origin,
                    proxy=None,
                    sock=socket.create_connection(("127.0.0.1", port), timeout=5),
                )

            for origin, expected in [(SITE, 4401), ("https://other.invalid", 4403)]:
                with room(origin) as ws:
                    try:
                        if origin == SITE:
                            ws.send('{"type":"auth"}')
                        ws.recv(timeout=5)
                    except ConnectionClosed:
                        assert ws.close_code == expected
                    else:
                        raise AssertionError("Unexpected voice access")
            with room(SITE) as ws:
                ws.send(json.dumps(dict(type="auth", token=token)))
                assert json.loads(ws.recv(timeout=5))["type"] == "authenticated"
                ready = json.loads(ws.recv(timeout=5))
                assert ready["recognition"] == "nova-3" and ready["tts"] == "deepgram-aura-2"
                ws.send(
                    '{"type":"start","topic":"Should public transit be free?",'
                    '"learner_position":"for","persona":"skeptic"}'
                )
                assert json.loads(ws.recv(timeout=5))["type"] == "started"
                ws.send('{"type":"ping"}')
                assert json.loads(ws.recv(timeout=5))["type"] == "pong"
                ws.send('{"type":"stop"}')
            print("Passed production HTTP, signed JWT, CORS and voice socket checks.")
        finally:
            server.should_exit = True
            thread.join(timeout=5)


if __name__ == "__main__":
    main()
