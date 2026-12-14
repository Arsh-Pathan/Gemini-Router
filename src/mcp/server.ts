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
import { MODEL_CATALOG, formatProviderName } from "../catalog/models.js";
import { GeminiRouter } from "../router/index.js";
import type { GeminiModelId, SimulatedErrorType } from "../types.js";

const STUDIO_URI = "ui://gemini-router/studio.html";
const CARD_URI = "ui://gemini-router/card.html";

function parseDataDirArg(argv: string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg) continue;
    if (arg === "--data-dir" && argv[i + 1]) {
      return argv[i + 1];
    }
    if (arg.startsWith("--data-dir=")) {
      return arg.slice("--data-dir=".length);
    }
  }
  return undefined;
}

function resolvePluginRoot(): string {
  if (process.env.PLUGIN_ROOT && process.env.PLUGIN_ROOT.trim()) {
    return process.env.PLUGIN_ROOT.trim();
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "..");
}

function readUiAsset(
  pluginRoot: string,
  filename: string,
  envOverrideVar: string,
  fallbackTitle: string
): string {
  const overridePath = process.env[envOverrideVar];
  const candidate =
    overridePath && overridePath.trim()
      ? overridePath.trim()
      : path.join(pluginRoot, "assets", filename);

  if (fs.existsSync(candidate)) {
    return fs.readFileSync(candidate, "utf8");
  }

  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="color-scheme" content="light dark"><title>${fallbackTitle}</title></head>
<body style="font-family:system-ui,sans-serif;padding:20px;">
<h2>${fallbackTitle}</h2>
<p>Asset not found at <code>${candidate}</code>. Run <code>npm run build</code> to generate bundled MCP App HTML.</p>
</body>
</html>`;
}

function formatClassificationText(
  res: Awaited<ReturnType<GeminiRouter["classify"]>>
): string {
  const lines = [
    `GEMINI ROUTER CLASSIFICATION`,
    `----------------------------`,
    `Selected Model : ${res.selectedModelDisplay} (${res.selectedModel})`,
    `Routing Tier   : ${res.tier.toUpperCase()} (Antigravity tier: ${formatProviderName(res.antigravityTier)}, subagent: ${formatProviderName(res.subagentTarget)})`,
    `Thinking Effort: ${res.thinkingLevel.toUpperCase()}`,
    `Confidence     : ${Math.round(res.confidence * 100)}% (${res.classifierUsed})`,
    `Override       : ${res.overrideApplied ? `Yes (${res.overrideSource.toUpperCase()})` : "No (AUTO)"}`,
    `Weighted Score : ${res.weightedScore}/100`,
    `Dimensions     : Complexity=${res.dimensions.complexity}, Reasoning=${res.dimensions.reasoning}, Coding=${res.dimensions.coding}, Context=${res.dimensions.context}`,
    `Context Tokens : ~${res.totalContextTokens.toLocaleString()}`,
    `Fallback Chain : ${res.fallbackChain.length > 0 ? res.fallbackChain.map(formatProviderName).join(" -> ") : "DISABLED"}`,
    `Est. Cost      : $${res.costEstimate.selectedModelCostUsd.toFixed(6)} vs $${res.costEstimate.baselineCarbonCostUsd.toFixed(6)} GEMINI 4 CARBON (${res.costEstimate.savingsPercent}% savings)`,
    `Rationale      : ${res.rationale}`,
  ];
  if (res.substitutionNotice) {
    lines.push(`Notice         : ${res.substitutionNotice}`);
  }
  return lines.join("\n");
}

function buildStudioStatePayload(router: GeminiRouter) {
  return {
    catalog: Object.values(MODEL_CATALOG),
    preferences: router.getPreferences(),
    overrides: router.getOverrides(),
    circuits: router.getCircuitStore(),
    analytics: router.getAnalytics(25),
    hasApiKey: Boolean(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY),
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
    version: "1.0.0",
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

  // 2. Side-panel & Full-page Studio entrypoint tool (all params optional for `{}` launches)
  registerAppTool(
    server,
    "open_router_studio",
    {
      title: "Gemini Router Studio",
      description:
        "Open the interactive Gemini Router control room to test prompts, configure routing weights and presets, manage overrides, inspect fallback health, and view cost-savings analytics.",
      inputSchema: {
        initialPrompt: z.string().optional(),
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
        prompt: z.string().min(1),
        contextTokens: z.number().int().nonnegative().optional(),
        attachedFiles: z.number().int().nonnegative().optional(),
        sessionId: z.string().optional(),
        overrideModel: z.string().optional(),
        overrideTier: z.string().optional(),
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
    }
  );

  // 4. Route and execute via Gemini Interactions API (with fallback cascade & dryRun/fault simulation)
  server.registerTool(
    "route_and_execute",
    {
      title: "Route & Execute Prompt",
      description:
        "Classify a prompt, select the optimal Gemini model, and execute it via the Gemini Interactions API with automatic retries, circuit-breaker protection, and fallback cascades. Supports dryRun and simulateError for verification.",
      inputSchema: {
        prompt: z.string().min(1),
        systemInstruction: z.string().optional(),
        contextTokens: z.number().int().nonnegative().optional(),
        sessionId: z.string().optional(),
        overrideModel: z.string().optional(),
        overrideTier: z.string().optional(),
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

      const text = [
        `Executed Model    : ${execution.executedModel}${execution.fallbackTriggered ? ` (fallback from ${execution.classification.selectedModel})` : ""}`,
        `Thinking Level    : ${execution.classification.thinkingLevel}`,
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
        sessionId: z.string().optional(),
        model: z.string().nullable().optional(),
        tier: z.string().nullable().optional(),
        thinkingLevel: z
          .enum(["minimal", "low", "medium", "high", "xhigh"])
          .nullable()
          .optional(),
        reason: z.string().optional(),
        clear: z.boolean().optional(),
      },
    },
    async (args) => {
      const res = router.setOverride({
        scope: args.scope,
        sessionId: args.sessionId,
        model: args.model,
        tier: args.tier,
        thinkingLevel: args.thinkingLevel,
        reason: args.reason,
        clear: args.clear,
      });

      const activeRule =
        args.scope === "global"
          ? res.overrides.global
          : res.overrides.sessions[args.sessionId || "default"];

      const text = activeRule
        ? `Override updated (${args.scope}): model=${activeRule.model ?? "auto"}, tier=${activeRule.tier ?? "auto"}, thinking=${activeRule.thinkingLevel ?? "auto"}${res.substitutionNotice ? `\nNote: ${res.substitutionNotice}` : ""}`
        : `Override cleared for scope=${args.scope}. Dynamic auto-routing restored.`;

      return {
        content: [{ type: "text", text }],
        structuredContent: res as unknown as Record<string, unknown>,
      };
    }
  );

  // 6. Configure routing preferences & presets
  server.registerTool(
    "configure_preferences",
    {
      title: "Configure Routing Preferences",
      description:
        "Inspect or update Gemini Router presets, dimension weights, tier thresholds, free-tier constraints, allowed/blocked models, hook behavior, and fallback settings.",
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
        allowedModels: z.array(z.string()).optional(),
        blockedModels: z.array(z.string()).optional(),
        allowFallbackOnOverride: z.boolean().optional(),
        hookAutoInject: z.boolean().optional(),
        showRoutingBadge: z.boolean().optional(),
        classifierMode: z.enum(["local", "hybrid"]).optional(),
        fallbackEnabled: z.boolean().optional(),
        resetToPreset: z.boolean().optional(),
      },
    },
    async (args) => {
      const updated = args.resetToPreset
        ? router.resetPreferences(args.preset ?? "balanced")
        : router.updatePreferences({
            preset: args.preset,
            weights: args.weights,
            thresholds: args.thresholds,
            freeTierOnly: args.freeTierOnly,
            allowedModels: args.allowedModels as GeminiModelId[] | undefined,
            blockedModels: args.blockedModels as GeminiModelId[] | undefined,
            allowFallbackOnOverride: args.allowFallbackOnOverride,
            hookAutoInject: args.hookAutoInject,
            showRoutingBadge: args.showRoutingBadge,
            classifierMode: args.classifierMode,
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
    }
  );

  // 8. App-only helper tools (visibility: ["app"]) for interactive Studio UI
  server.registerTool(
    "app_get_state",
    {
      description: "Internal app-only tool to fetch full Studio UI state.",
      inputSchema: {},
      _meta: { ui: { visibility: ["app"] } },
    },
    async () => {
      const state = buildStudioStatePayload(router);
      return {
        content: [{ type: "text", text: "OK" }],
        structuredContent: state,
      };
    }
  );

  server.registerTool(
    "app_test_prompt",
    {
      description: "Internal app-only tool to classify a prompt from Studio.",
      inputSchema: {
        prompt: z.string().min(1),
        contextTokens: z.number().int().nonnegative().optional(),
        recordTelemetry: z.boolean().optional(),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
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
        content: [{ type: "text", text: formatClassificationText(classification) }],
        structuredContent: {
          classification,
          analytics: router.getAnalytics(25),
        },
      };
    }
  );

  server.registerTool(
    "app_save_preferences",
    {
      description: "Internal app-only tool to persist preferences from Studio.",
      inputSchema: {
        patch: z.record(z.unknown()),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      const updated = args.patch?.resetToPreset
        ? router.resetPreferences("balanced")
        : router.updatePreferences(
            args.patch as Parameters<GeminiRouter["updatePreferences"]>[0]
          );
      return {
        content: [{ type: "text", text: `Saved preset ${updated.preset}` }],
        structuredContent: { preferences: updated },
      };
    }
  );

  server.registerTool(
    "app_set_override",
    {
      description: "Internal app-only tool to update or clear overrides from Studio.",
      inputSchema: {
        scope: z.enum(["global", "session"]).default("global"),
        sessionId: z.string().optional(),
        model: z.string().nullable().optional(),
        tier: z.string().nullable().optional(),
        thinkingLevel: z
          .enum(["minimal", "low", "medium", "high", "xhigh"])
          .nullable()
          .optional(),
        clear: z.boolean().optional(),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      const res = router.setOverride(args);
      return {
        content: [{ type: "text", text: "Override updated" }],
        structuredContent: res as unknown as Record<string, unknown>,
      };
    }
  );

  server.registerTool(
    "app_simulate_fallback",
    {
      description: "Internal app-only tool to run a simulated fallback cascade drill.",
      inputSchema: {
        prompt: z.string().min(1),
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
          circuits: router.getCircuitStore(),
          analytics: router.getAnalytics(25),
        },
      };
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
      const circuits = router.resetCircuits();
      return {
        content: [{ type: "text", text: "Circuits reset" }],
        structuredContent: { circuits },
      };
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
      router.clearHistory();
      return {
        content: [{ type: "text", text: "History cleared" }],
        structuredContent: { analytics: router.getAnalytics(25) },
      };
    }
  );

  return { server, router };
}

async function runCli(): Promise<void> {
  const dataDir = parseDataDirArg(process.argv.slice(2));
  const { server } = createGeminiRouterServer({ dataDir });
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

const isEntrypoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  runCli().catch((err) => {
    process.stderr.write(`Gemini Router MCP server fatal error: ${String(err)}\n`);
    process.exit(1);
  });
}
