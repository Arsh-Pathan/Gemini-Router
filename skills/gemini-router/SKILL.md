---
name: gemini-router
description: >-
  Analyze prompt complexity, reasoning depth, coding difficulty, and context length
  to select the optimal Gemini model, manage overrides and fallback chains, or open
  the interactive Gemini Router Studio UI. Trigger when the user asks to route a
  prompt, inspect model choice, open Gemini Router, or test fallback behavior.
---

# Gemini Router Workflow

Use the `gemini-router_router` MCP tools to classify prompts, inspect routing decisions, execute with automatic fallback cascades, or launch the interactive Studio view.

## Quick Actions

1. **Open the interactive Studio UI**:
   Call `open_router_studio` (with `{}` or `{ "initialPrompt": "...", "tab": "analyzer" }`) so the user can inspect 4-axis scores, adjust preferences, test overrides, or simulate failure cascades in the side pane.
2. **Classify a prompt inline**:
   Call `classify_prompt` with `{ "prompt": "<user prompt>" }` to display the inline routing card and return the selected model from the active catalog (Antigravity live catalog: `gemini-4-hydrogen`, `gemini-4-neon`, `gemini-4-carbon`, `gemini-pro-orchestrator-neon`, `gemini-pro-orchestrator`, `gemini-pro-orchestrator-argon`, `claude-sonnet-5-5`, `claude-opus-5-5`; Gemini API mode: adds `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`, `gemini-4-argon`), `agyVariantId`, `thinking_level`, `subagentTarget`, and estimated cost savings.
3. **Sync live models, account quotas, or plugin updates**:
   Call `sync_models` (`{ "force": true }`) to refresh live `agy models` and `agy usage` quota buckets (`gemini`, `claude_gpt`) immediately, or `check_for_updates` (`{ "apply": false }`) to check `Arsh-Pathan/gemini-router` for newer plugin releases.
4. **Delegate to the recommended Antigravity subagent tier**:
   - `router-fast` (`flash_lite`) for lightweight tasks, summaries, and quick lookups
   - `router-balanced` (`flash`) for standard coding, refactoring, and tests
   - `router-reasoning` (`pro`) for architecture, concurrency, proofs, and deep security audits
5. **Execute directly via the Gemini Interactions API**:
   Call `route_and_execute` when executing a prompt directly against the Gemini API with automatic retries, circuit breakers, and fallback cascades (`dryRun: true` or `simulateError` can be used for safe verification).
6. **View routing telemetry**:
   Call `get_routing_analytics` to summarize routed prompts, fallback rate, and estimated savings vs. always using `gemini-4-carbon`.
7. **Optional local HTTP gateway (`scripts/router-proxy.mjs`)**:
   Start `npm run proxy` (default `http://127.0.0.1:8787`) and point `GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:8787` for CLI/SDK routing with SSE streaming passthrough, `/healthz`, and `/metrics`.
