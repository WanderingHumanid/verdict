# Security and data handling

## Accounts and storage

Supabase Auth issues the session token. FastAPI checks its signature against the project's public keys before accepting practice requests. The voice socket checks the page origin and authenticates the first message. Health and model discovery are public.

The browser reads and writes saved work through Supabase. Row-level security restricts access by learner. The inference service needs the project URL and public verification keys, without a database password. See the [migrations](supabase/migrations) and [policy tests](supabase/tests/rls_test.sql).

The app saves debate transcripts and feedback. Voice turns are transcribed for the conversation. Learners can opt in to keeping closing recordings in private storage. The optional [account deletion function](supabase/functions/delete-account) must be deployed separately.

## External services and keys

- Local Ollama, Parakeet and Kokoro can process text and speech on the API host. Supabase still handles accounts and saved work.
- The hosted profile sends text to DeepRelay and audio and synthesis text to Deepgram. Provider processing and retention depend on the services used. Browser speech features can also use a browser vendor's service.
- Only public configuration belongs in `VITE_` variables. Keep deployment credentials in server environment variables. Never commit private keys, request bodies or session tokens.
- Personal provider settings can store a key in browser storage and send it to the API with a request. Clear saved keys on shared devices. The API restricts provider destinations in [byok.py](ai-backend/app/byok.py).

## Deployment checks

Use `DEPLOYMENT_ENV=production` or `public`, exact HTTPS origins in `WEB_ORIGIN` and the API hostname in `ALLOWED_HOSTS`. Verify the Supabase issuer, redirect URLs and signing keys. Check the [release instructions](docs/DEPLOYMENT.md) before publishing.

The API bounds request sizes and concurrent streams. Request limits apply per process. Multiple workers or replicas need a shared limiter to enforce a single budget. Monitor provider usage and test sign-in, storage isolation and deletion with test accounts.

## Limits of the verdict

The guard can redirect some off-topic requests. It cannot prevent every prompt injection or verify evidence. The judge validates the shape and range of a report supplied by the browser. A modified client could submit a different report. Treat scores as practice feedback and avoid using them as authenticated assessment records.
