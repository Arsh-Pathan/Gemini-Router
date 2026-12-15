# Gemini Router

**Intelligent prompt classification, automatic Gemini model selection, manual overrides, customizable routing preferences, circuit-breaker fallbacks, and an interactive MCP App Studio for Google Antigravity.**

Gemini Router analyzes every incoming prompt across four weighted dimensions — **Complexity**, **Reasoning Depth**, **Coding Difficulty**, and **Context Length** — and synchronizes directly with your live Antigravity model catalog (`agy models`), live account quotas (`agy usage`), and GitHub plugin releases (`v2.1.0`). Lightweight tasks run cleanly on `GEMINI 4 HYDROGEN` (`gemini-4-hydrogen-low` in Antigravity, or `gemini-3.5-flash-lite` via Gemini Developer API), while architecture, concurrency diagnosis, and formal proofs escalate automatically to `GEMINI 4 NEON`, `GEMINI 4 CARBON`, and `ORCHESTRATOR` models.

---

## Screenshots

### General & Model Selection (Dark Theme)
![Gemini Router General and Model Settings (Dark)](docs/screenshots/settings-general-dark.png)

### Scoring & Tuning Controls (Dark Theme)
![Gemini Router Scoring and Tuning (Dark)](docs/screenshots/settings-tuning-dark.png)

### Usage & Cost Analytics (Light Theme)
![Gemini Router Usage and Analytics (Light)](docs/screenshots/settings-analytics-light.png)

### Inline Routing Card
![Gemini Router Inline Routing Card](docs/screenshots/inline-card-dark.png)

---

## Features

- **Native GFM Alert Card & Analytics Overview**: `PreInvocation` renders an adaptive GitHub-flavored alert card (`[!TIP]`, `[!NOTE]`, `[!WARNING]`) with a 10-bar score meter, per-axis pills (`C`/`R`/`CODE`/`CTX`), live quota pill, and one-click Studio link (`badgeStyle: "card"` or `"compact"`), paired with an **Overview & Model** analytics landing card right inside Router Settings.
- **Live Antigravity Catalog & Account Quota Auto-Sync (`v2.1.0`)**: Automatically syncs live `agy models` (with unseen future model discovery) and `agy usage` quota buckets (`gemini`, `claude_gpt`), skipping exhausted (`0%` / `disabled`) providers cleanly while preserving Gemini Developer API & proxy compatibility.
- **GitHub Self-Updater & Live Studio Polling**: Checks `Arsh-Pathan/gemini-router` for newer releases (`check_for_updates`, plus one-click `Sync Live` & update notifications in the Studio header) with 15s auto-refresh telemetry.
- **Dynamic 4-Axis Prompt Classifier (95.83% Benchmark Accuracy)**: Evaluates structural complexity, reasoning depth, coding difficulty, and context pressure (`p50 = 0.315ms`, `0%` severe `deep -> lite` under-routing) with negation/quoted-text immunity, CJK/multi-language support, and byte-exact whitespace preservation.
- **Session Hysteresis & Momentum**: Retains tier continuity across short multi-turn follow-ups (e.g., `"Now fix line 42"`) and dead-zone boundary bands while breaking cleanly on explicit trivial requests or overrides.
- **Declarative Rules & Budget Governance**: Priority-ordered regex/context rules, CCR-style category routes (`default`, `background`, `think`, `longContext`, `webSearch`, `code`), optional sandboxed custom JS router hook, and daily/monthly USD spend caps (`soft_downgrade` & `hard_downgrade`/`block`).
- **Loopback Gemini HTTP Proxy (`scripts/router-proxy.mjs`)**: Drop-in `GOOGLE_GEMINI_BASE_URL` gateway on `127.0.0.1:8787` supporting `:generateContent`, SSE `:streamGenerateContent`, `/v1beta/interactions`, `/healthz`, and Prometheus `/metrics`.
- **Peak-Escalation Guard & Preset Calibration**: Prevents short-but-hard prompts from under-routing while respecting `balanced`, `cost-saver`, `speed-first`, and `quality-first` preferences.
- **Slim Antigravity Lifecycle Hook (`PreInvocation`, 148.5 KB)**: Automatically classifies prompts on turn start (`invocationNum === 0`, step-aware debounce), prunes expired state on `SessionStart`, and injects concise routing + subagent guidance (`agyVariantId` + quota status notes).
- **Resilient Fallback Cascades & Single-Flight Circuit Breakers**: Hardened `@google/genai` executor (`maxRetries: 0`, `AbortController` timeouts, `interaction.status` verification), atomic half-open probe leases across processes, full-jitter backoff, advisory file locks, and corrupt-config quarantine recovery.
- **Interactive Settings & Tuning Control Center**: Self-contained HTML/CSS/JS views (`ui://gemini-router/studio.html` and `ui://gemini-router/card.html`) for Antigravity's side panel (`aux_pane`), full-page sidebar (`global`), and inline chat cards.

---

## Architecture

```mermaid
flowchart LR
  P["Incoming Prompt + Context"] --> O["Inline Directives & Override Resolver"]
  O --> C["4-Axis Classifier (Complexity, Reasoning, Coding, Context)"]
  C --> G["Peak-Escalation Guard & Preferences"]
  G --> M{"Selected Gemini Model & thinking_level"}
  M -->|"lite / balanced"| B["gemini-4-hydrogen (-low/-medium) | gemini-3.5-flash-lite (API)"]
  M -->|"frontier"| F["gemini-4-neon | orchestrator-neon | gemini-4-argon (API)"]
  M -->|"deep"| D["gemini-4-carbon | orchestrator-carbon | claude-opus-5-5"]
  B & F & D --> FB["Quota-Aware Fallback Cascade & Circuit Breaker"]
  FB --> API["Gemini Interactions API / Antigravity Subagent"]
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for full scoring math, state machine details, and storage schemas.

---

## Supported Model Catalogs

### Antigravity Live Catalog (`catalogSource: "antigravity"`, default)

| Model | Display Name | Tier | Thinking Variants (`agy models`) | Quota Group |
| :--- | :--- | :--- | :--- | :--- |
| `gemini-4-hydrogen` | `GEMINI 4 HYDROGEN` | Balanced (Lite->Medium) | `low`, `medium`, `high`, `xhigh` | `gemini` |
| `gemini-4-neon` | `GEMINI 4 NEON` | Frontier | `low`, `medium`, `high`, `xhigh` | `gemini` |
| `gemini-4-carbon` | `GEMINI 4 CARBON` | Deep | `low`, `medium`, `high` | `gemini` |
| `gemini-pro-orchestrator-neon` | `ORCHESTRATOR NEON` | Frontier | `high` | `gemini` |
| `gemini-pro-orchestrator` | `ORCHESTRATOR CARBON` | Deep | `high` | `gemini` |
| `gemini-pro-orchestrator-argon` | `ORCHESTRATOR ARGON` | Balanced | `medium` | `gemini` |
| `claude-sonnet-5-5` | `CLAUDE SONNET 5.5` | Balanced | `low`, `medium`, `high` | `claude_gpt` |
| `claude-opus-5-5` | `CLAUDE OPUS 5.5` | Deep | `low`, `medium`, `high` | `claude_gpt` |

Switch to **Gemini Developer API** (`catalogSource: "gemini-api"`) or **All Combined** (`"all"`) in Settings -> General & Model (or `configure_preferences`) to include `GEMINI 3.5 FLASH LITE` (`$0.30 / $2.50`), `GEMINI 3.1 FLASH LITE` (`$0.25 / $1.50`), and `GEMINI 4 ARGON` (`$2.50 / $12.50`).

> Deprecated model identifiers (`gemini-1.5-*`, `gemini-2.0-*`, `gemini-2.5-*`) are automatically substituted with `gemini-4-hydrogen` with a visible notice.

---

## Installation

### Option 1: Install directly from GitHub (Recommended)

```bash
agy plugin install https://github.com/Arsh-Pathan/gemini-router
agy plugin list
```

### Option 2: Install from a local clone

The repository commits pre-built standalone runtime bundles (`scripts/mcp-server.mjs`, `scripts/router-hook.mjs`, `scripts/router-proxy.mjs`, `assets/router-app.html`, `assets/router-card.html`), so no `npm install` is required for end-user installation:

```bash
git clone https://github.com/Arsh-Pathan/gemini-router.git
agy plugin validate --strict ./gemini-router
agy plugin install ./gemini-router
```

> **Windows note when developing locally:** If you run `npm install` inside the repo before installing locally, stage only the runtime plugin files (`plugin.json`, `mcp_config.json`, `hooks.json`, `assets/`, `scripts/`, `skills/`, `agents/`, `rules/`) or install from a clean clone so `agy plugin install` does not copy `node_modules/`.

### Optional: Live Gemini API Execution

`classify_prompt`, `open_router_studio`, `PreInvocation` hooks, and `route_and_execute` (`dryRun: true`) work out of the box with **zero API key**. To execute prompts directly against the Gemini Interactions API (`route_and_execute` with `dryRun: false`) or enable hybrid `gemini-decision-1` calibration, set:

```bash
export GEMINI_API_KEY="your-gemini-api-key"
```

---

## Usage

### 1. Automatic Prompt Routing (Hook)
Once enabled, `hooks.json` runs `scripts/router-hook.mjs` on `PreInvocation` (`invocationNum === 0`), inspects prompt complexity + transcript size, and injects routing & subagent guidance plus a compact routing badge.

### 2. Inline Prompt Directives
Control routing per prompt with inline tokens:
- `@model:carbon` / `@model:neon` / `@model:argon` / `@model:hydrogen` / `@model:flash-lite`
- `@tier:lite` / `@tier:balanced` / `@tier:frontier` / `@tier:deep`
- `@thinking:minimal` | `low` | `medium` | `high` | `xhigh`
- `@route:auto` (ignores active session/global overrides for that prompt)

### 3. Slash Commands & Skills
- `/gemini-router` — Analyze a prompt, inspect routing decisions, or open Gemini Router Studio.
- `/route-config` — Switch presets, adjust weights, toggle `freeTierOnly`, or set/clear overrides.

### 4. Settings & Tuning Control Center (`open_router_studio`)
Open **Gemini Router** from **Plugins** in the left sidebar (`global` view), the side pane **`+`** menu (`aux_pane`), or by asking Antigravity to open Gemini Router Settings:
- **Overview & Model**: Live Routing Overview KPIs (`ROUTED TURNS`, `EST. SAVINGS`, `AVG SCORE`, `LIVE QUOTA`), 4-tier breakdown bar, last-turn strip, dynamically synced catalog (`AUTO ROUTING`, `GEMINI 4 HYDROGEN`, `GEMINI 4 NEON`, `GEMINI 4 CARBON`, `ORCHESTRATOR` & `CLAUDE` models, or Gemini API models), `Sync Live` & update controls, `Chat Badge Style` (`CARD` / `COMPACT`), `Catalog Source`, and presets.
- **Scoring & Tuning**: Dimension weight sliders, live 4-band tier escalation threshold scale, dynamic per-model enable/disable switches, Session Hysteresis & Daily USD Spend Guardrails card, and a compact Tuning Verification Diagnostic strip.
- **Fallback & Health**: Live Account Quota bars (`gemini`, `claude_gpt`), retry budgets, circuit breaker cooldowns, dynamic per-model fallback chains, and synthetic dry-run fault drills (`429`, `503`, `timeout`, `quota_exceeded`).
- **Usage & Analytics**: 7 KPIs (`TOTAL ROUTED`, `AVG SCORE`, `EST. SAVINGS`, `FALLBACK RATE`, `EST. USD SAVED`, `AVG CONTEXT`, `OVERRIDE RATE`), tier breakdown bar, model distribution bars, and 6-column recent decision history.

### 5. MCP Tools Reference

| Tool | Purpose |
| :--- | :--- |
| `open_router_studio` | Launches the interactive Studio MCP App (`aux_pane` & `global`). Accepts `{}` or `{ initialPrompt, tab }`. |
| `classify_prompt` | Analyzes prompt across all 4 axes and renders an inline routing card (`ui://gemini-router/card.html`). |
| `route_and_execute` | Routes and executes a prompt via `@google/genai` Interactions API with retries, single-flight circuit breakers, and fallbacks (`dryRun` & `simulateError` supported). |
| `set_routing_override` | Sets or clears `global` or `session` overrides (with optional `expiresAt` TTL). |
| `configure_preferences` | Reads or updates presets, weights, thresholds, `freeTierOnly`, allowed/blocked models, hysteresis, and hook flags. |
| `manage_routing_rules` | Lists, upserts, or removes priority declarative rules and category routes (`background`, `think`, `longContext`, `webSearch`, `code`). |
| `configure_budget` | Inspects or sets daily/monthly USD spend limits, soft-downgrade ratio, and hard-limit behavior. |
| `get_routing_analytics` | Returns aggregate metrics, distribution, fallback rate, active catalog & live quota snapshot, and estimated cost savings. |
| `sync_models` | Refreshes live models (`agy models` / `/v1beta/models`) and account quotas (`agy usage`) immediately. |
| `check_for_updates` | Checks `Arsh-Pathan/gemini-router` for newer releases and optionally runs `agy plugin install` upgrade. |

### 6. Local Gemini HTTP Proxy (CLI / External SDK Routing)

Start the loopback gateway and point Antigravity CLI or any Google GenAI SDK client at `127.0.0.1:8787`:

```bash
export GEMINI_API_KEY="your-gemini-api-key"
npm run proxy
# In another shell:
export GOOGLE_GEMINI_BASE_URL="http://127.0.0.1:8787"
```

Exposes `POST /v1beta/models/:model:generateContent`, `POST /v1beta/models/:model:streamGenerateContent` (SSE), `POST /v1beta/interactions`, `GET /healthz`, and `GET /metrics` (Prometheus & JSON).

---

## Development, Benchmarks & Testing

```bash
npm install
npm run typecheck   # tsc --noEmit
npm run build       # Bundles MCP server, slim hook, HTTP proxy, and MCP App UIs
npm test            # Runs 105 Vitest unit, sync, concurrency, security, proxy, hook & MCP tests
npm run eval        # Runs the 120-prompt offline classification benchmark
npm run validate    # Runs agy plugin validate .
```

Latest verified results (v2.1.0):
- **Tests**: **11/11 files passing (105/105 tests)**, **0 `tsc` errors** — see [docs/TEST_RESULTS.md](docs/TEST_RESULTS.md)
- **Offline Benchmark**: **95.83% accuracy (115/120)**, **0 `deep -> lite` under-routing**, **`p50 = 0.315ms`** — see [docs/BENCHMARKS.md](docs/BENCHMARKS.md)
- **Strict Validation**: **`agy plugin validate --strict .`** passed with **0 findings**
- **CI**: Automated GitHub Actions verification on both `ubuntu-latest` and `windows-latest` ([`.github/workflows/ci.yml`](.github/workflows/ci.yml))

---

## License

[MIT](LICENSE)
