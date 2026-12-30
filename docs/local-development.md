# Local development and operator configuration

## Prerequisites

Use Node.js 22.19+ or newer LTS. Install exact locked dependencies with `npm ci`. No remote services or credentials are used by the isolated test runner. If the standard Playwright Chromium download is blocked and a compatible Chromium binary is already installed, the test runner also accepts an absolute executable path through the `E2E_CHROMIUM_PATH` environment variable. (The normal Playwright browser install is recommended.)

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

Run the Worker and Vite in separate terminals, from the same project root. Vite serves http://localhost:5173 and proxies /api and WebSocket upgrades to the local Worker at 127.0.0.1:8787. Use that exact frontend origin. The ports must be free; if there is an address-in-use error, stop the conflicting local service before retrying. Open http://localhost:5173/api/health to check that the proxy reaches the local Worker. Two independent browser profiles (or one regular and one private window) are required to test matching.

The `--local` migration command initializes the ignored local SQLite storage under `.wrangler/`; it does not apply anything to the remote D1 database. The Worker creates its local Durable Objects on demand. No Cloudflare account or login is required. Do not include `--remote` or production credentials during development. If you are troubleshooting local storage, use another fresh extracted checkout; do not delete data that you want to preserve.

### Ephemeral alternative

If Wrangler's dev proxy is blocked by your OS or sandbox (for example, a `uv_interface_addresses` error), run `npm run dev:worker:ephemeral` instead of `npm run dev:worker`. This directly starts the official Miniflare runtime on loopback port 8787, bundles the same Worker, applies all migrations to a fresh in-memory database and creates local Durable Objects. No cloud login, local migration command, or secrets are needed. It intentionally discards all records when stopped and does not load optional GIF or moderation secrets. Start Vite in another terminal as above. Do not use this ephemeral runner for production.

## Optional GIFs and rate-limit key

- Set `GIPHY_API_KEY` as a Worker secret only when usage and provider terms are verified. Do not add it as a Vite variable or bundle it in the browser. Without the secret, search shows a clear unavailable message; text and voice remain usable. Query requests go through the Worker, GIPHY CDN requests occur only on explicit interactions.
- An optional `RATE_LIMIT_SALT` Worker secret makes the app's rate-limit IP hashes harder to precompute. Treat hashes as pseudonymous. Changing this value resets rate-limit key continuity; plan rotation.
- For local secrets, copy `.dev.vars.example` to a private `.dev.vars` file in the project root, then supply only optional values you control. Do not copy the placeholders as real secrets or commit the file. No keys are required to use text and voice.

## Production same-origin API proxy

Only the operator should deploy to an authorized Cloudflare account. Keep Pages and Worker protocol versions matched. In Pages Functions configure service binding name `UNKNOWN_API` to the Worker. Keep `APP_ORIGIN` equal to the exact HTTPS Pages origin and retain the same-origin proxy. If using another host, also review the Pages CSP WebSocket origin. Set Cloudflare Access correctly before enabling the moderation console. The public UI always uses same-origin API and guest cookies; do not expose authenticated cross-origin access.

For a new deployment in a different account, create your own D1 database and Worker/Pages projects. **Do not deploy this checkout as-is:** replace the owner-specific Worker name, D1 database name/ID and `APP_ORIGIN` in `wrangler.toml`. Keep the bindings `DB`, `MATCHMAKER`, and `SESSION_LIMITER` and their migration declarations. The owner-specific `npm run deploy:worker` script includes a remote migration and deployment; do not use it for local development. Update the database name in that script for your own resources before using it. Set the Pages project build command to `npm run build` and output directory to `dist`; include the root `functions/` folder and service binding `UNKNOWN_API`. Review `public/_headers`, `public/robots.txt`, `public/sitemap.xml` and legal/operator contact details before publishing a different hostname. Consult the official [D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/) and [Pages service binding](https://developers.cloudflare.com/pages/functions/bindings/) documentation for your configuration.

Apply D1 migrations and deploy explicitly only after confirming operational safeguards, legal review and operator approval. The normal GitHub workflow uses a dry-run Worker bundle and independent local tests; no live chat messages, reports, blocks, or cloud deployments.

A successful health check does not establish the deployed Worker protocol or release. Protocol 1 can support text and voice, but delivery is unconfirmed and GIF search is disabled. The protocol 2 security guarantees require the upgraded Worker to be independently verified.

The real deployment health route GET /api/health is suitable for a read-only availability check. Avoid smoke tests opening public matching sockets because those can interact with real people.
