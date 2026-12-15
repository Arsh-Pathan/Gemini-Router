import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool,
} from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  formatProviderName,
  resolveModelIdentifier,
} from "../catalog/models.js";
import { RouterPolicyError } from "../classifier/engine.js";
import { RouterBudgetExceededError } from "../router/budget.js";
import { FallbackExhaustedError } from "../router/fallback.js";
import { GeminiRouter } from "../router/index.js";
import {
  AppPreferencesPatchSchema,
  DeclarativeRuleSchema,
} from "../router/preferences.js";
import type {
  DeclarativeRule,
  GeminiModelId,
  RouteCategory,
  SimulatedErrorType,
} from "../types.js";
import { log, redactSecrets } from "../utils/logger.js";
import { escapeHtml, rejectUnexpandedEnvPath } from "../utils/security.js";

const STUDIO_URI = "ui://gemini-router/studio.html";
const CARD_URI = "ui://gemini-router/card.html";
const SERVER_VERSION = "2.1.0";

const MAX_PROMPT_CHARS = 200_000;
const MAX_SYSTEM_INSTRUCTION_CHARS = 50_000;
const MAX_SESSION_ID_CHARS = 128;
const MAX_REASON_CHARS = 500;

function parseDataDirArg(argv: string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg) continue;
    if (arg === "--data-dir" && argv[i + 1]) {
      return rejectUnexpandedEnvPath(argv[i + 1]);
    }
    if (arg.startsWith("--data-dir=")) {
      return rejectUnexpandedEnvPath(arg.slice("--data-dir=".length));
    }
  }
  return undefined;
}

function resolvePluginRoot(): string {
  const envRoot = rejectUnexpandedEnvPath(process.env.PLUGIN_ROOT);
  if (envRoot) {
    return path.resolve(envRoot);
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "..");
}

function isPathInsideDir(targetPath: string, baseDir: string): boolean {
  let resolvedBase = path.resolve(baseDir);
  let resolvedTarget = path.resolve(targetPath);
  try {
    resolvedBase = fs.realpathSync(resolvedBase);
    if (fs.existsSync(resolvedTarget)) {
      resolvedTarget = fs.realpathSync(resolvedTarget);
    }
  } catch {
    return false;
  }
  const rel = path.relative(resolvedBase, resolvedTarget);
  return (
    rel !== "" &&
    rel !== ".." &&
    !rel.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(rel)
  );
}

function readUiAsset(
  pluginRoot: string,
  filename: string,
  envOverrideVar: string,
  fallbackTitle: string
): string {
  const assetsDir = path.resolve(pluginRoot, "assets");
  const defaultPath = path.resolve(assetsDir, path.basename(filename));
  const rawOverride = rejectUnexpandedEnvPath(process.env[envOverrideVar]);

  let candidate = defaultPath;
  if (rawOverride) {
    const resolvedOverride = path.resolve(rawOverride);
    if (
      process.env.GEMINI_ROUTER_ALLOW_EXTERNAL_UI === "1" ||
      isPathInsideDir(resolvedOverride, assetsDir)
    ) {
      candidate = resolvedOverride;
    } else {
      log("warn", "mcp_ui_asset_override_rejected", {
        envVar: envOverrideVar,
        reason: "outside_assets_dir",
      });
    }
  }

  if (fs.existsSync(candidate)) {
    return fs.readFileSync(candidate, "utf8");
  }

  const safeTitle = escapeHtml(fallbackTitle);
  const safePath = escapeHtml(candidate);
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="color-scheme" content="light dark"><title>${safeTitle}</title></head>
<body style="font-family:system-ui,sans-serif;padding:20px;">
<h2>${safeTitle}</h2>
<p>Asset not found at <code>${safePath}</code>. Run <code>npm run build</code> to generate bundled MCP App HTML.</p>
</body>
</html>`;
}

function formatClassificationText(
  res: Awaited<ReturnType<GeminiRouter["classify"]>>
): string {
  const variantLine = res.agyVariantId ? ` (${res.agyVariantId})` : "";
  const lines = [
    `GEMINI ROUTER CLASSIFICATION`,
    `----------------------------`,
    `Selected Model : ${res.selectedModelDisplay} (${res.selectedModel})${variantLine}`,
    `Routing Tier   : ${res.tier.toUpperCase()} (Antigravity tier: ${formatProviderName(res.antigravityTier)}, subagent: ${formatProviderName(res.subagentTarget)})`,
    `Thinking Effort: ${res.thinkingLevel.toUpperCase()}`,
    `Confidence     : ${Math.round(res.confidence * 100)}% (${res.classifierUsed})`,
    `Override       : ${res.overrideApplied ? `Yes (${res.overrideSource.toUpperCase()})` : "No (AUTO)"}`,
    `Weighted Score : ${res.weightedScore}/100`,
    `Dimensions     : Complexity=${res.dimensions.complexity}, Reasoning=${res.dimensions.reasoning}, Coding=${res.dimensions.coding}, Context=${res.dimensions.context}`,
    `Context Tokens : ~${res.totalContextTokens.toLocaleString()}`,
    `Fallback Chain : ${res.fallbackChain.length > 0 ? res.fallbackChain.map((id) => formatProviderName(id)).join(" -> ") : "DISABLED"}`,
    `Est. Cost      : $${res.costEstimate.selectedModelCostUsd.toFixed(6)} vs $${res.costEstimate.baselineCarbonCostUsd.toFixed(6)} GEMINI 4 CARBON (${res.costEstimate.savingsPercent}% savings)`,
    `Rationale      : ${res.rationale}`,
  ];
  if (res.quotaStatusNote) {
    lines.push(`Account Quota  : ${res.quotaStatusNote}`);
  }
  if (res.matchedRuleId) {
    lines.push(`Matched Rule   : ${res.matchedRuleId}`);
  }
  if (res.hysteresisApplied) {
    lines.push(`Hysteresis     : Session momentum retained tier`);
  }
  if (res.budgetAction && res.budgetAction !== "none") {
    lines.push(`Budget Policy  : ${res.budgetAction}`);
  }
  if (res.warnings && res.warnings.length > 0) {
    lines.push(`Warnings       : ${res.warnings.join(" | ")}`);
  }
  if (res.substitutionNotice) {
    lines.push(`Notice         : ${res.substitutionNotice}`);
  }
  return lines.join("\n");
}

function buildStudioStatePayload(router: GeminiRouter) {
  const prefs = router.getPreferences();
  const activeCatalog = router.getActiveCatalog(prefs);
  const modelCache = router.getModelCache();
  return {
    version: SERVER_VERSION,
    catalog: Object.values(activeCatalog),
    catalogMeta: {
      source: prefs.catalogSource ?? "antigravity",
      fetchedAt: modelCache?.fetchedAt ?? null,
      count: Object.keys(activeCatalog).length,
    },
    usage: router.getUsageSnapshot(),
    updateStatus: router.getCachedUpdateStatus(),
    preferences: prefs,
    overrides: router.getOverrides(),
    circuits: router.getEffectiveCircuitStore(),
    analytics: router.getAnalytics(25),
    budgetStatus: router.getBudgetStatus(),
    hasApiKey: Boolean(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY),
  };
}

function resolveModelArrayInput(
  values: string[],
  router: GeminiRouter
): GeminiModelId[] {
  const activeCatalog = router.getActiveCatalog();
  const supported = Object.keys(activeCatalog);
  const out: GeminiModelId[] = [];
  for (const val of values) {
    const resolved = resolveModelIdentifier(val, activeCatalog);
    if (!resolved.modelId) {
      throw new Error(
        `Unknown Gemini model identifier "${val}". Supported models: ${supported.join(", ")}`
      );
    }
    if (!out.includes(resolved.modelId)) {
      out.push(resolved.modelId);
    }
  }
  return out;
}

function formatToolError(err: unknown) {
  let code = "ROUTER_ERROR";
  if (err instanceof RouterBudgetExceededError) {
    code = err.code;
  } else if (err instanceof RouterPolicyError) {
    code = err.code;
  } else if (err instanceof FallbackExhaustedError) {
    code = "FALLBACK_EXHAUSTED";
  }

  const rawMsg = err instanceof Error ? err.message : String(err);
  const safeMsg = redactSecrets(rawMsg);
  log("warn", "mcp_tool_error", { code, error: safeMsg });
  return {
    isError: true,
    content: [{ type: "text" as const, text: `[${code}] ${safeMsg}` }],
  };
}

export function createGeminiRouterServer(options?: {
  dataDir?: string;
  pluginRoot?: string;
}): { server: McpServer; router: GeminiRouter } {
  const router = new GeminiRouter({ dataDir: options?.dataDir });
  const pluginRoot = options?.pluginRoot ?? resolvePluginRoot();

  const server = new McpServer({
    name: "gemini-router",
    version: SERVER_VERSION,
  });

  // 1. Register ui:// MCP App HTML resources
  registerAppResource(
    server,
    "Gemini Router Studio",
    STUDIO_URI,
    {
      description:
        "Interactive Gemini Router control room for prompt analysis, model overrides, preferences, fallback health, and telemetry.",
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    },
    async () => ({
      contents: [
        {
          uri: STUDIO_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: readUiAsset(
            pluginRoot,
            "router-app.html",
            "GEMINI_ROUTER_STUDIO_HTML",
            "Gemini Router Studio"
          ),
          _meta: {
            ui: {
              prefersBorder: false,
            },
          },
        },
      ],
    })
  );

  registerAppResource(
    server,
    "Gemini Router Inline Card",
    CARD_URI,
    {
      description:
        "Compact inline routing breakdown card rendered directly inside conversation turns.",
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    },
    async () => ({
      contents: [
        {
          uri: CARD_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: readUiAsset(
            pluginRoot,
            "router-card.html",
            "GEMINI_ROUTER_CARD_HTML",
            "Gemini Router Card"
          ),
          _meta: {
            ui: {
              prefersBorder: false,
            },
          },
        },
      ],
    })
  );

  // 2. Side-panel & Full-page Studio entrypoint tool
  registerAppTool(
    server,
    "open_router_studio",
    {
      title: "Gemini Router Studio",
      description:
        "Open the interactive Gemini Router control room to test prompts, configure routing weights and presets, manage overrides, inspect fallback health, and view cost-savings analytics.",
      inputSchema: {
        initialPrompt: z.string().max(MAX_PROMPT_CHARS).optional(),
        tab: z
          .enum(["analyzer", "preferences", "fallback", "analytics"])
          .optional(),
      },
      _meta: {
        ui: { resourceUri: STUDIO_URI },
        "com.google.antigravity/ui": {
          entrypoints: [
            { type: "aux_pane", title: "Gemini Router" },
            { type: "global", title: "Gemini Router" },
          ],
        },
      },
    },
    async (args) => {
      try {
        const state = buildStudioStatePayload(router);
        const initialClassification = args?.initialPrompt
          ? await router.classify(
              { prompt: args.initialPrompt },
              { recordTelemetry: false, source: "ui" }
            )
          : null;

        const structured = {
          ...state,
          initialTab: args?.tab ?? "analyzer",
          initialClassification,
        };

        const globalOverrideLabel =
          state.overrides.global?.model ?? state.overrides.global?.tier;
        const summary = [
          `GEMINI ROUTER STUDIO READY`,
          `Active Preset: ${formatProviderName(state.preferences.preset)} | Free-Tier Only: ${state.preferences.freeTierOnly ? "Yes" : "No"}`,
          `Global Override: ${globalOverrideLabel ? formatProviderName(globalOverrideLabel) : "AUTO"}`,
          `Total Prompts Routed: ${state.analytics.totalRouted} | Avg Est. Savings: ${state.analytics.averageSavingsPercent}%`,
        ].join("\n");

        return {
          content: [{ type: "text", text: summary }],
          structuredContent: structured,
        };
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 3. Prompt classification tool with inline routing card UI
  registerAppTool(
    server,
    "classify_prompt",
    {
      title: "Classify & Route Prompt",
      description:
        "Analyze a prompt across complexity, reasoning, coding difficulty, and context length to select the optimal Gemini model, thinking level, subagent target, and fallback chain.",
      inputSchema: {
        prompt: z.string().min(1).max(MAX_PROMPT_CHARS),
        contextTokens: z.number().int().nonnegative().max(10_000_000).optional(),
        attachedFiles: z.number().int().nonnegative().max(1000).optional(),
        sessionId: z.string().max(MAX_SESSION_ID_CHARS).optional(),
        overrideModel: z.string().max(64).optional(),
        overrideTier: z.string().max(32).optional(),
        thinkingLevel: z
          .enum(["minimal", "low", "medium", "high", "xhigh"])
          .optional(),
        recordTelemetry: z.boolean().optional(),
      },
      _meta: {
        ui: { resourceUri: CARD_URI },
      },
    },
    async (args) => {
      try {
        const result = await router.classify(
          {
            prompt: args.prompt,
            contextTokens: args.contextTokens,
            attachedFiles: args.attachedFiles,
            sessionId: args.sessionId,
            explicitOverride:
              args.overrideModel || args.overrideTier || args.thinkingLevel
                ? {
                    model: args.overrideModel,
                    tier: args.overrideTier,
                    thinkingLevel: args.thinkingLevel,
                  }
                : undefined,
          },
          {
            recordTelemetry: args.recordTelemetry ?? true,
            source: "mcp_classify",
          }
        );

        return {
          content: [{ type: "text", text: formatClassificationText(result) }],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 4. Route and execute via Gemini Interactions API
  server.registerTool(
    "route_and_execute",
    {
      title: "Route & Execute Prompt",
      description:
        "Classify a prompt, select the optimal Gemini model, and execute it via the Gemini Interactions API with automatic retries, circuit-breaker protection, and fallback cascades. Supports dryRun and simulateError for verification.",
      inputSchema: {
        prompt: z.string().min(1).max(MAX_PROMPT_CHARS),
        systemInstruction: z.string().max(MAX_SYSTEM_INSTRUCTION_CHARS).optional(),
        contextTokens: z.number().int().nonnegative().max(10_000_000).optional(),
        sessionId: z.string().max(MAX_SESSION_ID_CHARS).optional(),
        overrideModel: z.string().max(64).optional(),
        overrideTier: z.string().max(32).optional(),
        thinkingLevel: z
          .enum(["minimal", "low", "medium", "high", "xhigh"])
          .optional(),
        dryRun: z.boolean().optional(),
        simulateError: z
          .enum([
            "rate_limit_429",
            "overloaded_503",
            "timeout",
            "quota_exceeded",
            "tier_unavailable",
            "context_overflow",
          ])
          .optional(),
      },
    },
    async (args) => {
      try {
        const execution = await router.routeAndExecute(
          {
            prompt: args.prompt,
            contextTokens: args.contextTokens,
            sessionId: args.sessionId,
            explicitOverride:
              args.overrideModel || args.overrideTier || args.thinkingLevel
                ? {
                    model: args.overrideModel,
                    tier: args.overrideTier,
                    thinkingLevel: args.thinkingLevel,
                  }
                : undefined,
          },
          {
            systemInstruction: args.systemInstruction,
            dryRun: args.dryRun,
            simulateError: args.simulateError,
            source: "mcp_execute",
          }
        );

        const attemptSummary = execution.attempts
          .map(
            (a) =>
              `  - ${a.model} (#${a.attemptNumber}): ${a.status}${a.error ? ` (${a.error})` : ""}`
          )
          .join("\n");

        const executedThinking =
          execution.executedThinkingLevel ?? execution.classification.thinkingLevel;

        const text = [
          `Executed Model    : ${execution.executedModel}${execution.fallbackTriggered ? ` (fallback from ${execution.classification.selectedModel})` : ""}`,
          `Thinking Level    : ${executedThinking}`,
          `Routing Tier      : ${execution.classification.tier}`,
          `Fallback Triggered: ${execution.fallbackTriggered ? "Yes" : "No"}`,
          `Total Duration    : ${execution.totalDurationMs}ms`,
          `Attempts:\n${attemptSummary}`,
          `\nOutput:\n${execution.outputText}`,
        ].join("\n");

        return {
          content: [{ type: "text", text }],
          structuredContent: execution as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 5. Set or clear manual routing overrides
  server.registerTool(
    "set_routing_override",
    {
      title: "Set Routing Override",
      description:
        "Pin or clear a manual Gemini model or tier override globally or for a specific session.",
      inputSchema: {
        scope: z.enum(["global", "session"]).default("global"),
        sessionId: z.string().max(MAX_SESSION_ID_CHARS).optional(),
        model: z.string().max(64).nullable().optional(),
        tier: z.string().max(32).nullable().optional(),
        thinkingLevel: z
          .enum(["minimal", "low", "medium", "high", "xhigh"])
          .nullable()
          .optional(),
        reason: z.string().max(MAX_REASON_CHARS).optional(),
        expiresAt: z.string().max(64).optional(),
        clear: z.boolean().optional(),
      },
    },
    async (args) => {
      try {
        const res = router.setOverride({
          scope: args.scope,
          sessionId: args.sessionId,
          model: args.model,
          tier: args.tier,
          thinkingLevel: args.thinkingLevel,
          reason: args.reason,
          expiresAt: args.expiresAt,
          clear: args.clear,
        });

        const sidKey = args.sessionId?.trim() || "default";
        const activeRule =
          args.scope === "global"
            ? res.overrides.global
            : res.overrides.sessions[sidKey];

        const text = activeRule
          ? `Override updated (${args.scope}): model=${activeRule.model ?? "auto"}, tier=${activeRule.tier ?? "auto"}, thinking=${activeRule.thinkingLevel ?? "auto"}${res.substitutionNotice ? `\nNote: ${res.substitutionNotice}` : ""}`
          : `Override cleared for scope=${args.scope}. Dynamic auto-routing restored.`;

        return {
          content: [{ type: "text", text }],
          structuredContent: res as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 6. Configure routing preferences & presets
  server.registerTool(
    "configure_preferences",
    {
      title: "Configure Routing Preferences",
      description:
        "Inspect or update Gemini Router presets, dimension weights, tier thresholds, free-tier constraints, allowed/blocked models, hook behavior, hysteresis, and fallback settings.",
      inputSchema: {
        preset: z
          .enum([
            "balanced",
            "cost-saver",
            "quality-first",
            "speed-first",
            "custom",
          ])
          .optional(),
        weights: z
          .object({
            complexity: z.number().min(0).max(1),
            reasoning: z.number().min(0).max(1),
            coding: z.number().min(0).max(1),
            context: z.number().min(0).max(1),
          })
          .optional(),
        thresholds: z
          .object({
            balanced: z.number().min(5).max(90),
            frontier: z.number().min(10).max(95),
            deep: z.number().min(15).max(100),
          })
          .optional(),
        freeTierOnly: z.boolean().optional(),
        allowedModels: z.array(z.string().max(64)).optional(),
        blockedModels: z.array(z.string().max(64)).optional(),
        allowFallbackOnOverride: z.boolean().optional(),
        hookAutoInject: z.boolean().optional(),
        showRoutingBadge: z.boolean().optional(),
        badgeStyle: z.enum(["card", "compact"]).optional(),
        classifierMode: z.enum(["local", "hybrid"]).optional(),
        fallbackEnabled: z.boolean().optional(),
        longContextThreshold: z.number().int().min(1_000).max(1_048_576).optional(),
        redactPromptPreviews: z.boolean().optional(),
        catalogSource: z.enum(["antigravity", "gemini-api", "all"]).optional(),
        autoSyncModels: z.boolean().optional(),
        quotaAwareRouting: z.boolean().optional(),
        lowQuotaThresholdPercent: z.number().min(0).max(100).optional(),
        autoCheckUpdates: z.boolean().optional(),
        resetToPreset: z.boolean().optional(),
      },
    },
    async (args) => {
      try {
        const resolvedAllowed = args.allowedModels
          ? resolveModelArrayInput(args.allowedModels, router)
          : undefined;
        const resolvedBlocked = args.blockedModels
          ? resolveModelArrayInput(args.blockedModels, router)
          : undefined;

        const updated = args.resetToPreset
          ? router.resetPreferences(args.preset ?? "balanced")
          : router.updatePreferences({
              preset: args.preset,
              weights: args.weights,
              thresholds: args.thresholds,
              freeTierOnly: args.freeTierOnly,
              allowedModels: resolvedAllowed,
              blockedModels: resolvedBlocked,
              allowFallbackOnOverride: args.allowFallbackOnOverride,
              hookAutoInject: args.hookAutoInject,
              showRoutingBadge: args.showRoutingBadge,
              badgeStyle: args.badgeStyle,
              classifierMode: args.classifierMode,
              longContextThreshold: args.longContextThreshold,
              redactPromptPreviews: args.redactPromptPreviews,
              catalogSource: args.catalogSource,
              autoSyncModels: args.autoSyncModels,
              quotaAwareRouting: args.quotaAwareRouting,
              lowQuotaThresholdPercent: args.lowQuotaThresholdPercent,
              autoCheckUpdates: args.autoCheckUpdates,
              fallback:
                args.fallbackEnabled !== undefined
                  ? { enabled: args.fallbackEnabled }
                  : undefined,
            });

        const text = [
          `Gemini Router Preferences`,
          `Preset: ${updated.preset} | Free-Tier Only: ${updated.freeTierOnly}`,
          `Weights: C=${updated.weights.complexity}, R=${updated.weights.reasoning}, Code=${updated.weights.coding}, Ctx=${updated.weights.context}`,
          `Thresholds: balanced>=${updated.thresholds.balanced}, frontier>=${updated.thresholds.frontier}, deep>=${updated.thresholds.deep}`,
          `Hooks: autoInject=${updated.hookAutoInject}, badge=${updated.showRoutingBadge} | Classifier: ${updated.classifierMode}`,
          `Fallback: enabled=${updated.fallback.enabled}, maxRetries=${updated.fallback.maxRetriesPerModel}`,
        ].join("\n");

        return {
          content: [{ type: "text", text }],
          structuredContent: updated as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 7. Routing telemetry & cost analytics
  server.registerTool(
    "get_routing_analytics",
    {
      title: "Get Routing Analytics",
      description:
        "Retrieve routing statistics, model distribution, fallback frequency, estimated cost savings vs. always-Carbon baseline, and recent decisions.",
      inputSchema: {
        recentLimit: z.number().int().min(1).max(100).optional(),
      },
    },
    async (args) => {
      try {
        const summary = router.getAnalytics(args?.recentLimit ?? 20);
        const distLines = Object.entries(summary.modelDistribution)
          .filter(([, count]) => count > 0)
          .map(([model, count]) => `  - ${model}: ${count}`)
          .join("\n");

        const text = [
          `Gemini Router Analytics`,
          `Total Routed       : ${summary.totalRouted}`,
          `Average Score      : ${summary.averageScore}/100`,
          `Avg Context Tokens : ${summary.averageContextTokens.toLocaleString()}`,
          `Fallback Rate      : ${summary.fallbackRatePercent}%`,
          `Override Rate      : ${summary.overrideRatePercent}%`,
          `Avg Est. Savings   : ${summary.averageSavingsPercent}% ($${summary.totalEstimatedSavingsUsd.toFixed(4)} total)`,
          distLines ? `Model Distribution:\n${distLines}` : `Model Distribution: (no decisions logged yet)`,
        ].join("\n");

        return {
          content: [{ type: "text", text }],
          structuredContent: summary as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 8. Declarative Routing Rules & Category Routes management
  server.registerTool(
    "manage_routing_rules",
    {
      title: "Manage Declarative Routing Rules",
      description:
        "List, add/update, or remove priority-ordered declarative routing rules and CCR-style category routes (background, think, longContext, webSearch, code).",
      inputSchema: {
        action: z.enum(["list", "upsert", "delete", "set_category_routes"]),
        rule: DeclarativeRuleSchema.optional(),
        ruleId: z.string().max(64).optional(),
        categoryRoutes: z
          .record(
            z.enum([
              "default",
              "background",
              "think",
              "longContext",
              "webSearch",
              "code",
            ]),
            z.string().max(64)
          )
          .optional(),
      },
    },
    async (args) => {
      try {
        if (args.action === "list") {
          const prefs = router.getPreferences();
          return {
            content: [
              {
                type: "text",
                text: `Declarative rules: ${(prefs.rules ?? []).length} configured.`,
              },
            ],
            structuredContent: {
              rules: prefs.rules ?? [],
              categoryRoutes: prefs.categoryRoutes ?? {},
            },
          };
        }

        if (args.action === "upsert") {
          if (!args.rule) {
            throw new Error("rule payload is required for action=upsert");
          }
          const rules = router.upsertRule(args.rule as DeclarativeRule);
          return {
            content: [
              {
                type: "text",
                text: `Rule "${args.rule.id}" saved. Total rules: ${rules.length}.`,
              },
            ],
            structuredContent: { rules },
          };
        }

        if (args.action === "delete") {
          if (!args.ruleId) {
            throw new Error("ruleId is required for action=delete");
          }
          const rules = router.deleteRule(args.ruleId);
          return {
            content: [
              {
                type: "text",
                text: `Rule "${args.ruleId}" removed. Remaining rules: ${rules.length}.`,
              },
            ],
            structuredContent: { rules },
          };
        }

        const activeCatalog = router.getActiveCatalog();
        const normalizedCategories: Partial<Record<RouteCategory, GeminiModelId>> = {};
        if (args.categoryRoutes) {
          for (const [cat, modelVal] of Object.entries(args.categoryRoutes)) {
            const res = resolveModelIdentifier(modelVal, activeCatalog);
            if (!res.modelId) {
              throw new Error(`Unknown model "${modelVal}" for category "${cat}"`);
            }
            normalizedCategories[cat as RouteCategory] = res.modelId;
          }
        }
        const updated = router.updatePreferences({
          categoryRoutes: normalizedCategories,
        });
        return {
          content: [
            {
              type: "text",
              text: `Updated categoryRoutes (${Object.keys(normalizedCategories).length} entries).`,
            },
          ],
          structuredContent: {
            categoryRoutes: updated.categoryRoutes ?? {},
          },
        };
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 9. Budget & Spend Governance tool
  server.registerTool(
    "configure_budget",
    {
      title: "Configure Budget & Spend Guardrails",
      description:
        "Inspect or update daily/monthly USD spend caps, soft-downgrade threshold ratio, and hard-limit behavior (downgrade vs block).",
      inputSchema: {
        enabled: z.boolean().optional(),
        dailyLimitUsd: z.number().positive().max(100_000).optional(),
        monthlyLimitUsd: z.number().positive().max(1_000_000).optional(),
        softLimitRatio: z.number().min(0.1).max(1).optional(),
        hardAction: z.enum(["downgrade", "block"]).optional(),
      },
    },
    async (args) => {
      try {
        const hasPatch =
          args.enabled !== undefined ||
          args.dailyLimitUsd !== undefined ||
          args.monthlyLimitUsd !== undefined ||
          args.softLimitRatio !== undefined ||
          args.hardAction !== undefined;

        if (hasPatch) {
          const patch: Record<string, unknown> = {};
          if (args.enabled !== undefined) patch.enabled = args.enabled;
          if (args.dailyLimitUsd !== undefined) patch.dailyLimitUsd = args.dailyLimitUsd;
          if (args.monthlyLimitUsd !== undefined) patch.monthlyLimitUsd = args.monthlyLimitUsd;
          if (args.softLimitRatio !== undefined) patch.softLimitRatio = args.softLimitRatio;
          if (args.hardAction !== undefined) patch.hardAction = args.hardAction;
          router.updateBudget(patch);
        }

        const status = router.getBudgetStatus();
        const text = [
          `Gemini Router Budget`,
          `Enabled    : ${status.config?.enabled ? "Yes" : "No"}`,
          `Daily Spend: $${status.ledger.dailySpendUsd.toFixed(4)} / $${(status.config?.dailyLimitUsd ?? 0).toFixed(2)} (${Math.round(status.evaluation.dailyUtilization * 100)}%)`,
          `Month Spend: $${status.ledger.monthlySpendUsd.toFixed(4)} / $${(status.config?.monthlyLimitUsd ?? 0).toFixed(2)} (${Math.round(status.evaluation.monthlyUtilization * 100)}%)`,
          `Action     : ${status.evaluation.action}`,
        ].join("\n");

        return {
          content: [{ type: "text", text }],
          structuredContent: status as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 10. App-only helper tools (visibility: ["app"]) for interactive Studio UI
  server.registerTool(
    "app_get_state",
    {
      description: "Internal app-only tool to fetch full Studio UI state.",
      inputSchema: {},
      _meta: { ui: { visibility: ["app"] } },
    },
    async () => {
      try {
        const state = buildStudioStatePayload(router);
        return {
          content: [{ type: "text", text: "OK" }],
          structuredContent: state,
        };
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  server.registerTool(
    "app_test_prompt",
    {
      description: "Internal app-only tool to classify a prompt from Studio.",
      inputSchema: {
        prompt: z.string().min(1).max(MAX_PROMPT_CHARS),
        contextTokens: z.number().int().nonnegative().max(10_000_000).optional(),
        recordTelemetry: z.boolean().optional(),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      try {
        const classification = await router.classify(
          {
            prompt: args.prompt,
            contextTokens: args.contextTokens,
          },
          {
            recordTelemetry: args.recordTelemetry ?? true,
            source: "ui",
          }
        );
        return {
          content: [
            { type: "text", text: formatClassificationText(classification) },
          ],
          structuredContent: {
            classification,
            analytics: router.getAnalytics(25),
          },
        };
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  server.registerTool(
    "app_save_preferences",
    {
      description: "Internal app-only tool to persist preferences from Studio.",
      inputSchema: {
        patch: AppPreferencesPatchSchema,
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      try {
        const validatedPatch = AppPreferencesPatchSchema.parse(args.patch);
        const updated = validatedPatch.resetToPreset
          ? router.resetPreferences(validatedPatch.preset ?? "balanced")
          : router.updatePreferences(
              validatedPatch as Parameters<GeminiRouter["updatePreferences"]>[0]
            );
        return {
          content: [{ type: "text", text: `Saved preset ${updated.preset}` }],
          structuredContent: { preferences: updated },
        };
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  server.registerTool(
    "app_set_override",
    {
      description: "Internal app-only tool to update or clear overrides from Studio.",
      inputSchema: {
        scope: z.enum(["global", "session"]).default("global"),
        sessionId: z.string().max(MAX_SESSION_ID_CHARS).optional(),
        model: z.string().max(64).nullable().optional(),
        tier: z.string().max(32).nullable().optional(),
        thinkingLevel: z
          .enum(["minimal", "low", "medium", "high", "xhigh"])
          .nullable()
          .optional(),
        clear: z.boolean().optional(),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      try {
        const res = router.setOverride(args);
        return {
          content: [{ type: "text", text: "Override updated" }],
          structuredContent: res as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  server.registerTool(
    "app_simulate_fallback",
    {
      description: "Internal app-only tool to run a simulated fallback cascade drill.",
      inputSchema: {
        prompt: z.string().min(1).max(MAX_PROMPT_CHARS),
        simulateError: z.enum([
          "rate_limit_429",
          "overloaded_503",
          "timeout",
          "quota_exceeded",
          "tier_unavailable",
          "context_overflow",
        ]),
        persistCircuit: z.boolean().optional(),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      try {
        const execution = await router.routeAndExecute(
          { prompt: args.prompt },
          {
            dryRun: true,
            simulateError: args.simulateError as SimulatedErrorType,
            source: "ui",
            persistCircuitState: args.persistCircuit ?? false,
          }
        );
        return {
          content: [
            {
              type: "text",
              text: `Simulated ${args.simulateError}: executed on ${execution.executedModel}`,
            },
          ],
          structuredContent: {
            execution,
            circuits: router.getEffectiveCircuitStore(),
            analytics: router.getAnalytics(25),
          },
        };
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  server.registerTool(
    "app_reset_circuits",
    {
      description: "Internal app-only tool to reset all model circuit breakers.",
      inputSchema: {},
      _meta: { ui: { visibility: ["app"] } },
    },
    async () => {
      try {
        const circuits = router.resetCircuits();
        return {
          content: [{ type: "text", text: "Circuits reset" }],
          structuredContent: { circuits },
        };
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  server.registerTool(
    "app_clear_history",
    {
      description: "Internal app-only tool to clear routing telemetry history.",
      inputSchema: {},
      _meta: { ui: { visibility: ["app"] } },
    },
    async () => {
      try {
        router.clearHistory();
        return {
          content: [{ type: "text", text: "History cleared" }],
          structuredContent: { analytics: router.getAnalytics(25) },
        };
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 11. Live Model Catalog & Account Quota Auto-Sync
  server.registerTool(
    "sync_models",
    {
      title: "Sync Live Models & Account Quota",
      description:
        "Synchronize the live available model catalog (via `agy models` and/or Gemini API `/v1beta/models`) and real-time account quota (`agy usage`) into persistent cache.",
      inputSchema: {
        force: z.boolean().optional(),
        source: z.enum(["antigravity", "gemini-api", "all"]).optional(),
      },
    },
    async (args) => {
      try {
        const syncRes = await router.syncModelsAndQuota({
          force: args?.force ?? true,
          sourceOverride: args?.source,
        });
        const catalog = router.getActiveCatalog();
        const usage = syncRes.usageSnapshot ?? router.getUsageSnapshot();
        const bucketLines =
          usage?.buckets
            .map(
              (b) =>
                `  - ${b.label}: weekly=${b.weeklyRemainingPercent ?? "?"}%, 5h=${b.fiveHourDisabled ? "disabled" : `${b.fiveHourRemainingPercent ?? "?"}%`}${b.exhausted ? " [EXHAUSTED]" : ""}`
            )
            .join("\n") ?? "  - Unavailable (using cached/built-in defaults)";
        const text = [
          `GEMINI ROUTER LIVE SYNC`,
          `Active Models (${Object.keys(catalog).length}): ${Object.values(catalog).map((m) => m.displayName).join(", ")}`,
          `Account Quota:\n${bucketLines}`,
        ].join("\n");
        return {
          content: [{ type: "text", text }],
          structuredContent: {
            catalog: Object.values(catalog),
            usage,
            modelsSynced: syncRes.modelsSynced,
            usageSynced: syncRes.usageSynced,
          },
        };
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  // 12. GitHub Plugin Auto-Update Checker & Installer
  server.registerTool(
    "check_for_updates",
    {
      title: "Check for Gemini Router Updates",
      description:
        "Check GitHub (`Arsh-Pathan/gemini-router`) for a newer Gemini Router plugin release, and optionally apply the update via `agy plugin install`.",
      inputSchema: {
        force: z.boolean().optional(),
        applyUpdate: z.boolean().optional(),
      },
    },
    async (args) => {
      try {
        const status = await router.checkForUpdates({ force: args?.force ?? true });
        let applyResult: { ok: boolean; output: string } | undefined;
        if (args?.applyUpdate && status.updateAvailable) {
          applyResult = await router.applyUpdate();
        }
        const text = [
          `Current Version : ${status.currentVersion}`,
          `Latest Version  : ${status.latestVersion ?? "unknown"}`,
          `Update Available: ${status.updateAvailable ? "YES" : "No"}`,
          status.error ? `Error           : ${status.error}` : "",
          applyResult
            ? `Apply Result    : ${applyResult.ok ? "Updated" : "Failed"} (${applyResult.output})`
            : "",
        ]
          .filter(Boolean)
          .join("\n");
        return {
          content: [{ type: "text", text }],
          structuredContent: {
            ...status,
            applied: applyResult,
          },
        };
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  server.registerTool(
    "app_sync_live",
    {
      description: "Internal app-only tool to sync live models and account quota.",
      inputSchema: {
        force: z.boolean().optional(),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      try {
        await router.syncModelsAndQuota({ force: args?.force ?? true });
        const state = buildStudioStatePayload(router);
        return {
          content: [
            {
              type: "text",
              text: `Synced ${state.catalog.length} active models`,
            },
          ],
          structuredContent: state,
        };
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  server.registerTool(
    "app_check_updates",
    {
      description: "Internal app-only tool to check GitHub for plugin updates.",
      inputSchema: {
        force: z.boolean().optional(),
        applyUpdate: z.boolean().optional(),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      try {
        const updateStatus = await router.checkForUpdates({
          force: args?.force ?? true,
        });
        let applied: { ok: boolean; output: string } | undefined;
        if (args?.applyUpdate && updateStatus.updateAvailable) {
          applied = await router.applyUpdate();
        }
        return {
          content: [
            {
              type: "text",
              text: updateStatus.updateAvailable
                ? `Update ${updateStatus.latestVersion} available`
                : `Up to date (v${updateStatus.currentVersion})`,
            },
          ],
          structuredContent: { updateStatus, applied },
        };
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  return { server, router };
}

function isEntrypointModule(): boolean {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  try {
    const invoked = fs.realpathSync(path.resolve(argv1));
    const current = fs.realpathSync(fileURLToPath(import.meta.url));
    if (process.platform === "win32") {
      return invoked.toLowerCase() === current.toLowerCase();
    }
    return invoked === current;
  } catch {
    return path.resolve(argv1) === path.resolve(fileURLToPath(import.meta.url));
  }
}

async function runCli(): Promise<void> {
  const dataDir = parseDataDirArg(process.argv.slice(2));
  const { server, router } = createGeminiRouterServer({ dataDir });
  const transport = new StdioServerTransport();

  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    server
      .close()
      .catch(() => {})
      .finally(() => process.exit(0));
  };

  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);

  await server.connect(transport);
  router.triggerBackgroundSyncIfStale();
}

if (isEntrypointModule()) {
  runCli().catch((err) => {
    log("error", "mcp_server_fatal", { error: err });
    process.stderr.write(
      `Gemini Router MCP server fatal error: ${redactSecrets(String(err))}\n`
    );
    process.exit(1);
  });
}
