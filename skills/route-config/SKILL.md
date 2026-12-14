---
name: route-config
description: >-
  Configure Gemini Router preferences, presets (balanced, cost-saver, quality-first,
  speed-first), scoring weights, tier thresholds, free-tier constraints, and manual
  model or tier overrides. Use when the user asks to pin a model, clear an override,
  change routing aggressiveness, or toggle auto-routing hooks.
---

# Route Configuration & Overrides

## Inline Prompt Directives

Users can override routing on a single prompt using inline prefixes or tokens:
- `@model:carbon`, `@model:neon`, `@model:argon`, `@model:hydrogen`, `@model:flash-lite`
- `@tier:lite`, `@tier:balanced`, `@tier:frontier`, `@tier:deep`
- `@thinking:minimal|low|medium|high|xhigh`
- `@route:auto` (bypasses any active session/global override for that turn)

## Persistent Preferences & Overrides

- **Pin or clear an override**: Call `set_routing_override` with `scope: "global"` or `"session"`, plus `model`, `tier`, `thinkingLevel`, optional `expiresAt`, or `clear: true`.
- **Switch preset, catalog source, or sync options**: Call `configure_preferences` with `preset` (`"balanced"`, `"cost-saver"`, `"quality-first"`, `"speed-first"`, `"custom"`), `catalogSource` (`"antigravity"`, `"gemini-api"`, `"all"`), `autoSyncModels`, `quotaAwareRouting`, `lowQuotaThresholdPercent`, `autoCheckUpdates`, `weights`, `thresholds`, `freeTierOnly`, `hookAutoInject`, `showRoutingBadge`, `longContextThreshold`, `redactPromptPreviews`, or `classifierMode` (`"local"` or `"hybrid"`).
- **Sync live catalog / check updates**: Call `sync_models` or `check_for_updates` anytime to refresh `agy models`, `agy usage` quotas, and GitHub release checks.
- **Declarative rules & CCR-style category routes**: Call `manage_routing_rules` (`list`, `upsert`, `delete`, `set_category_routes` for `default`, `background`, `think`, `longContext`, `webSearch`, `code`).
- **Budget & spend caps**: Call `configure_budget` to set daily/monthly USD caps, `softLimitRatio`, and `hardAction` (`"downgrade"` vs `"block"`).
- **Open visual configurator**: Call `open_router_studio` with `{ "tab": "preferences" }`.
