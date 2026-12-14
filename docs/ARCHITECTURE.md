# Gemini Router v2.0 Architecture

Gemini Router is a production-hardened Google Antigravity plugin and optional loopback Gemini HTTP gateway that analyzes incoming prompts across four dimensions — while accounting for multi-turn session momentum, declarative rules, cost budgets, and per-model circuit health.

## 1. Multi-Dimensional Prompt Classifier (`src/classifier/`)

Every prompt is analyzed locally in sub-millisecond median latency (`p50 = 0.298 ms`), with optional hybrid calibration via `gemini-decision-1` (`v1beta` Decisions API):

1. **Structural Prose vs. Code Separation (`tokenizer.ts`)**: A linear-time CommonMark line scanner separates fenced code blocks (```` ``` ````) — including unclosed fences without backtracking — from natural-language instruction prose. Token estimation adapts to script density (CJK/Kana/Hangul/Arabic/Devanagari `~1.6 chars/tok`, code `~3.2 chars/tok`, Latin prose `~4.0 chars/tok`), and Antigravity JSONL transcripts are discounted (`bytes / 8.5`) to avoid inflating context scores with metadata keys.
2. **Hardened Signal Extraction (`signals.ts`)**: Evaluates complexity, reasoning, coding difficulty (including unfenced syntax-density heuristics and 15+ languages), and context pressure while applying 36-char clause-bounded negation windowing, quoted-literal exclusion, and translation/definition dampening.
3. **Preset-Aware Peak-Escalation Guard (`engine.ts`)**: Prevents short-but-hard prompts from being under-routed due to near-zero context tokens, scaling cutoffs relative to active preset aggressiveness (`cost-saver`, `speed-first`, `balanced`, `quality-first`) and custom thresholds. Throws explicit `RouterPolicyError` (`NO_ELIGIBLE_MODEL`, `CONTEXT_WINDOW_EXCEEDED`) instead of violating policy constraints, and estimates Gemini 4 implicit context-cache savings (`>= 4,096` tokens).
4. **Validated Hybrid Calibration (`decision-api.ts`)**: Validates Decisions API JSON strictly with Zod (rejecting `NaN` / out-of-range confidence), enforces allowlist/blocklist/context eligibility, and recomputes + clamps `thinkingLevel` after any model refinement.

## 2. Official Gemini Model Ladder

| Tier | Default Model | Antigravity Tier | Subagent | Thinking Levels | Context / Max Out | Pricing ($/1M in / out) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `lite` | `gemini-3.5-flash-lite` | `flash_lite` | `router-fast` | `minimal`, `low`, `medium`, `high` | 1M / 64K | $0.30 / $2.50 |
| `lite` (fallback) | `gemini-3.1-flash-lite` | `flash_lite` | `router-fast` | `minimal`, `low`, `medium` | 1M / 64K | $0.25 / $1.50 |
| `balanced` | `gemini-4-hydrogen` | `flash` | `router-balanced` | `low`, `medium`, `high`, `xhigh` | 1M / 1M | $1.50 / $7.50 |
| `frontier` (code) | `gemini-4-argon` | `pro` | `router-reasoning` | `low`, `medium`, `high` | 1M / 1M | $2.50 / $12.50 |
| `frontier` (reason) | `gemini-4-neon` | `pro` | `router-reasoning` | `low`, `medium`, `high`, `xhigh` | 1M / 1M | $3.00 / $15.00 |
| `deep` | `gemini-4-carbon` | `pro` | `router-reasoning` | `low`, `medium`, `high` | 1M / 1M | $4.00 / $20.00 |

Deprecated model IDs (`gemini-1.5-*`, `gemini-2.0-*`, `gemini-2.5-*`) automatically substitute to `gemini-4-hydrogen` with an inline notice. Ordered `clampThinkingLevelForModel` clamps toward the nearest supported effort level (e.g., `high` -> `medium` on `gemini-3.1-flash-lite`).

## 3. Routing Pipeline: Overrides, Rules, Hysteresis & Budgets

```text
Prompt + Context
  │
  ├──▶ 1. Linear Inline Directive Parser (@model / @tier / @thinking / @route:auto)
  │        └─ Ignores code fences & inline backticks; preserves Python/YAML indentation byte-for-byte
  ├──▶ 2. Override Precedence: inline > request > session (incl. Studio "default") > global
  ├──▶ 3. Budget Guardrail (auto mode): soft_downgrade (>= softLimitRatio) | hard_downgrade | block
  ├──▶ 4. Rules & Categories: optional custom JS hook (500ms timeout) > priority rules > categoryRoutes
  ├──▶ 5. Session Hysteresis: dead-zone scoreMargin + stickyTurns short follow-up retention
  └──▶ 6. Eligible Model Selection + Thinking Effort + Fallback Chain
```

## 4. Executor, Fallback Cascade & Single-Flight Circuit Breakers

- **Hardened Interactions Executor (`executor.ts`)**: Caches `GoogleGenAI` instances per key, enforces `maxRetries: 0` at the SDK layer (so router retry budgets are exact), bounds calls with `AbortController` + timeout, checks `interaction.status === "completed"` and non-empty outputs, retries `xhigh -> high` on unsupported invalid-argument errors while reporting `executedThinkingLevel`, and scrubs all secrets from error messages.
- **Granular Error Classification**: Fails fast without cascading or tripping circuits on `401/403` (`auth_error`) and `400` (`invalid_request`); cascades immediately on `quota_exceeded`; restricts `context_overflow` cascades strictly to larger context windows; retries transient `429`/`5xx`/network errors with full-jitter backoff + `Retry-After` honoring.
- **Single-Flight Half-Open Leases (`circuit-breaker.ts`, `fallback.ts`)**: Persists `halfOpenProbeUntil` leases atomically prior to probing so concurrent processes do not stampede a recovering model; always releases the lease cleanly on non-tripping failures and persists tripped states even when all candidates exhaust (`FallbackExhaustedError`).

## 5. Concurrent Storage & Security (`src/storage/`, `src/utils/`)

- **Advisory File Locking (`lock.ts`)**: Exclusive `O_CREAT | O_EXCL` `.lock` files with PID/timestamp metadata, `Atomics.wait` jittered backoff, stale-lock verification/reaping, Windows `EPERM`/`EBUSY` rename retries, and orphan `.tmp` cleanup.
- **Schema Migration & Quarantine (`store.ts`)**: Migrates v1 configs to `schemaVersion: 2`; quarantines corrupt JSON files to `*.corrupt.<ts>` rather than wiping user settings; trims `history.jsonl` cleanly under lock once > 512 KB; enforces strict `0o700` dir / `0o600` file modes on POSIX.
- **Secret Scrubbing & Prototype Safety (`logger.ts`, `security.ts`)**: Scrubs Google API keys (`AIza...`), bearer tokens, `?key=` params, and credential assignments from logs, telemetry previews, and circuit errors; blocks `__proto__`/`constructor`/`toString` injection and unexpanded `${PLUGIN_DATA}` literals.

## 6. Antigravity Surfaces & Loopback HTTP Proxy

- **Slim Lifecycle Hook (`src/hook/main.ts` -> `scripts/router-hook.mjs`, 128.1 KB)**: Uses `LightweightGeminiRouter` (zero `@google/genai` SDK dependency) with a 2 MB stdin cap, 3s timeout, `initialNumSteps`-aware debouncing, and `SessionStart` expired-state pruning.
- **MCP Server & Studio UI (`src/mcp/server.ts`, `assets/router-app.html`, `assets/router-card.html`)**: Exposes `open_router_studio`, `classify_prompt`, `route_and_execute`, `set_routing_override`, `configure_preferences`, `get_routing_analytics`, `manage_routing_rules`, `configure_budget`, and internal `app_*` tools with graceful `SIGINT`/`SIGTERM` shutdown.
- **Local Gemini Routing Proxy (`src/proxy/server.ts` -> `scripts/router-proxy.mjs`)**: Loopback HTTP gateway (`127.0.0.1:8787`) supporting `/v1beta/models/*:generateContent`, `:streamGenerateContent` (true SSE streaming), `/v1beta/interactions`, `/healthz`, and Prometheus/JSON `/metrics` for Antigravity CLI (`GOOGLE_GEMINI_BASE_URL`) and external Gemini SDK clients.
