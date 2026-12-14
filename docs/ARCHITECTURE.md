# Gemini Router Architecture

Gemini Router is a native Google Antigravity plugin that dynamically evaluates incoming prompts across four orthogonal dimensions and routes each task to the optimal Gemini model tier, `thinking_level`, Antigravity subagent, and fallback chain.

## 1. Multi-Dimensional Prompt Classifier

Every prompt is analyzed in `< 5ms` locally (`src/classifier/`), with optional hybrid calibration via `gemini-decision-1` (`v1beta` Decisions API):

1. **Complexity (`0–100`)**: Word/clause density, structured requirement lists, multi-step orchestration, strict invariants, and system-level scope, balanced against damping signals for greetings, short lookups, and simple formatting.
2. **Reasoning (`0–100`)**: Formal mathematical proofs, algorithmic complexity, concurrency/race-condition diagnosis, distributed consensus, security/threat modeling, and root-cause debugging.
3. **Coding Difficulty (`0–100`)**: Code block count and line volume, stack traces, systems/compiler/GPU keywords, database query/index engineering, refactoring, and verification suites.
4. **Context Length (`0–100`)**: Token estimation across prose (`~4.0 chars/token`), code blocks (`~3.2 chars/token`), Antigravity transcript byte size, and attached files, mapped along a non-linear pressure curve up to `1M` tokens.

### Weighted Scoring & Peak-Escalation Guard

```text
weightedScore = Σ(dimensionScore_i * normalizedWeight_i)
```

Short prompts can have low context scores while demanding frontier reasoning (e.g., `"Prove by induction that this lock-free ring buffer cannot deadlock"`). To prevent under-routing:
- When `context < 20`, content-weighted scoring prevents near-zero context length from dragging down pure reasoning or coding scores.
- **Peak-Escalation Guard** automatically promotes prompts with severe single-axis demand (`reasoning >= 78`, `coding >= 74`, or multi-axis `reasoning >= 68 && complexity >= 62`) to `frontier` or `deep`.

## 2. Official Gemini Model Ladder

| Tier | Default Model | Antigravity Tier | Subagent | Thinking Levels | Context / Max Out | Pricing ($/1M in / out) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `lite` | `gemini-3.5-flash-lite` | `flash_lite` | `router-fast` | `minimal`, `low`, `medium`, `high` | 1M / 64K | $0.30 / $2.50 |
| `lite` (fallback) | `gemini-3.1-flash-lite` | `flash_lite` | `router-fast` | `minimal`, `low`, `medium` | 1M / 64K | $0.25 / $1.50 |
| `balanced` | `gemini-4-hydrogen` | `flash` | `router-balanced` | `low`, `medium`, `high`, `xhigh` | 1M / 1M | $1.50 / $7.50 |
| `frontier` (code) | `gemini-4-argon` | `pro` | `router-reasoning` | `low`, `medium`, `high` | 1M / 1M | $2.50 / $12.50 |
| `frontier` (reason) | `gemini-4-neon` | `pro` | `router-reasoning` | `low`, `medium`, `high`, `xhigh` | 1M / 1M | $3.00 / $15.00 |
| `deep` | `gemini-4-carbon` | `pro` | `router-reasoning` | `low`, `medium`, `high` | 1M / 1M | $4.00 / $20.00 |

Deprecated model IDs (`gemini-1.5-*`, `gemini-2.0-*`, `gemini-2.5-*`) are automatically substituted with `gemini-4-hydrogen` with a visible substitution notice.

## 3. Override Precedence

Overrides resolve deterministically in strict order:
1. **Inline Directive**: `@model:<id|alias>`, `@tier:<lite|balanced|frontier|deep>`, `@thinking:<level>`, or `@route:auto` (which bypasses session/global pins for that single turn).
2. **Request Explicit Override**: Parameters passed directly to `classify_prompt` or `route_and_execute`.
3. **Session Override**: Persisted per `conversationId` / `sessionId` in `overrides.json`.
4. **Global Override**: Persisted globally in `overrides.json`.
5. **Dynamic Auto-Routing**: Default multi-axis classifier + preference constraints (`freeTierOnly`, `allowedModels`, `blockedModels`).

## 4. Fallback Cascade & Circuit Breaker

```text
Primary Model ──[Retryable: 429 / 503 / Timeout]──▶ Exponential Backoff Retry
      │                                                       │
      ▼ [Non-Retryable or Retries Exhausted]                  ▼ [Retry Failed]
Record Failure (Circuit Breaker) ◀────────────────────────────┘
      │
      ├──[consecutiveFailures >= threshold]──▶ Circuit OPEN (skip during cooldown)
      │                                              │
      ▼                                              ▼ [cooldown elapsed]
Cascade to Next Eligible Model in Fallback Chain     HALF-OPEN probe on next call
```

## 5. Antigravity Integration Surfaces

- **Lifecycle Hooks (`hooks.json` -> `scripts/router-hook.mjs`)**: Runs on `SessionStart` and `PreInvocation` (`invocationNum === 0`, SHA-256 prompt-debounced per conversation). Emits strict `PreInvocationHookResult` protojson with `systemMessage` guidance and optional `metadata.user_markdown` routing badge.
- **MCP Server (`mcp_config.json` -> `scripts/mcp-server.mjs`)**: Exposes `open_router_studio`, `classify_prompt`, `route_and_execute`, `set_routing_override`, `configure_preferences`, `get_routing_analytics`, plus `visibility: ["app"]` internal tools for the interactive UI.
- **MCP App UI (`assets/router-app.html`, `assets/router-card.html`)**: Uses `@modelcontextprotocol/ext-apps` over `ui://gemini-router/*` (`text/html;profile=mcp-app`) with `aux_pane` and `global` entrypoints, dynamic host theming (`applyDocumentTheme` + `applyHostStyleVariables`), and capability-gated `updateModelContext`.
- **Custom Subagents (`agents/*.md`)**: `router-fast` (`flash_lite`), `router-balanced` (`flash`), `router-reasoning` (`pro`).
- **Skills & Rules**: `/gemini-router`, `/route-config`, and `rules/AGENTS.md`.

## 6. Persistent Storage (`${PLUGIN_DATA}`)

- `config.json`: Zod-validated preferences, presets, weights, thresholds, and fallback chains (atomic temp-file + rename writes).
- `overrides.json`: Global and per-session manual override rules.
- `circuit-state.json`: Per-model circuit breaker counters, timestamps, and cooldown windows.
- `history.jsonl`: Append-only routing telemetry (capped at 1,000 recent entries).
- `hook-state.json`: Per-conversation prompt hash debounce map.
