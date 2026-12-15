# Contributing to Gemini Router

Thank you for contributing to **Gemini Router**! This guide covers repository layout, local setup, build invariants, and testing requirements so you can ship changes safely.

---

## 1. Repository Structure

```text
gemini-router/
├── plugin.json                # Antigravity plugin manifest (v2.1.0)
├── hooks.json                 # SessionStart & PreInvocation lifecycle hook wiring
├── mcp_config.json            # Stdio MCP server launcher using ${PLUGIN_ROOT}/${PLUGIN_DATA}
├── build.mjs                  # esbuild bundler for Node scripts & single-file MCP App HTML
├── agents/                    # Agent profiles (gemini-router, router-fast, router-balanced, router-reasoning)
├── skills/                    # Prompt/workflow skills (gemini-router, route-config)
├── rules/                     # Active routing rules injected into Antigravity sessions
├── src/
│   ├── types.ts               # Shared TypeScript interfaces & Zod-aligned domain types
│   ├── catalog/
│   │   ├── models.ts          # Antigravity & Gemini API model specs, aliases, fallback chains
│   │   └── sync.ts            # Live `agy models`, `agy usage`, and `/v1beta/models` sync parsers
│   ├── classifier/
│   │   ├── tokenizer.ts       # Linear CommonMark prose/code scanner & CJK-aware token estimator
│   │   ├── signals.ts         # Hardened 4-axis signal extractors (negation/quote/ReDoS safe)
│   │   ├── engine.ts          # Scoring weights, Peak-Escalation Guard, quota/budget/hysteresis orchestration
│   │   └── decision-api.ts    # Optional Zod-validated `gemini-decision-1` hybrid refinement
│   ├── router/
│   │   ├── index.ts           # Full GeminiRouter class (execution, sync, updater, analytics)
│   │   ├── lightweight.ts     # Zero-SDK LightweightGeminiRouter for slim <200 KB hooks
│   │   ├── preferences.ts     # Zod preference schemas, presets, and legacy v1/v2 migration
│   │   ├── overrides.ts       # Inline @model/@tier/@thinking/@route:auto parser & precedence
│   │   ├── rules.ts           # Declarative regex rules, category routes, sandboxed JS hooks
│   │   ├── hysteresis.ts      # Multi-turn session momentum & dead-zone margin stabilizer
│   │   ├── budget.ts          # Daily/monthly UTC ledger & soft/hard spend enforcement
│   │   ├── circuit-breaker.ts # Closed / Open / Half-Open state & single-flight probe leases
│   │   ├── fallback.ts        # Jittered retries & error-aware cascade executor
│   │   └── executor.ts        # Hardened `@google/genai` Interactions API wrapper
│   ├── storage/
│   │   ├── lock.ts            # Cross-process advisory file locks & stale-PID reaping
│   │   └── store.ts           # Locked persistence, JSON quarantine, and log/preview redaction
│   ├── hook/main.ts           # Hook CLI entrypoint (2 MB stdin cap, 3s timeout, GFM Alert Card)
│   ├── mcp/server.ts          # MCP server & ui:// resource provider
│   ├── proxy/server.ts        # Loopback HTTP/SSE Gemini proxy & Prometheus `/metrics`
│   ├── ui/
│   │   ├── studio/            # Settings & Overview MCP App UI (index.html, styles.css, app.ts)
│   │   └── card/              # Inline classify_prompt MCP App card (index.html, styles.css, card.ts)
│   └── utils/
│       ├── logger.ts          # Stderr structured logger & API key/token redactor
│       ├── security.ts        # Prototype-pollution key guards & safe session/path helpers
│       └── updater.ts         # Semver comparison & GitHub `plugin.json` self-update helper
├── scripts/                   # Committed standalone bundles (mcp-server, router-hook, router-proxy)
├── assets/                    # Committed icons + single-file HTML bundles (router-app, router-card)
├── tests/                     # 11 Vitest suites (105 tests)
├── eval/                      # 120-prompt benchmark dataset & evaluation runner
└── docs/                      # Architecture, concepts, configuration, benchmarks & test reports
```

---

## 2. Local Development Setup

**Prerequisites:** Node.js `>= 22`, npm, and Antigravity CLI (`agy`) for plugin validation.

```bash
git clone https://github.com/Arsh-Pathan/gemini-router.git
cd gemini-router
npm install
```

Run the full verification loop before committing any change:

```bash
npm run typecheck           # TypeScript strict check (`tsc --noEmit`)
npm run build               # Rebuilds all 3 scripts/ + 2 assets/ HTML bundles via esbuild
npm test                    # Runs all 11 Vitest suites (105 tests)
npm run eval                # Runs the 120-prompt offline benchmark (gates: >=90% acc, 0 deep->lite)
agy plugin validate --strict .
```

---

## 3. Build & Architecture Invariants (Important)

CI (`.github/workflows/ci.yml`) runs on both `ubuntu-latest` and `windows-latest` and enforces `git diff --exit-code scripts/ assets/`. Always run **`npm run build`** and commit regenerated bundles whenever you touch `src/`.

Keep these plugin design rules intact:

1. **Zero-install plugin runtime**: `scripts/mcp-server.mjs`, `scripts/router-hook.mjs`, `scripts/router-proxy.mjs`, `assets/router-app.html`, and `assets/router-card.html` must be self-contained (`npm install` is only for development).
2. **Slim hook bundle (`< 200 KB`)**: `src/hook/main.ts` imports `LightweightGeminiRouter`, never `GeminiRouter` or `@google/genai`, keeping `PreInvocation` startup fast.
3. **Antigravity manifest safety**: Keep relative paths inside `hooks.json` (`node ./scripts/router-hook.mjs`), keep `${PLUGIN_ROOT}` / `${PLUGIN_DATA}` inside `mcp_config.json`, and do **not** add repo-root `AGENTS.md` / `GEMINI.md` / `mcp.json` (which conflict with Antigravity plugin packaging).
4. **Uppercase hyphen-free display formatting**: User-facing model/provider labels in cards and UI must stay uppercase without hyphens (e.g., `GEMINI 4 NEON`, `ORCHESTRATOR CARBON`).
5. **No deprecated models as targets**: Never add `gemini-1.5-*`, `gemini-2.0-*`, or `gemini-2.5-*` as active routing targets (`src/router/preferences.ts` enforces substitution to `gemini-4-hydrogen`).
6. **Concurrent storage safety**: Always perform read-modify-write state mutations through `RouterStore` locked methods (`withFileLockSync`).

---

## 4. Submitting a Pull Request

1. Fork & branch from `main`.
2. Add or update unit tests in `tests/` (and eval cases in `eval/dataset.json` if modifying classifier scoring).
3. Run `npm run typecheck && npm run build && npm test && npm run eval`.
4. Confirm `git diff --exit-code scripts/ assets/` after `npm run build` has zero unstaged bundle drift.
5. Run `agy plugin validate --strict .` and confirm `0` findings.
