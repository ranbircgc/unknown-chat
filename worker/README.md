# UNKNOWN Worker API

Cloudflare Worker with D1 and a hibernating WebSocket Durable Object coordinating temporary guest sessions.

## Endpoints

- `GET /api/health`: read-only service check.
- `POST /api/sessions`: create a temporary guest session; JSON `{"ageAttested":true}`.
- `GET /api/sessions/me`: inspect the current guest session.
- `DELETE /api/sessions/me`: revoke the current guest and close its socket.
- `GET /api/chat?mode=random|interests&language=...&interests=AI,Music`: authenticated WebSocket upgrade from the configured origin.
- `POST /api/gifs/search`: optional authenticated, rate-limited GIPHY search; requires a private Worker secret, not a Vite key.
- `/api/admin/*`: Cloudflare Access authenticated report review; fails closed without configured credentials.

Protocol 2 supplies opaque room identifiers and acknowledgements, serializes room-changing events across D1 awaits, expires sockets with guest sessions, prevents rematching the immediate prior peer, and validates media URLs and rate limits. Acknowledgements indicate relay acceptance, not a read receipt or guaranteed delivery. Old browser versions remain compatible with the legacy room.end and event names.

Use the root README for isolated testing and local development. Remote migrations/deployment require separate operator care. There is no production-test traffic in CI. Reports store reason and temporary session references, not transcripts. Reports and moderation audit metadata expire after 90 days; blocks expire after 180 days and are temporary session-level restrictions. See the launch blockers in the root README.
