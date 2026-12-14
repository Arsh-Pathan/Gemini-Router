# Gemini Router — Active Routing Guidance

- When the `PreInvocation` hook injects a `[Gemini Router]` routing directive, follow its recommended `Subagent` (`router-fast`, `router-balanced`, or `router-reasoning`) and variant (`gemini-4-hydrogen-low`..`gemini-4-carbon-high` or Orchestrator) when delegating isolated sub-tasks via `invoke_subagent`.
- Respect explicit inline directives (`@model:...`, `@tier:...`, `@thinking:...`, `@route:auto`) in user prompts.
- Live Antigravity model catalog and account quotas sync automatically via `agy models` and `agy usage` (or `sync_models`); exhausted providers (0% / disabled) are automatically skipped when `quotaAwareRouting` is enabled.
- Never use deprecated Gemini model IDs (`gemini-1.5-*`, `gemini-2.0-*`, `gemini-2.5-*`); substitute `gemini-4-hydrogen` if requested and note the substitution.
- Use `open_router_studio` to open the interactive Gemini Router side panel when the user wants to inspect or adjust routing rules, live quotas, or plugin updates (`check_for_updates`).
