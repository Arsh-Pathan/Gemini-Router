# Gemini Router v2.1 Architecture

Gemini Router is a production-hardened Google Antigravity plugin and optional loopback Gemini HTTP gateway that analyzes incoming prompts across four dimensions — while synchronizing live Antigravity model catalogs & account quotas and enforcing multi-turn session momentum, declarative rules, cost budgets, and per-model circuit health.

## 1. Multi-Dimensional Prompt Classifier (`src/classifier/`)

Every prompt is analyzed locally in sub-millisecond median latency (`p50 = 0.298 ms`), with optional hybrid calibration via `gemini-decision-1` (`v1beta` Decisions API):

1. **Structural Prose vs. Code Separation (`tokenizer.ts`)**: A linear-time CommonMark line scanner separates fenced code blocks (```` ``` ````) — including unclosed fences without backtracking — from natural-language instruction prose. Token estimation adapts to script density (CJK/Kana/Hangul/Arabic/Devanagari `~1.6 chars/tok`, code `~3.2 chars/tok`, Latin prose `~4.0 chars/tok`), and Antigravity JSONL transcripts are discounted (`bytes / 8.5`) to avoid inflating context scores with metadata keys.
2. **Hardened Signal Extraction (`signals.ts`)**: Evaluates complexity, reasoning, coding difficulty (including unfenced syntax-density heuristics and 15+ languages), and context pressure while applying 36-char clause-bounded negation windowing, quoted-literal exclusion, and translation/definition dampening.
3. **Preset-Aware Peak-Escalation Guard (`engine.ts`)**: Prevents short-but-hard prompts from being under-routed due to near-zero context tokens, scaling cutoffs relative to active preset aggressiveness (`cost-saver`, `speed-first`, `balanced`, `quality-first`) and custom thresholds. Throws explicit `RouterPolicyError` (`NO_ELIGIBLE_MODEL`, `CONTEXT_WINDOW_EXCEEDED`) instead of violating policy constraints, and estimates Gemini 4 implicit context-cache savings (`>= 4,096` tokens).
4. **Validated Hybrid Calibration (`decision-api.ts`)**: Validates Decisions API JSON strictly with Zod (rejecting `NaN` / out-of-range confidence), enforces allowlist/blocklist/context eligibility, and recomputes + clamps `thinkingLevel` after any model refinement.

## 2. Live Model Catalog & Quota-Aware Routing (`src/catalog/models.ts`, `src/catalog/sync.ts`)

Gemini Router separates the **Antigravity Live Catalog** (default `catalogSource: "antigravity"`) from the **Gemini Developer API Catalog** (`"gemini-api"`, or merged `"all"`):

| Tier | Default Antigravity Model | Antigravity Variants (`agyVariantId`) | Gemini API Model | Context / Max Out | Pricing ($/1M in / out) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `lite` | `gemini-4-hydrogen` | `gemini-4-hydrogen-low` | `gemini-3.5-flash-lite` | 1M / 1M (API Lite: 64K) | \$0.50–\$1.50 / \$3.00–\$7.50 |
| `balanced` | `gemini-4-hydrogen` | `gemini-4-hydrogen-medium` / `high` | `gemini-4-hydrogen` | 1M / 1M | \$1.50 / \$7.50 |
| `frontier` | `gemini-4-neon`, `gemini-pro-orchestrator-neon` | `gemini-4-neon-high` / `xhigh` | `gemini-4-argon`, `gemini-4-neon` | 1M / 1M | \$2.50–\$3.00 / \$12.50–\$15.00 |
| `deep` | `gemini-4-carbon`, `gemini-pro-orchestrator`, `claude-opus-5-5` | `gemini-4-carbon-high`, `claude-opus-5-5-high` | `gemini-4-carbon` | 1M / 1M (Claude: 200K / 64K) | \$4.00–\$5.00 / \$20.00–\$25.00 |

- **Live Model Sync (`agy models` & `/v1beta/models`)**: Deduplicates effort-suffixed variants (`-low`, `-medium`, `-high`, `-xhigh`) into base `ModelSpec` entries and auto-discovers unseen future models into `${PLUGIN_DATA}/models-cache.json` (6h TTL).
- **Live Quota Sync (`agy usage`)**: Tracks provider buckets (`gemini`, `claude_gpt`) in `${PLUGIN_DATA}/usage-cache.json` (5m TTL); when `quotaAwareRouting` is enabled, exhausted (`0%` / `disabled`) providers are automatically skipped during routing and fallback generation.
- **GitHub Self-Updater (`src/utils/updater.ts`)**: Checks `Arsh-Pathan/gemini-router/main/plugin.json` (12h TTL) and can upgrade in-place via `agy plugin install`.

Deprecated model IDs (`gemini-1.5-*`, `gemini-2.0-*`, `gemini-2.5-*`) automatically substitute to `gemini-4-hydrogen` with an inline notice. Ordered `clampThinkingLevelForModel` clamps toward the nearest supported effort level.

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

- **Slim Lifecycle Hook (`src/hook/main.ts` -> `scripts/router-hook.mjs`, 148.5 KB)**: Uses `LightweightGeminiRouter` (zero `@google/genai` SDK dependency) with a 2 MB stdin cap, 3s timeout, `initialNumSteps`-aware debouncing, and `SessionStart` expired-state pruning + optional bounded live sync.
- **MCP Server & Studio UI (`src/mcp/server.ts`, `assets/router-app.html`, `assets/router-card.html`)**: Exposes `open_router_studio`, `classify_prompt`, `route_and_execute`, `set_routing_override`, `configure_preferences`, `get_routing_analytics`, `manage_routing_rules`, `configure_budget`, `sync_models`, `check_for_updates`, and internal `app_*` tools with graceful `SIGINT`/`SIGTERM` shutdown and 15s live UI polling.
- **Local Gemini Routing Proxy (`src/proxy/server.ts` -> `scripts/router-proxy.mjs`)**: Loopback HTTP gateway (`127.0.0.1:8787`) supporting `/v1beta/models/*:generateContent`, `:streamGenerateContent` (true SSE streaming), `/v1beta/interactions`, `/healthz`, and Prometheus/JSON `/metrics` for Antigravity CLI (`GOOGLE_GEMINI_BASE_URL`) and external Gemini SDK clients.
