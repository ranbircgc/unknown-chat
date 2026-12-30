# UNKNOWN

**Talk freely. Stay unknown.**

An 18+ text-first anonymous guest-chat prototype for browsers. It uses a Cloudflare Worker, hibernating Durable Objects for matching and messaging, local D1 records for temporary sessions and safety metadata, and React on Cloudflare Pages. This is not a production safety certification, identity verification, or a staffed emergency service.

## What works in the codebase

- Random or shared-interest matching with language compatibility and one live socket per guest session.
- Room-specific messages, delivery acknowledgement from the relay (not a read receipt), bounded event rates, next/leave/block/report controls and safe rematching.
- Temporary voice notes (HTTPS, explicit microphone permission, 0.5-30 seconds, 1.5 MB maximum) without audio storage by the application.
- Optional GIPHY search through the Worker, without a key in browser JavaScript. Received media loads only when the recipient chooses. GIPHY has its own privacy terms.
- Privacy-first, responsive light/dark interface, visible keyboard focus, native modal safety dialogs, reduced-motion support, and no third-party fonts.
- Reports store a reason and temporary session references (no transcript). The moderator API requires Cloudflare Access JWT verification. Reviewer operations require a trained authorized human.

Age confirmation is self-attestation only. Blocks are session-level. Legal operator contact, age assurance, bot mitigation, staffed moderation and operational review remain launch blockers. Do not treat this public prototype as a production-ready anonymous service.

## Local setup and testing

Requires Node.js 22.19+ or newer LTS. No paid account or real API key is required for local tests.

```sh
npm ci
npm run build
npm run typecheck:worker
npx playwright install chromium
npm run test:local
```

The tests run a fresh in-memory Miniflare D1/Durable Object runtime, all local synthetic WebSockets and an isolated local browser through a same-origin proxy. They deliberately do not create guest sessions, reports, blocks or messages against production. Optional real GIPHY search is not called by tests.

For interactive local development:

```sh
npx wrangler d1 migrations apply unknown-chat-db --local
npm run dev:worker
# separate terminal:
npm run dev
```

Open http://localhost:5173. The Vite dev proxy forwards /api and WebSockets to the local Worker. See [local development](docs/local-development.md) and [moderation setup](docs/MODERATION_CONSOLE_SETUP.md).

Production deployment remains an explicit operator action. Deploy matching Worker and Pages versions together, configure Cloudflare Access and optional Worker secrets, validate real health and operations without connecting to unsuspecting guests, and do not use the prototype as a live service until launch blockers are resolved. No deployment occurs from the build workflow or local tests.

## Engineering notes

- Durable Object WebSocket attachments are preserved across hibernation; room state changes are serialized around awaited D1 requests.
- The temporary session cookie is HttpOnly, SameSite=Strict, Secure outside loopback. The Worker requires the exact configured origin for socket upgrades.
- The Pages policy limits network and media origins, grants microphone only to its own origin, and denies frames/camera/location. Worker responses carry their own restrictive API headers.
- The software does not promise cryptographic anonymity or end-to-end encryption; use only HTTPS and do not share identifying information.
- Theme is stored locally; chats are not persisted by the frontend.
- The legal pages are explicitly incomplete drafts and require qualified review.

See [Cloudflare Durable Object WebSockets](https://developers.cloudflare.com/durable-objects/best-practices/websockets/), [Pages headers](https://developers.cloudflare.com/pages/configuration/headers/), [Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/) and [WAI modal dialogue guidance](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/).

### Deployment compatibility

The Pages frontend accepts the legacy Worker protocol for text and voice. Legacy text is explicitly unconfirmed, GIF search is unavailable, and the frontend preserves a new room when a legacy block acknowledgement arrives after a rematch. The updated Worker is required for the protocol 2 acknowledgements, stronger room isolation, expiration, and server-side security fixes. Deploy the updated Worker through the authorized Cloudflare workflow before treating these guarantees as active in production.
