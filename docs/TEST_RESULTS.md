# Gemini Router — Verification & Test Results (v2.0.0)

All checks below were executed cleanly after final code & remediation edits in `c:\Users\ArshPathan\OneDrive\Attachments\Desktop\Plugin`.

## 1. Static Checks & Production Bundles (`npm run typecheck && npm run build`)

- `tsc --noEmit`: **0 errors**
- `node build.mjs`:
  - `scripts/mcp-server.mjs`: `1248.2 KB` (MCP server + Interactions executor + MCP Apps)
  - `scripts/router-hook.mjs`: `128.1 KB` (slim `LightweightGeminiRouter` hook — 82% smaller than v1.0.0's 708.6 KB)
  - `scripts/router-proxy.mjs`: `774.0 KB` (loopback Gemini HTTP routing proxy & SSE gateway)
  - `assets/router-app.html`: `345.1 KB` (unchanged self-contained Settings & Tuning MCP App UI)
  - `assets/router-card.html`: `308.5 KB` (unchanged self-contained inline routing card UI)

## 2. Automated Test Suite (`npm test` / Vitest v3.2.7)

- **Test Files**: `10 passed (10)`
- **Tests**: `95 passed (95)`, `0` failed, `0` skipped
- **Duration**: `7.59s`

| Test Suite | Tests | Scope Verified |
| :--- | :---: | :--- |
| `tests/classifier.test.ts` | 8 passed | Simple lookups (`lite`), balanced coding (`hydrogen`), frontier/deep proofs & audits (`neon` / `carbon`), Peak-Escalation Guard, 250K-token context scaling, stack traces/code blocks, token estimation, telemetry logging |
| `tests/overrides-and-prefs.test.ts` | 6 passed | Inline directives (`@model:`, `@tier:`, `@thinking:`, `@route:auto`), deprecated model substitution (`gemini-2.5-pro` -> `gemini-4-hydrogen`), override precedence, preference persistence, `freeTierOnly`, `blockedModels`, corrupted config recovery |
| `tests/fallback.test.ts` | 5 passed | Retryable `429` exponential backoff + cascade, non-retryable `quota_exceeded` cascade, circuit breaker open/cooldown/half-open/close lifecycle, open-circuit skipping, `dryRun` + `simulateError` drills |
| `tests/hook.test.ts` | 7 passed | Built `scripts/router-hook.mjs` subprocess execution, strict `PreInvocationHookResult` protojson, `< 200 KB` slim bundle size assertion, `initialNumSteps` turn progression allowing repeated `"continue"`, oversized `> 2 MB` & malformed stdin fail-open `{}` |
| `tests/mcp-server.test.ts` | 5 passed | Real `@modelcontextprotocol/sdk` stdio client against built `scripts/mcp-server.mjs`, tool discovery (`open_router_studio`, `manage_routing_rules`, `configure_budget`, all 7 `app_*` tools), `ui://` resource MIME + script syntax checks, structured `isError: true` on invalid inputs, path traversal rejection in `GEMINI_ROUTER_STUDIO_HTML` |
| `tests/storage-concurrency.test.ts` | 8 passed | 20 concurrent `Promise.all` writes + multi-process spawned worker lock contention (`withFileLockSync`), stale dead-PID lock reaping, corrupt JSON quarantine (`.corrupt.*` backup preserved), v1 -> v2 schema migration, literal `${PLUGIN_DATA}` rejection, API key/Bearer secret redaction in `history.jsonl` and `circuit-state.json`, `NaN` analytics resilience |
| `tests/executor-and-decision-api.test.ts` | 14 passed | Mocked `@google/genai` `interactions.create` asserting `maxRetries: 0` + `AbortSignal` + `timeout`, `interaction.status` `"failed"`/`"incomplete"`/`"empty_response"` rejection, `xhigh -> high` retry reporting `executedThinkingLevel`, `classifyApiError` status/network/quota/`Retry-After`/fail-fast coverage, `decision-api` Zod rejection of `NaN`/out-of-range & recomputed clamped `thinkingLevel` |
| `tests/hysteresis-rules-budget.test.ts` | 14 passed | Multi-turn sticky momentum, short follow-up retention, explicit trivial interrupt reset, `stickyTurns` decay, `sessionTtlMs` expiry, dead-zone score margin hysteresis, priority declarative rules, `categoryRoutes` & lowered `longContextThreshold`, custom `.mjs` router hook + timeout fail-open, ReDoS nested quantifier rejection (`(a+)+$` & `(a+){2,}`), budget soft/hard downgrade, hard block, UTC daily/monthly ledger rollover |
| `tests/proxy.test.ts` | 9 passed | Live loopback proxy + mock Gemini upstream HTTP/SSE server: `/healthz`, `/metrics` (Prometheus & JSON), `:generateContent` URL rewrite + telemetry + budget spend, `:streamGenerateContent` SSE chunk streaming & mid-stream abort telemetry/error accounting, 429 cascade fallback, `/v1beta/interactions`, `413` body cap, `400` invalid JSON & malformed `%ZZ` URL handling, secret redaction |
| `tests/adversarial-and-security.test.ts` | 19 passed | Byte-for-byte Python/YAML indentation preservation under inline directives, backtick/fence directive immunity, prototype pollution (`__proto__`, `toString`, `constructor`) immunity, total-outage `FallbackExhaustedError` circuit + failed telemetry persistence, Studio `"default"` session override matching UUID conversations, all 6 fixed signal regexes, negation/quoted false-positive traps, 100 KB non-ReDoS latency check, CJK density handling, ordered `clampThinkingLevelForModel` (`high -> medium` on 3.1 Lite), `RouterPolicyError` enforcement, cross-call atomic half-open lease single-flight + 401 lease cleanup |

## 3. Offline Classifier Benchmark (`npm run eval`)

- **Accuracy**: **95.83%** (`115 / 120` prompts)
- **Severe Under-Routing (`deep -> lite`)**: **0** (`0.00%`)
- **Latency**: `p50 = 0.298 ms` | `p95 = 1.011 ms` | `p99 = 10.395 ms`
- Full breakdown in [docs/BENCHMARKS.md](BENCHMARKS.md).

## 4. Antigravity Plugin Validation & CI

- **`agy plugin validate --strict .`**: `✔ Validation passed` (`0` findings; `skills 2 · agents 4 · rules 1 · hooks 1 · mcpServers 1 · sidecars 0`).
- **UI Freeze Audit (`git diff -- src/ui assets/logo.svg`)**: **0 lines changed** (visual Studio & Inline Card UI unchanged).
- **CI Pipeline (`.github/workflows/ci.yml`)**: Multi-OS GitHub Actions matrix (`ubuntu-latest`, `windows-latest`, Node `22`) running `typecheck`, `build`, bundle diff verification, `test`, and `eval`.
