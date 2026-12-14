# Gemini Router — Active Routing Guidance

- When the `PreInvocation` hook injects a `[Gemini Router]` routing directive, follow its recommended `Subagent` (`router-fast`, `router-balanced`, or `router-reasoning`) when delegating isolated sub-tasks via `invoke_subagent`.
- Respect explicit inline directives (`@model:...`, `@tier:...`, `@thinking:...`, `@route:auto`) in user prompts.
- Never use deprecated Gemini model IDs (`gemini-1.5-*`, `gemini-2.0-*`, `gemini-2.5-*`); substitute `gemini-4-hydrogen` if requested and note the substitution.
- Use `open_router_studio` to open the interactive Gemini Router side panel when the user wants to inspect or adjust routing rules visually.
