# Gemini Router

[![CI](https://github.com/Arsh-Pathan/Gemini-Router/actions/workflows/ci.yml/badge.svg)](https://github.com/Arsh-Pathan/Gemini-Router/actions/workflows/ci.yml)
![Version](https://img.shields.io/badge/version-2.2.0-4285F4)
![Tests](https://img.shields.io/badge/tests-105%20passed-34A853)
![Eval Accuracy](https://img.shields.io/badge/eval%20accuracy-95.83%25-34A853)
![License](https://img.shields.io/badge/license-MIT-blue)

**Intelligent 4-axis prompt classification, live Antigravity model & quota sync, resilient fallback cascades, and an interactive Settings & Analytics Studio for Google Antigravity.**

Gemini Router inspects every prompt across **Complexity**, **Reasoning Depth**, **Coding Difficulty**, and **Context Length** in sub-millisecond latency (`p50 = 0.276 ms`) so lightweight turns run fast on `GEMINI 4 HYDROGEN` (`gemini-4-hydrogen-low` in Antigravity, or `gemini-3.5-flash-lite` via Gemini API) while architecture design, concurrency diagnosis, and formal reasoning escalate automatically to `GEMINI 4 NEON`, `GEMINI 4 CARBON`, and `ORCHESTRATOR` models.

---

## How It Works

```mermaid
flowchart LR
  P["Incoming Prompt + Context"] --> O["Inline Directives & Override Resolver"]
  O --> C["4-Axis Classifier (Complexity, Reasoning, Coding, Context)"]
  C --> G["Peak-Escalation Guard, Rules, Hysteresis & Quota Check"]
  G --> M{"Selected Model & thinking_level"}
  M -->|"lite / balanced"| B["gemini-4-hydrogen (-low/-medium) | gemini-3.5-flash-lite (API)"]
  M -->|"frontier"| F["gemini-4-neon | orchestrator-neon | gemini-4-argon (API)"]
  M -->|"deep"| D["gemini-4-carbon | orchestrator-carbon | claude-opus-5-5"]
  B & F & D --> FB["Quota-Aware Fallback Cascade & Circuit Breaker"]
  FB --> S["PreInvocation Alert Card / Studio UI / HTTP Proxy"]
```

For a plain-English walkthrough of every term and score, see **[docs/CONCEPTS.md](docs/CONCEPTS.md)**.

---

## Quick Install

### Option 1: Install directly from GitHub (Recommended)

```bash
agy plugin install https://github.com/Arsh-Pathan/gemini-router
agy plugin list
```

### Option 2: Install from a local clone

Standalone runtime bundles (`scripts/` & `assets/`) are committed in git, so **no `npm install` is needed** to install and run the plugin:

```bash
git clone https://github.com/Arsh-Pathan/gemini-router.git
agy plugin validate --strict ./gemini-router
agy plugin install ./gemini-router
```

> **Zero API key required out of the box:** `PreInvocation` routing, inline Alert Cards, `open_router_studio`, `classify_prompt`, and `route_and_execute` (`dryRun: true`) all run locally. Optionally set `GEMINI_API_KEY` only for live Interactions API execution, `hybrid` Decisions API refinement, or the HTTP proxy.

---

## Key Features

- **Native Chat Alert Card & Live Overview Analytics**: `PreInvocation` renders a clean GFM alert card (`[!TIP]`, `[!NOTE]`, `[!WARNING]`) showing model, tier, thinking effort, 10-bar score meter, `C`/`R`/`CODE`/`CTX` pills, savings %, and live quota — paired with a real-time **Overview & Model** analytics dashboard inside Settings.
- **Live Antigravity Catalog & Account Quota Auto-Sync (`v2.1.0`)**: Automatically syncs `agy models` (discovering newly released models dynamically) and `agy usage` quota buckets (`gemini`, `claude_gpt`), skipping exhausted (`0%` / `disabled`) providers automatically.
- **Material 3 Studio & Inline Card UI (`v2.2.0`)**: Redesigned Antigravity-native Material 3 Studio (`check_for_updates` GitHub updater, Dark/Obsidian & Light theme modes, 15s live telemetry refresh) and upgraded inline routing card UI.
- **High-Precision 4-Axis Classifier (`95.83%` Accuracy, Up to `62.5%–87.5%` Cost Savings)**: Linear CommonMark code/prose scanning, CJK token calibration, negation/quoted-text immunity, Peak-Escalation Guard, and `0%` severe `deep -> lite` under-routing across the 120-prompt benchmark (`40.2%` average savings on Antigravity Live; `47.8%` on Gemini API).
- **Session Hysteresis, Rules & Spend Guardrails**: Multi-turn tier momentum, priority regex rules, CCR-style category routes (`background`, `think`, `longContext`, `webSearch`, `code`), custom `.mjs` hooks, and daily/monthly USD budget limits.
- **Circuit Breakers & Local HTTP Proxy**: Jittered retry cascades, cross-process single-flight half-open probe leases, advisory file locking, corrupt JSON quarantine, and an optional loopback Gemini gateway (`scripts/router-proxy.mjs` on `127.0.0.1:8787`).

---

## Screenshots

| Overview & General Settings (Dark) | Scoring & Tuning (Dark) |
| :---: | :---: |
| ![Gemini Router Settings Overview (Dark)](docs/screenshots/settings-general-dark.png) | ![Gemini Router Scoring and Tuning (Dark)](docs/screenshots/settings-tuning-dark.png) |

| Live Quota & Circuit Health (Dark) | Usage & Analytics (Light) |
| :---: | :---: |
| ![Gemini Router Quota and Circuit Health (Dark)](docs/screenshots/settings-fallback-dark.png) | ![Gemini Router Usage and Analytics (Light)](docs/screenshots/settings-analytics-light.png) |

| Inline Routing Card (MCP App) |
| :---: |
| ![Gemini Router Inline Routing Card](docs/screenshots/inline-card-dark.png) |

---

## Supported Model Catalogs

### Antigravity Live Catalog (`catalogSource: "antigravity"`, default)

| Model | Display Name | Tier | Thinking Variants (`agy models`) | Quota Group |
| :--- | :--- | :--- | :--- | :--- |
| `gemini-4-hydrogen` | `GEMINI 4 HYDROGEN` | Balanced (`Lite -> Medium`) | `low`, `medium`, `high`, `xhigh` | `gemini` |
| `gemini-4-neon` | `GEMINI 4 NEON` | Frontier | `low`, `medium`, `high`, `xhigh` | `gemini` |
| `gemini-4-carbon` | `GEMINI 4 CARBON` | Deep | `low`, `medium`, `high` | `gemini` |
| `gemini-pro-orchestrator-neon` | `ORCHESTRATOR NEON` | Frontier | `high` | `gemini` |
| `gemini-pro-orchestrator` | `ORCHESTRATOR CARBON` | Deep | `high` | `gemini` |
| `gemini-pro-orchestrator-argon` | `ORCHESTRATOR ARGON` | Balanced | `medium` | `gemini` |
| `claude-sonnet-5-5` | `CLAUDE SONNET 5.5` | Frontier | `low`, `medium`, `high` | `claude_gpt` |
| `claude-opus-5-5` | `CLAUDE OPUS 5.5` | Deep | `low`, `medium`, `high` | `claude_gpt` |

Switch `Catalog Source` to **GEMINI API** or **ALL MODELS** in **Overview & Model** (or `configure_preferences`) to include `GEMINI 3.5 FLASH LITE`, `GEMINI 3.1 FLASH LITE`, and `GEMINI 4 ARGON`. Deprecated `gemini-1.5-*` / `2.0-*` / `2.5-*` IDs automatically substitute to `gemini-4-hydrogen`.

---

## Documentation Hub

Everything is organized inside [`docs/`](docs/README.md):

| Guide | What You'll Find Inside |
| :--- | :--- |
| [**docs/CONCEPTS.md**](docs/CONCEPTS.md) | Plain-English breakdown of every card metric, score axis, quota indicator, hysteresis, and circuit state. |
| [**docs/ARCHITECTURE.md**](docs/ARCHITECTURE.md) | Classifier math, routing pipeline, `@google/genai` Interactions executor, storage locks, and hook lifecycle. |
| [**docs/CONFIGURATION.md**](docs/CONFIGURATION.md) | Inline `@model:` / `@tier:` directives, presets, rules, budgets, MCP tool reference, HTTP proxy & env vars. |
| [**docs/CONTRIBUTING.md**](docs/CONTRIBUTING.md) | Contributor onboarding: source layout, `build.mjs` invariants, CI checks, and PR checklist. |
| [**docs/BENCHMARKS.md**](docs/BENCHMARKS.md) | 120-prompt offline benchmark methodology, confusion matrix, precision/recall, and latency metrics. |
| [**docs/TEST_RESULTS.md**](docs/TEST_RESULTS.md) | Complete breakdown of all 11 Vitest suites (`105/105` passing) and strict Antigravity validation. |

---

## Contributor Quickstart

```text
src/
├── catalog/      # Model specs, aliases, fallback chains & live `agy` / API sync
├── classifier/   # Tokenizer, signal extractors, 4-axis engine & Decisions API
├── router/       # Preferences, overrides, rules, hysteresis, budget, fallback & executor
├── storage/      # Cross-process advisory locks, quarantine recovery & secret redaction
├── hook/         # Slim (<155 KB) PreInvocation / SessionStart entrypoint
├── mcp/          # MCP server & Studio / Inline Card resource handlers
├── proxy/        # Loopback HTTP/SSE Gemini proxy + /healthz & /metrics
└── ui/           # Self-contained Antigravity Studio & Card HTML/CSS/TS
```

```bash
npm install
npm run typecheck   # tsc --noEmit (0 errors)
npm run build       # Bundles scripts/*.mjs and assets/*.html via esbuild
npm test            # 11 Vitest suites (105 tests)
npm run eval        # 120-prompt offline benchmark (95.83% accuracy, p50 = 0.276 ms)
npm run validate    # agy plugin validate .
```

See **[docs/CONTRIBUTING.md](docs/CONTRIBUTING.md)** for full contribution guidelines, bundle invariants, and multi-OS CI rules (`ubuntu-latest` and `windows-latest`).

---

## Disclaimer

Gemini Router is an **independent, unofficial open-source community plugin** built for Google Antigravity users. It is not affiliated with, endorsed by, sponsored by, or officially connected to Google LLC or Google DeepMind. *Google*, *Gemini*, and *Antigravity* are trademarks of Google LLC; any visual theme elements or references are solely used to match the host IDE experience and describe compatibility.

---

## License

[MIT](LICENSE) — Built by [Arsh Pathan](https://github.com/Arsh-Pathan).
