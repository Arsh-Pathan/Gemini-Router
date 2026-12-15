# Configuration Reference

Gemini Router stores user configuration, caches, and telemetry under `${PLUGIN_DATA}` (or `GEMINI_ROUTER_DATA_DIR`), protected with advisory file locks and automatic JSON corruption quarantine.

---

## 1. Inline Prompt Directives

Override routing for a single prompt by adding tokens anywhere outside Markdown code fences or inline backticks (indentation in Python/YAML prompts is preserved byte-for-byte):

| Directive | Examples | Behavior |
| :--- | :--- | :--- |
| `@model:<name>` | `@model:carbon`, `@model:neon`, `@model:hydrogen`, `@model:orchestrator`, `@model:claude-opus`, `@model:flash-lite` | Pins the target model for that prompt (`override=inline`). |
| `@tier:<tier>` | `@tier:lite`, `@tier:balanced`, `@tier:frontier`, `@tier:deep` | Forces a routing tier while keeping model eligibility/quota checks active. |
| `@thinking:<level>` | `@thinking:minimal`, `@thinking:low`, `@thinking:medium`, `@thinking:high`, `@thinking:xhigh` | Sets thinking effort (clamped to model support). |
| `@route:auto` | `@route:auto` | Bypasses any saved global or session override for that turn. |

---

## 2. Routing Presets & Catalog Sources

### Presets

| Preset | Weights (`C / R / Code / Ctx`) | Thresholds (`Balanced / Frontier / Deep`) | Best For |
| :--- | :--- | :--- | :--- |
| `balanced` (default) | `0.25 / 0.35 / 0.25 / 0.15` | `24 / 52 / 76` | Everyday engineering mix of speed, quality, and savings. |
| `speed-first` | `0.20 / 0.35 / 0.30 / 0.15` | `42 / 72 / 90` | Staying on faster low-latency tiers longer. |
| `cost-saver` | `0.20 / 0.40 / 0.25 / 0.15` | `38 / 68 / 88` | Maximizing token and quota savings. |
| `quality-first` | `0.25 / 0.35 / 0.25 / 0.15` | `15 / 38 / 62` | Escalating earlier to `GEMINI 4 NEON` and `GEMINI 4 CARBON`. |
| `custom` | User-defined | User-defined | Enabled automatically when saving custom sliders in **Scoring & Tuning**. |

### Catalog Sources (`catalogSource`)

- **`antigravity`** *(default)*: Live Antigravity catalog synced via `agy models` (`GEMINI 4 HYDROGEN`, `GEMINI 4 NEON`, `GEMINI 4 CARBON`, `ORCHESTRATOR NEON/CARBON/ARGON`, `CLAUDE SONNET 5.5`, `CLAUDE OPUS 5.5`, plus any newly discovered models).
- **`gemini-api`**: Direct Gemini Developer API ladder (`GEMINI 3.5 FLASH LITE`, `GEMINI 3.1 FLASH LITE`, `GEMINI 4 HYDROGEN`, `GEMINI 4 ARGON`, `GEMINI 4 NEON`, `GEMINI 4 CARBON`, plus optional `/v1beta/models` discovery). Used automatically by the HTTP proxy (`scripts/router-proxy.mjs`).
- **`all`**: Merges both catalogs.

---

## 3. Studio UI Sections (`open_router_studio`)

Open **Gemini Router** from Antigravity's left sidebar (`global`) or side-pane `+` menu (`aux_pane`):

1. **Overview & Model**: Live Routing Overview (`ROUTED TURNS`, `EST. SAVINGS`, `AVG SCORE`, `LIVE QUOTA`, 4-tier bar, last turn strip), active override selector (`Global Default` or `Active Session`), synced model rows, presets, `Catalog Source`, `Chat Badge Style` (`CARD` / `COMPACT`), and auto-sync/quota toggles.
2. **Scoring & Tuning**: 4-axis weight sliders, live 4-band escalation scale, Session Hysteresis & Daily USD Spend Guardrails, per-model enable/disable switches, and a live Tuning Verification Diagnostic tester.
3. **Fallback & Health**: Live `agy usage` quota meters, retry/circuit policy controls, per-model circuit breakers & fallback chains, and dry-run fault simulation drills (`429`, `503`, `timeout`, `quota_exceeded`).
4. **Usage & Analytics**: 7 KPIs (`TOTAL ROUTED`, `AVG SCORE`, `EST. SAVINGS`, `FALLBACK RATE`, `EST. USD SAVED`, `AVG CONTEXT`, `OVERRIDE RATE`), tier breakdown bar, model distribution bars, and 6-column recent decision log.

---

## 4. MCP Tools Reference

| Tool | Visibility | Description |
| :--- | :--- | :--- |
| `open_router_studio` | Model + UI | Opens Overview & Settings (`{}` or `{ initialPrompt, tab }`). |
| `classify_prompt` | Model + UI | Classifies prompt + renders interactive card (`ui://gemini-router/card.html`). |
| `route_and_execute` | Model | Executes via `@google/genai` Interactions API with retries, circuit breakers, and fallback (`dryRun` & `simulateError` supported). |
| `set_routing_override` | Model | Sets or clears `global` / `session` overrides (optional `expiresAt` ISO TTL). |
| `configure_preferences` | Model | Updates presets, `catalogSource`, `badgeStyle`, weights, thresholds, `freeTierOnly`, `autoSyncModels`, `quotaAwareRouting`, and hook flags. |
| `manage_routing_rules` | Model | Lists, upserts, deletes declarative regex/context rules, or configures category routes (`default`, `background`, `think`, `longContext`, `webSearch`, `code`). |
| `configure_budget` | Model | Configures daily/monthly USD caps, `softLimitRatio`, and `hardAction` (`downgrade` / `block`). |
| `get_routing_analytics` | Model | Returns metrics, active catalog, live usage snapshot, and savings summary. |
| `sync_models` | Model | Refreshes `agy models`, `/v1beta/models`, and `agy usage` immediately (`{ force: true }`). |
| `check_for_updates` | Model | Checks `Arsh-Pathan/gemini-router` GitHub `plugin.json` (`{ apply: true }` runs `agy plugin install`). |

---

## 5. Optional Local HTTP Gateway & Environment Variables

Start the loopback Gemini API proxy on `http://127.0.0.1:8787`:

```bash
export GEMINI_API_KEY="your-gemini-api-key"
npm run proxy
# Point Antigravity CLI or Gemini SDK clients at the proxy:
export GOOGLE_GEMINI_BASE_URL="http://127.0.0.1:8787"
```

| Environment Variable | Purpose |
| :--- | :--- |
| `GEMINI_API_KEY` | Optional; required only for live `route_and_execute` (`dryRun: false`), `hybrid` classifier (`gemini-decision-1`), `/v1beta/models` sync, and proxy forwarding. |
| `PLUGIN_DATA` / `GEMINI_ROUTER_DATA_DIR` | Overrides persistent storage directory (`config.json`, `history.jsonl`, caches, circuits, budget). |
| `GEMINI_ROUTER_PORT` / `GEMINI_ROUTER_HOST` | Proxy bind port (default `8787`) and host (default `127.0.0.1`). |
| `GEMINI_ROUTER_SYNC_ON_SESSION_START` | Set to `"1"` to run a 1.5s-bounded background sync on `SessionStart`. |
| `GEMINI_ROUTER_DISABLE_AUTO_SYNC` | Set to `"1"` to disable background CLI/network sync completely. |
| `GEMINI_ROUTER_STUDIO_HTML` / `GEMINI_ROUTER_CARD_HTML` | Verified override path inside `assets/` for custom MCP App HTML templates (path traversal outside `assets/` is rejected). |
