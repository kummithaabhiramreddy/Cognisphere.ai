# CogniSphere AI Platform (Standalone)

Standalone deployment of the **CogniSphere AI Platform** from `Ramportfolio`, including the full interactive frontend (`ai/cognisphere-pill.js`, `ai/cognisphere-pill.css`, `ai/cogni-core.js`, `ai/cognisphere-icon.svg`) and all seven backend API handlers behind a zero-dependency Node.js server (`server.js`) and Vercel-ready `api/` proxies.

## Quick Start

```powershell
npm start
```

Then open `http://127.0.0.1:3000`.

No `npm install` is required — the platform uses only built-in Node.js modules (`http`, `fs`, `path`, `crypto`, `zlib`, `child_process`, and `node:sqlite`).

## Scripts

- `npm start` — start the standalone server (`http://127.0.0.1:3000`)
- `npm run dev` — start with auto-restart (`node --watch server.js`)
- `npm test` — run the offline suites (`ai/gemini-integration.test.js`, `ai/provider-router.test.js`, `ai/test-suite.js`)
- `npm run test:gemini` — run the Gemini API integration mock tests (`ai/gemini-integration.test.js`)
- `npm run test:live` — run the full evaluation suite including live tests

## Included API Endpoints

| Route | Handler | Description |
| :--- | :--- | :--- |
| `GET /api/health` | `server.js` / `api/health.js` | Live server status & boolean provider readiness |
| `GET/POST /api/providers` | `ai/providers.js` | Provider router health, quota/recovery policy & live `verify` probe |
| `POST /api/chat` | `ai/chat.js` | Multi-provider chat & SSE streaming router |
| `POST /api/search` | `ai/search.js` | Web & official-site search with circuit breakers |
| `POST /api/research` | `ai/research.js` | Autonomous deep research with SSRF guards |
| `POST /api/media` | `ai/media.js` | Media thumbnails, geocoding, routing & video analysis |
| `GET/POST /api/memory` | `ai/memory.js` | Multi-layer SQLite memory with user isolation |
| `GET/POST /api/multimodal` | `ai/multimodal.js` | Image, PDF, DOCX, PPTX, XLSX, audio & video parser |
| `GET/POST /api/agent` | `ai/agent.js` | Sandboxed autonomous agent & checkpoint manager |

## Optional Cloud Providers

Copy `.env.example` to `.env` to add keys for Gemini, OpenAI, Anthropic, Ollama, Brave Search, Serper, Bing, SearXNG, Unsplash, or Pexels. API keys are only read on the server and never exposed to the browser.

### Configuring Gemini on Vercel

1. Open your project in the **Vercel Dashboard**.
2. Go to **Settings → Environment Variables**.
3. Add these variables (for Production, Preview, and/or Development as needed):
   - `GEMINI_API_KEY` — your Google AI Studio API key (server-side only; never prefix with `NEXT_PUBLIC_` or `VITE_`).
   - `GEMINI_MODEL` — e.g. `gemini-2.5-flash` (note: Google deprecated `gemini-2.5-flash` effective Dec 1, 2026 and routes it to `gemini-3.5-flash-lite`; verify active availability with `POST /api/providers` `{ "action": "verify", "provider": "gemini" }`).
4. Redeploy so the updated environment variables take effect.
5. Verify Gemini in the AI Provider Router Dashboard using the **Verify** button — status stays `Configured (Unverified)` until an authenticated probe succeeds.

## Query Parameters

- `http://127.0.0.1:3000/?open=1` — always auto-open the CogniSphere AI drawer on load
- `http://127.0.0.1:3000/?open=0` — keep the drawer collapsed to the floating **Ask Cos AI** pill on load
