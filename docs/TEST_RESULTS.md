# Gemini Router — Verification & Test Results (v2.2.1)

All checks below were executed cleanly after final v2.2.1 edits in `c:\Users\ArshPathan\OneDrive\Attachments\Desktop\Plugin`.

## 1. Static Checks & Production Bundles (`npm run typecheck && npm run build`)

- `tsc --noEmit`: **0 errors**
- `node build.mjs`:
  - `scripts/mcp-server.mjs`: `1278.2 KB` (MCP server + Interactions executor + Live Catalog/Quota Sync + Updater + MCP Apps)
  - `scripts/router-hook.mjs`: `154.6 KB` (slim `LightweightGeminiRouter` hook + bounded 64 KB transcript tail reader — zero `@google/genai` SDK dependency)
  - `scripts/router-proxy.mjs`: `800.6 KB` (loopback Gemini HTTP routing proxy & SSE gateway)
  - `assets/router-app.html`: `391.8 KB` (Material 3 Antigravity-themed Overview & Settings Studio with live quota, tier stack & sync bar)
  - `assets/router-card.html`: `311.4 KB` (Material 3 self-contained inline routing card UI)

## 2. Automated Test Suite (`npm test` / Vitest v3.2.7)

- **Test Files**: `11 passed (11)`
- **Tests**: `110 passed (110)`, `0` failed, `0` skipped
- **Duration**: `12.18s`

| Test Suite | Tests | Scope Verified |
| :--- | :---: | :--- |
| `tests/classifier.test.ts` | 11 passed | Default Antigravity `lite` routing (`gemini-4-hydrogen-low`), `gemini-api` `lite` routing (`gemini-3.5-flash-lite`), `balanced`/`frontier`/`deep` escalation, Peak-Escalation Guard, 250K-token context scaling, passive transcript dampening, deictic/continuation context inheritance, explicit full-conversation synthesis, stack traces/code blocks, token estimation, telemetry logging |
| `tests/live-sync-and-updater.test.ts` | 9 passed | `agy models` 20-variant -> 8-model deduplication + unseen future model discovery, `agy usage` percentage/disabled parsing, automatic quota-aware skipping of exhausted `claude_gpt` bucket, `/v1beta/models` deprecated/embedding filtering, merged `all` sync, semver & GitHub `plugin.json` update checks, v1 legacy `allowedModels` & fallback migration |
| `tests/overrides-and-prefs.test.ts` | 6 passed | Inline directives (`@model:`, `@tier:`, `@thinking:`, `@route:auto`), deprecated model substitution (`gemini-2.5-pro` -> `gemini-4-hydrogen`), override precedence, preference persistence, `freeTierOnly`, `blockedModels`, corrupted config recovery |
| `tests/fallback.test.ts` | 5 passed | Retryable `429` exponential backoff + cascade, non-retryable `quota_exceeded` cascade, circuit breaker open/cooldown/half-open/close lifecycle, open-circuit skipping, `dryRun` + `simulateError` drills |
| `tests/hook.test.ts` | 9 passed | Built `scripts/router-hook.mjs` subprocess execution, GFM Alert Card badge (`> [!TIP]`/`> [!NOTE]`/`> [!WARNING]`, 10-segment score meter, axis strip, settings link) & `compact` style toggle, `< 200 KB` slim bundle assertion, `initialNumSteps` turn progression, 4.8 MB bounded transcript tail live token & deictic inheritance check, oversized `> 2 MB` & malformed stdin fail-open `{}` |
| `tests/mcp-server.test.ts` | 5 passed | Real `@modelcontextprotocol/sdk` stdio client against built `scripts/mcp-server.mjs`, tool discovery (`open_router_studio`, `sync_models`, `check_for_updates`, `manage_routing_rules`, `configure_budget`, `app_*` tools), `ui://` resource MIME + script syntax + dynamic catalog + Overview analytics & `sel-badge-style` checks, structured `isError: true` on invalid inputs, path traversal rejection in `GEMINI_ROUTER_STUDIO_HTML` |
| `tests/storage-concurrency.test.ts` | 8 passed | 20 concurrent `Promise.all` writes + multi-process spawned worker lock contention (`withFileLockSync`), stale dead-PID lock reaping, corrupt JSON quarantine, v1 -> v2 schema migration, literal `${PLUGIN_DATA}` rejection, API key/Bearer secret redaction, `NaN` analytics resilience |
| `tests/executor-and-decision-api.test.ts` | 14 passed | Mocked `@google/genai` `interactions.create` asserting `maxRetries: 0` + `AbortSignal` + `timeout`, `interaction.status` verification, `xhigh -> high` retry reporting, `classifyApiError` coverage, `decision-api` Zod validation & recomputed `thinkingLevel` |
| `tests/hysteresis-rules-budget.test.ts` | 15 passed | Multi-turn sticky momentum, short follow-up retention, explicit trivial interrupt reset, `stickyTurns` decay, `sessionTtlMs` expiry, downward-only dead-zone score margin hysteresis (never holding back upward escalation), priority declarative rules, `categoryRoutes` & `longContextThreshold`, custom `.mjs` router hook + timeout fail-open, ReDoS nested quantifier rejection, budget soft/hard downgrade, hard block, UTC daily/monthly rollover |
| `tests/proxy.test.ts` | 9 passed | Live loopback proxy + mock Gemini upstream HTTP/SSE server: `/healthz`, `/metrics` (Prometheus & JSON), `:generateContent`, `:streamGenerateContent` SSE chunk streaming & mid-stream abort telemetry/error accounting, 429 cascade fallback, `/v1beta/interactions`, `413` body cap, `400` invalid JSON & malformed `%ZZ` URL handling, secret redaction |
| `tests/adversarial-and-security.test.ts` | 19 passed | Byte-for-byte Python/YAML indentation preservation under inline directives, backtick/fence directive immunity, prototype pollution immunity, total-outage `FallbackExhaustedError` circuit + failed telemetry persistence, Studio `"default"` session override matching UUID conversations, signal regexes, negation/quoted false-positive traps, 100 KB non-ReDoS latency check, CJK density handling, ordered `clampThinkingLevelForModel`, `RouterPolicyError` enforcement, atomic half-open lease single-flight + 401 lease cleanup |

## 3. Offline Classifier Benchmark (`npm run eval`)

- **Accuracy**: **95.83%** (`115 / 120` prompts)
- **Severe Under-Routing (`deep -> lite`)**: **0** (`0.00%`)
- **Latency**: `p50 = 0.191 ms` | `p95 = 0.847 ms` | `p99 = 9.585 ms`
- Full breakdown in [docs/BENCHMARKS.md](BENCHMARKS.md).

## 4. Antigravity Plugin Validation & CI

- **`agy plugin validate --strict .`**: `✔ Validation passed` (`0` findings; `skills 2 · agents 4 · rules 1 · hooks 1 · mcpServers 1 · sidecars 0`).
- **CI Pipeline (`.github/workflows/ci.yml`)**: Multi-OS GitHub Actions matrix (`ubuntu-latest`, `windows-latest`, Node `22`) running `typecheck`, `build`, bundle diff verification, `test`, and `eval`.
