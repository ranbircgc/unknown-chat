# Local development and operator configuration

## Prerequisites

Use Node.js 22.19+ or newer LTS. Install exact locked dependencies with `npm ci`. No remote services or credentials are used by the isolated test runner.

```sh
npm ci
npm run build
npm run typecheck:worker
npx playwright install chromium
npm run test:local
```

The runner creates a fresh in-memory local Miniflare runtime, applies the three D1 migrations, verifies synthetic guests and browser workflows, then disposes the runtime. It never joins a public chat, reads existing conversations, or records real reports. The fixed loopback address is http://127.0.0.1:15173; if occupied, the runner fails rather than testing a different service. The testing CSP substitutes the loopback WebSocket address and omits HTTPS upgrades; actual Pages uses the strict production headers.

## Interactive local development

```sh
npx wrangler d1 migrations apply unknown-chat-db --local
npm run dev:worker
npm run dev
```

Vite serves http://localhost:5173 and proxies /api and WebSocket upgrades to the local Worker. Use that exact origin. Do not include `--remote` or production credentials during development.

## Optional GIFs and rate-limit key

- Set `GIPHY_API_KEY` as a Worker secret only when usage and provider terms are verified. Do not add it as a Vite variable or bundle it in the browser. Without the secret, search shows a clear unavailable message; text and voice remain usable. Query requests go through the Worker, GIPHY CDN requests occur only on explicit interactions.
- An optional `RATE_LIMIT_SALT` Worker secret makes the app's rate-limit IP hashes harder to precompute. Treat hashes as pseudonymous. Changing this value resets rate-limit key continuity; plan rotation.
- For local secrets use a private ignored `.dev.vars` file, never commit it. Sample values are placeholders only.

## Production same-origin API proxy

Only the operator should deploy to an authorized Cloudflare account. Keep Pages and Worker protocol versions matched. In Pages Functions configure service binding name `UNKNOWN_API` to the Worker. Keep `APP_ORIGIN` equal to the exact HTTPS Pages origin and retain the same-origin proxy. If using another host, also review the Pages CSP WebSocket origin. Set Cloudflare Access correctly before enabling the moderation console. The public UI always uses same-origin API and guest cookies; do not expose authenticated cross-origin access.

Apply D1 migrations and deploy explicitly only after confirming operational safeguards, legal review and operator approval. The normal GitHub workflow uses a dry-run Worker bundle and independent local tests; no live chat messages, reports, blocks, or cloud deployments.

The real deployment health route GET /api/health is suitable for a read-only availability check. Avoid smoke tests opening public matching sockets because those can interact with real people.
