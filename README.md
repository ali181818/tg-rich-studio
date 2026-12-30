# Telegram RichMessage Studio (Cloudflare Workers + Mini App)

A complete, production-ready **Telegram Bot** and **Telegram Mini App (WebApp)** hosted entirely on a single **Cloudflare Worker** using strict **TypeScript**, **Hono**, **Cloudflare Static Assets**, **Cloudflare KV**, and **Cloudflare Workers AI** (`@cf/google/gemma-4-26b-a4b-it`).

Designed for **zero-touch Cloudflare Dashboard + GitHub deployment**: you never need to edit `wrangler.toml`, manually create KV namespaces, or run `curl` commands. Just connect this repository to a Cloudflare Worker, set your variables in the Cloudflare Dashboard, and open the Worker URL once to activate.

---

## Features

- **Zero-Touch Cloudflare Resource Provisioning:**
  - `wrangler.toml` uses Wrangler automatic resource provisioning (`[[kv_namespaces]]` without a hardcoded `id`), `[build]` auto-compilation for the Mini App, and `keep_vars = true` so Cloudflare Dashboard variables are never overwritten on GitHub pushes.
  - Built-in idempotent Telegram auto-bootstrap (`/setup`, `/health`, and first visit to `/`) automatically discovers your bot's `@username`, registers the Telegram Webhook, installs all slash commands, and configures the persistent **"Rich Studio"** Mini App menu button.
- **Dual Processing Paths:**
  - **⚡ Fast Path (0 Neurons, Zero AI Latency):** Deterministic Markdown-to-RichMessage HTML parser supporting headings (`<h1>`–`<h6>`), GFM tables (`<table bordered striped>`), collapsible sections (`<details>`/`<summary>` & `:::details`), GitHub callouts (`> [!TIP]` → `<aside>`), fenced code blocks, nested lists, spoilers (`||hidden||`), `.md` document uploads, **Hybrid Inline Mode + Mini App** (instant ≤256-char presets + seamless handoff to Rich Studio for up to **32,768 chars** via `InlineQueryResultsButton`, `savePreparedInlineMessage`, and `draft:<id>` tokens), and automatic **RTL/LTR** detection (Persian, Arabic, Hebrew, English).
  - **🤖 Slow Path (Dynamic Cloudflare Workers AI Catalog):** Dynamically fetches all active Text Generation models, live pricing/Neuron rates, and context limits directly from Cloudflare (`env.AI.models()` + REST API fallback, automatically filtering out deprecated models), streams `sendRichMessageDraft` (`thinking` + progressive preview), dynamically fails over across active models, and falls back to sanitized `sendMessage`.
- **Dashboard-Controlled Access Control (`ALLOWED_CHAT_IDS`):**
  - **Public Mode (Default):** Omit `ALLOWED_CHAT_IDS` (or leave empty) to allow everyone.
  - **Private / Restricted Mode:** Set comma-separated Telegram user/chat IDs (`123456789,-100987654321`) in the Cloudflare Dashboard. Enforced across webhooks, callbacks, inline queries (0 Neurons consumed), and every `/api/*` Mini App endpoint (after HMAC-SHA256 `initData` verification, returning HTTP `403 Forbidden`).
- **Daily Neuron Quota Tracker:** Tracks Cloudflare's 10,000 free daily Neurons (resetting at `00:00 UTC`) in KV, with optional live account sync via Cloudflare GraphQL Analytics API (`aiInferenceAdaptiveGroups`).
- **RichMessage Studio Mini App:** Responsive mobile-first Preact + Tailwind editor with quick-insert toolbar, live Light/Dark Telegram theme preview (`themeParams`), RTL/LTR auto-direction, Slow Path AI Assistant actions, live API limit telemetry (32,768 chars / 500 blocks / 20 table cols), model switcher, and native Telegram `MainButton` publishing.

---

## Project Structure

```text
tg-rich-studio/
├── wrangler.toml                 # Zero-touch Cloudflare config (auto-KV, auto-build, keep_vars)
├── package.json                  # Scripts: build, build:webapp, deploy, typecheck, test
├── tsconfig.json                 # Strict TypeScript config for Worker & Worker tests
├── src/
│   ├── index.ts                  # Hono entry point (/webhook, /api/*, /health, /setup, Assets)
│   ├── types.ts                  # Cloudflare Worker Env & AppVariables types
│   ├── shared/types.ts           # Shared domain types used by Worker & Mini App
│   ├── middleware/auth.ts        # ALLOWED_CHAT_IDS checker + HMAC-SHA256 initData validator
│   ├── telegram/
│   │   ├── types.ts              # Telegram Bot API 10.1+ RichMessage, Draft & setup types
│   │   ├── client.ts             # Edge fetch wrapper + strict fallback sendRichMessageWithFallback
│   │   └── bootstrap.ts          # Automatic Telegram Webhook, Commands & Menu Button setup
│   ├── parsers/fastPath.ts       # Deterministic Markdown → RichMessage HTML + RTL + validator
│   ├── ai/
│   │   ├── models.ts             # Workers AI model catalog & Neuron rate table
│   │   └── slowPath.ts           # Workers AI integration, prompts, SSE streaming & cleanup
│   ├── quota/neuronTracker.ts    # Daily UTC KV tracker + optional Cloudflare GraphQL Analytics sync
│   ├── storage/kv.ts             # KV user preferences & 24h Studio drafts
│   ├── api/routes.ts             # Authenticated Mini App /api/* Hono routes
│   └── bot/
│       ├── handlers.ts           # Webhook dispatcher (messages, commands, .md documents)
│       ├── commands.ts           # /start, /mode, /model, /quota, /status, /fast, /slow, /help
│       ├── callbacks.ts          # Inline keyboard callbacks (mode, model, regenerate, fast)
│       ├── inline.ts             # Inline Mode (@botname <markdown>) via InputRichMessageContent
│       ├── processor.ts          # Dual-path chat processor + sendRichMessageDraft streaming
│       └── keyboards.ts          # Inline keyboards & Mini App URL helpers
├── webapp/                       # Telegram Mini App frontend (Preact + TypeScript + Tailwind v4)
│   ├── index.html
│   ├── vite.config.ts            # Builds static bundle into ../public for Cloudflare Assets
│   └── src/
│       ├── App.tsx
│       ├── main.tsx
│       ├── telegram.ts           # Telegram WebApp SDK bridge (themeParams, MainButton, Haptics)
│       ├── api.ts                # Authenticated Mini App API client
│       └── components/           # Header, Toolbar, AiActionBar, TelegramPreview
└── tests/                        # Exact 1:1 mirror of src/ and webapp/src/ (Vitest suite)
```

---

## Zero-Touch Deployment via Cloudflare Dashboard & GitHub

You **do not** need to edit `wrangler.toml` or manually provision KV namespaces.

### 1. Create Your Telegram Bot
1. Message [@BotFather](https://t.me/BotFather) → `/newbot` and copy your **`BOT_TOKEN`**.
2. *(Optional, for Inline Mode)* In [@BotFather](https://t.me/BotFather) → `/mybots` → select your bot → **Bot Settings** → **Inline Mode** → **Turn on**.

### 2. Connect Repository in Cloudflare Dashboard
1. Open the **Cloudflare Dashboard** → **Workers & Pages** → **Create** → **Import a repository** (GitHub).
2. Select this repository.
3. Keep the default deploy command (`npx wrangler deploy`) — `wrangler.toml` automatically compiles the Mini App (`npm run build:webapp`), provisions and binds the **KV** namespace, binds **Workers AI**, and deploys everything together.

### 3. Configure Runtime Variables & Secrets in Cloudflare Dashboard
Go to your Worker → **Settings** → **Variables and Secrets** *(Runtime)* — **NOT** *Settings → Build → Variables and secrets* (Build variables are only exposed during compilation and are invisible to the running Worker!).

Add your values and click **Deploy** to publish them:

| Name | Type | Required | Description |
| :--- | :--- | :---: | :--- |
| `BOT_TOKEN` | **Secret** | **Yes** | Telegram Bot API token from `@BotFather` |
| `WEBHOOK_SECRET` | **Secret** | Recommended | Any random string (authenticates Telegram webhook deliveries) |
| `ALLOWED_CHAT_IDS` | Text / Secret | Optional | Comma-separated Telegram User/Chat IDs (e.g. `123456789,-100987654321`). Leave unset for **Public Mode**. |
| `DEFAULT_MODEL` | Text | Optional | Default Workers AI model (defaults to `@cf/google/gemma-4-26b-a4b-it`) |
| `DAILY_NEURON_LIMIT` | Text | Optional | Daily Neuron budget shown in menus (defaults to `10000`) |
| `WEBAPP_URL` | Text | Optional | Custom HTTPS domain override (auto-detected from Worker URL if omitted) |
| `CF_ACCOUNT_ID` | Text | Optional | Cloudflare Account ID for live GraphQL Analytics Neuron sync |
| `CF_API_TOKEN` | **Secret** | Optional | Cloudflare API Token (*Account Analytics: Read*) paired with `CF_ACCOUNT_ID` |

> **Important:** After deploying, open `https://<your-worker>.workers.dev/health` to verify `"hasBotToken": true` and `"telegram": { "configured": true }`. If `hasBotToken` is `false`, move `BOT_TOKEN` from **Build → Variables and secrets** into **Settings → Variables and Secrets** (Runtime) and click **Deploy**.
>
> Because `wrangler.toml` sets `keep_vars = true` and omits `[vars]`, all parameters you configure in the Cloudflare Dashboard are permanently preserved across every GitHub push.

### 4. Activate Your Bot (1 Click)
After saving your variables in the Cloudflare Dashboard, simply click your Worker's HTTPS URL (or open `https://<your-worker>.workers.dev/setup`) once in your browser.

The Worker automatically:
1. Discovers your bot's `@username` via Telegram `getMe`.
2. Registers `https://<your-worker>.workers.dev/webhook` (with `WEBHOOK_SECRET` if set).
3. Registers the full `/` command menu (`/start`, `/mode`, `/model`, `/quota`, `/status`, `/fast`, `/slow`, `/help`).
4. Sets the persistent **"Rich Studio"** Telegram Mini App Menu Button.

If you later rotate `BOT_TOKEN`, change `WEBHOOK_SECRET`, or attach a Custom Domain, visiting `/health` or `/setup` detects the configuration fingerprint change and re-syncs Telegram automatically.

---

## Verification & Testing

Run strict TypeScript checking, compile the Mini App assets, and run the 1:1 mirrored test suite:

```bash
npm run typecheck
npm run build
npm test
```

---

## Security Notes

- **Zero hardcoded IDs or resource IDs:** `ALLOWED_CHAT_IDS`, secrets, and all non-technical settings live strictly inside the Cloudflare Dashboard; KV is auto-provisioned by Wrangler.
- **Cryptographic Mini App Auth:** Every `/api/*` request validates `X-Telegram-Init-Data` via Web Crypto `HMAC-SHA256` against `BOT_TOKEN` (`WebAppData` key derivation), checks `auth_date` freshness (24h window), and enforces `ALLOWED_CHAT_IDS` before executing any KV or Workers AI operations.
- **Sanitization & Strict Fallback:** All Fast Path and AI-generated HTML passes through a strict tag/attribute allowlist sanitizer, tag balancer, and Telegram Bot API 10.1 limit validator (`32,768` chars, `500` blocks, `20` table columns, `16` nesting levels) with automatic fallback to standard Telegram HTML `sendMessage`.
