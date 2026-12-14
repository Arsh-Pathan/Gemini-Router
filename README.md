# Gemini Router

**Intelligent prompt classification, automatic Gemini model selection, manual overrides, customizable routing preferences, circuit-breaker fallbacks, and an interactive MCP App Studio for Google Antigravity.**

Gemini Router analyzes every incoming prompt across four weighted dimensions — **Complexity**, **Reasoning Depth**, **Coding Difficulty**, and **Context Length** — so lightweight tasks run on fast, low-cost models (`gemini-3.5-flash-lite`) while complex engineering, concurrency diagnosis, and formal reasoning escalate automatically to frontier models (`gemini-4-neon`, `gemini-4-carbon`).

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

- **Dynamic 4-Axis Prompt Classifier**: Evaluates structural signals, domain patterns, code blocks, stack traces, and token/transcript context pressure in `< 5ms` locally, with optional hybrid calibration via the Gemini Decisions API (`gemini-decision-1`, `v1beta`).
- **Peak-Escalation Guard**: Prevents short-but-hard prompts (e.g., lock-free proofs, race-condition diagnosis, threat models) from being under-routed due to low token count.
- **Official Antigravity Lifecycle Hook (`PreInvocation`)**: Automatically classifies prompts at turn start (`invocationNum === 0`, SHA-256 debounced), injects concise routing + subagent guidance, and renders an optional inline routing badge.
- **Manual Overrides & Inline Directives**: Override any single prompt with `@model:carbon`, `@tier:lite`, `@thinking:xhigh`, or `@route:auto`, or pin persistent global/session overrides.
- **Customizable Preferences & Presets**: Choose `balanced`, `speed-first`, `cost-saver`, `quality-first`, or `custom` dimension weights, tier thresholds, `freeTierOnly` constraints, and model allow/block lists.
- **Resilient Fallback Cascades & Circuit Breakers**: Exponential backoff retries on transient `429` / `503` / timeout errors, immediate cascade on non-retryable quota/tier errors, per-model circuit breakers with cooldown recovery, and built-in `dryRun` fault drills.
- **Primary Session Agent & Tiered Subagents**: Includes `gemini-router` (`mainAgent: true` for `/agents` and `agy --agent gemini-router`) plus tiered execution subagents `router-fast` (`flash_lite`), `router-balanced` (`flash`), and `router-reasoning` (`pro`).
- **Interactive Settings & Tuning Control Center**: Self-contained HTML/CSS/JS views (`ui://gemini-router/studio.html` and `ui://gemini-router/card.html`) for Antigravity's side panel (`aux_pane`), full-page sidebar (`global`), and inline chat cards, built with `@modelcontextprotocol/ext-apps` and Modern Web Guidance theming/accessibility patterns.

---

## Architecture

```mermaid
flowchart LR
  P["Incoming Prompt + Context"] --> O["Inline Directives & Override Resolver"]
  O --> C["4-Axis Classifier (Complexity, Reasoning, Coding, Context)"]
  C --> G["Peak-Escalation Guard & Preferences"]
  G --> M{"Selected Gemini Model & thinking_level"}
  M -->|"lite"| L["gemini-3.5-flash-lite / router-fast"]
  M -->|"balanced"| B["gemini-4-hydrogen / router-balanced"]
  M -->|"frontier"| F["gemini-4-argon / gemini-4-neon / router-reasoning"]
  M -->|"deep"| D["gemini-4-carbon / router-reasoning"]
  L & B & F & D --> FB["Fallback Cascade & Circuit Breaker"]
  FB --> API["Gemini Interactions API / Antigravity Subagent"]
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for full scoring math, state machine details, and storage schemas.

---

## Supported Gemini Model Ladder

| Tier | Model ID | Antigravity Tier | Subagent | Context / Output | Default Thinking | Price ($/1M in / out) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Lite** | `gemini-3.5-flash-lite` | `flash_lite` | `router-fast` | 1M / 64K | `minimal` | $0.30 / $2.50 |
| **Lite (Fallback)** | `gemini-3.1-flash-lite` | `flash_lite` | `router-fast` | 1M / 64K | `minimal` | $0.25 / $1.50 |
| **Balanced** | `gemini-4-hydrogen` | `flash` | `router-balanced` | 1M / 1M | `high` | $1.50 / $7.50 |
| **Frontier (Code)** | `gemini-4-argon` | `pro` | `router-reasoning` | 1M / 1M | `medium` | $2.50 / $12.50 |
| **Frontier (Reason)** | `gemini-4-neon` | `pro` | `router-reasoning` | 1M / 1M | `high` | $3.00 / $15.00 |
| **Deep** | `gemini-4-carbon` | `pro` | `router-reasoning` | 1M / 1M | `medium` | $4.00 / $20.00 |

> Deprecated model identifiers (`gemini-1.5-*`, `gemini-2.0-*`, `gemini-2.5-*`) are automatically substituted with `gemini-4-hydrogen` with a visible notice.

---

## Installation

### Option 1: Install directly from GitHub (Recommended)

```bash
agy plugin install https://github.com/Arsh-Pathan/gemini-router
agy plugin list
```

### Option 2: Install from a local clone

The repository commits pre-built standalone runtime bundles (`scripts/mcp-server.mjs`, `scripts/router-hook.mjs`, `assets/router-app.html`, `assets/router-card.html`), so no `npm install` is required for end-user installation:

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
- **General & Model**: Active routing target override list (`AUTO ROUTING`, `GEMINI 4 NEON`, `GEMINI 4 CARBON`, `GEMINI 4 ARGON`, `GEMINI 4 HYDROGEN`, `GEMINI 3.5 FLASH LITE`, `GEMINI 3.1 FLASH LITE`), presets, and behavior toggles.
- **Scoring & Tuning**: Dimension weight sliders, live 4-band tier escalation threshold scale, per-model enable/disable switches, and a compact Tuning Verification Diagnostic strip.
- **Fallback & Health**: Retry budgets, circuit breaker cooldowns, per-model fallback chains, and synthetic dry-run fault drills (`429`, `503`, `timeout`, `quota_exceeded`).
- **Usage & Analytics**: Total routed count, average complexity score, estimated cost savings vs. `GEMINI 4 CARBON`, model distribution bars, and recent decision history.

### 5. MCP Tools Reference

| Tool | Purpose |
| :--- | :--- |
| `open_router_studio` | Launches the interactive Studio MCP App (`aux_pane` & `global`). Accepts `{}` or `{ initialPrompt, tab }`. |
| `classify_prompt` | Analyzes prompt across all 4 axes and renders an inline routing card (`ui://gemini-router/card.html`). |
| `route_and_execute` | Routes and executes a prompt via `@google/genai` Interactions API with retries, circuit breakers, and fallbacks (`dryRun` & `simulateError` supported). |
| `set_routing_override` | Sets or clears `global` or `session` overrides. |
| `configure_preferences` | Reads or updates presets, dimension weights, thresholds, `freeTierOnly`, allowed/blocked models, and hook flags. |
| `get_routing_analytics` | Returns aggregate metrics, distribution, fallback rate, and estimated cost savings. |

---

## Development & Testing

```bash
npm install
npm run typecheck   # tsc --noEmit
npm run build       # Bundles MCP server, hook runner, and single-file MCP App UIs
npm test            # Runs 25 Vitest unit & integration tests
npm run validate    # Runs agy plugin validate .
```

Latest verified test results: **5/5 test files passing (25/25 tests)**, **0 `tsc` errors**, and **`agy plugin validate --strict .` passed with 0 findings**. Full report in [docs/TEST_RESULTS.md](docs/TEST_RESULTS.md).

---

## License

[MIT](LICENSE)
