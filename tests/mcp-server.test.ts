import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, describe, expect, it } from "vitest";

const SERVER_SCRIPT = path.resolve(process.cwd(), "scripts/mcp-server.mjs");
const tempDirs: string[] = [];

async function connectClient(extraEnv?: Record<string, string>) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gemini-router-mcp-"));
  tempDirs.push(dataDir);

  const transport = new StdioClientTransport({
    command: "node",
    args: [SERVER_SCRIPT, "--data-dir", dataDir],
    cwd: process.cwd(),
    env: {
      ...process.env,
      PLUGIN_ROOT: process.cwd(),
      PLUGIN_DATA: dataDir,
      ...extraEnv,
    },
  });

  const client = new Client({ name: "vitest-mcp-client", version: "1.0.0" });
  await client.connect(transport);
  return { client, transport, dataDir };
}

function getFirstTextContent(res: unknown): string {
  const arr = (res as { content?: Array<{ type: string; text?: string }> })?.content;
  return arr?.[0]?.text ?? "";
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("MCP Server & MCP App Integration (scripts/mcp-server.mjs)", () => {
  it("lists all expected tools, UI entrypoints, and ui:// resources", async () => {
    const { client } = await connectClient();
    try {
      const toolsRes = await client.listTools();
      const toolNames = toolsRes.tools.map((t) => t.name);

      expect(toolNames).toContain("open_router_studio");
      expect(toolNames).toContain("classify_prompt");
      expect(toolNames).toContain("route_and_execute");
      expect(toolNames).toContain("set_routing_override");
      expect(toolNames).toContain("configure_preferences");
      expect(toolNames).toContain("get_routing_analytics");
      expect(toolNames).toContain("sync_models");
      expect(toolNames).toContain("check_for_updates");
      expect(toolNames).toContain("app_get_state");
      expect(toolNames).toContain("app_sync_live");
      expect(toolNames).toContain("app_check_updates");

      const studioTool = toolsRes.tools.find((t) => t.name === "open_router_studio");
      const studioMeta = studioTool?._meta as Record<string, unknown>;
      expect((studioMeta?.ui as { resourceUri: string })?.resourceUri).toBe(
        "ui://gemini-router/studio.html"
      );
      const agyUi = studioMeta?.["com.google.antigravity/ui"] as {
        entrypoints: Array<{ type: string; title: string }>;
      };
      expect(agyUi.entrypoints).toEqual([
        { type: "aux_pane", title: "Gemini Router" },
        { type: "global", title: "Gemini Router" },
      ]);

      const appOnlyTool = toolsRes.tools.find((t) => t.name === "app_get_state");
      expect(
        ((appOnlyTool?._meta as Record<string, unknown>)?.ui as { visibility: string[] })
          ?.visibility
      ).toEqual(["app"]);

      const resourcesRes = await client.listResources();
      const uris = resourcesRes.resources.map((r) => r.uri);
      expect(uris).toContain("ui://gemini-router/studio.html");
      expect(uris).toContain("ui://gemini-router/card.html");

      const studioHtml = await client.readResource({
        uri: "ui://gemini-router/studio.html",
      });
      const first = studioHtml.contents[0];
      expect(first).toBeDefined();
      if (first) {
        expect(first.mimeType).toBe("text/html;profile=mcp-app");
        expect("text" in first && first.text).toContain("<title>Gemini Router Settings</title>");
        expect("text" in first && first.text).toContain("color-scheme");
        expect("text" in first && first.text).toContain("GEMINI 4 NEON");
        expect("text" in first && first.text).toContain("GEMINI 4 CARBON");
        expect("text" in first && first.text).toContain("GEMINI 4 HYDROGEN");
        expect("text" in first && first.text).not.toContain('data-model="gemini-3.5-flash-lite"');
        expect("text" in first && first.text).not.toContain('data-model="gemini-3.1-flash-lite"');
        expect("text" in first && first.text).toContain("#000000");
        expect("text" in first && first.text).toContain("data-theme");
        expect("text" in first && first.text).toContain("settings-nav");
        expect("text" in first && first.text).toContain("tier-band");
        expect("text" in first && first.text).toContain("ov-kpi-total");
        expect("text" in first && first.text).toContain("ov-tier-bar");
        expect("text" in first && first.text).toContain("sel-badge-style");
        expect("text" in first && first.text).toContain("kpi-usd");
        expect("text" in first && first.text).toContain("nav-active-pin");
        expect("text" in first && first.text).toContain("model-class-badge");
        expect("text" in first && first.text).toContain("gfd-expandable");
        expect("text" in first && first.text).toContain("topbar-arch");
        expect("text" in first && first.text).not.toContain("fonts.googleapis.com");
        expect("text" in first && first.text).not.toContain("fonts.gstatic.com");
        expect("text" in first && first.text).not.toContain("composer-pill");
        expect("text" in first && first.text).not.toContain("right-drawer");
        const scriptMatch = ("text" in first ? first.text : "").match(
          /<script>([\s\S]*)<\/script>/
        );
        expect(scriptMatch?.[1]).toBeTruthy();
        expect(() => new Function(scriptMatch![1]!)).not.toThrow();
      }

      const cardHtml = await client.readResource({
        uri: "ui://gemini-router/card.html",
      });
      const cardFirst = cardHtml.contents[0];
      expect(cardFirst).toBeDefined();
      if (cardFirst) {
        expect(cardFirst.mimeType).toBe("text/html;profile=mcp-app");
        expect("text" in cardFirst && cardFirst.text).toContain(
          "<title>Gemini Router Card</title>"
        );
        expect("text" in cardFirst && cardFirst.text).toContain("color-scheme");
        expect("text" in cardFirst && cardFirst.text).toContain("card-arch");
        expect("text" in cardFirst && cardFirst.text).toContain("card-glow");
        expect("text" in cardFirst && cardFirst.text).not.toContain("fonts.googleapis.com");
        expect("text" in cardFirst && cardFirst.text).not.toContain("fonts.gstatic.com");
        const cardScript = ("text" in cardFirst ? cardFirst.text : "").match(
          /<script>([\s\S]*)<\/script>/
        );
        expect(cardScript?.[1]).toBeTruthy();
        expect(() => new Function(cardScript![1]!)).not.toThrow();
      }
    } finally {
      await client.close();
    }
  });

  it("handles empty `{}` call on open_router_studio and full tool workflow end-to-end", async () => {
    const { client } = await connectClient();
    try {
      // Entrypoint launch passes `{}`
      const openRes = await client.callTool({
        name: "open_router_studio",
        arguments: {},
      });
      expect(openRes.isError).not.toBe(true);
      expect(openRes.structuredContent).toBeDefined();

      // Classify prompt -> returns both plain text content and structuredContent
      const clsRes = await client.callTool({
        name: "classify_prompt",
        arguments: {
          prompt: "Prove by induction that merge sort runs in O(n log n) time.",
        },
      });
      expect(clsRes.isError).not.toBe(true);
      const clsStructured = clsRes.structuredContent as {
        selectedModel: string;
        tier: string;
      };
      expect(["frontier", "deep"]).toContain(clsStructured.tier);

      // Pin global override
      await client.callTool({
        name: "set_routing_override",
        arguments: { scope: "global", model: "gemini-4-argon" },
      });

      // Execute dry-run with simulated 429 cascade
      const execRes = await client.callTool({
        name: "route_and_execute",
        arguments: {
          prompt: "Explain idempotency keys",
          dryRun: true,
          simulateError: "rate_limit_429",
        },
      });
      const execStructured = execRes.structuredContent as {
        classification: { selectedModel: string; overrideApplied: boolean };
        executedModel: string;
        fallbackTriggered: boolean;
      };
      expect(execStructured.classification.selectedModel).toBe("gemini-4-argon");
      expect(execStructured.classification.overrideApplied).toBe(true);
      expect(execStructured.fallbackTriggered).toBe(true);
      expect(execStructured.executedModel).toBe("gemini-4-hydrogen");

      // Preferences update
      const prefRes = await client.callTool({
        name: "configure_preferences",
        arguments: { preset: "cost-saver", freeTierOnly: true },
      });
      expect((prefRes.structuredContent as { preset: string }).preset).toBe(
        "cost-saver"
      );

      // Analytics reflects logged calls
      const analyticsRes = await client.callTool({
        name: "get_routing_analytics",
        arguments: {},
      });
      expect(
        (analyticsRes.structuredContent as { totalRouted: number }).totalRouted
      ).toBeGreaterThanOrEqual(2);

      // Clear global override so auto-routing resumes
      await client.callTool({
        name: "set_routing_override",
        arguments: { scope: "global", clear: true },
      });

      // App-only Studio UI tools
      const appState = await client.callTool({
        name: "app_get_state",
        arguments: {},
      });
      expect(
        (appState.structuredContent as { catalog: unknown[] }).catalog.length
      ).toBe(8);

      const appTest = await client.callTool({
        name: "app_test_prompt",
        arguments: { prompt: "Hello!", recordTelemetry: false },
      });
      expect(
        (appTest.structuredContent as { classification: { tier: string } })
          .classification.tier
      ).toBe("lite");

      const appSave = await client.callTool({
        name: "app_save_preferences",
        arguments: { patch: { preset: "balanced", freeTierOnly: false } },
      });
      expect(
        (appSave.structuredContent as { preferences: { preset: string } })
          .preferences.preset
      ).toBe("balanced");

      const appSim = await client.callTool({
        name: "app_simulate_fallback",
        arguments: {
          prompt: "Explain consistent hashing",
          simulateError: "overloaded_503",
        },
      });
      expect(
        (appSim.structuredContent as { execution: { fallbackTriggered: boolean } })
          .execution.fallbackTriggered
      ).toBe(true);
    } finally {
      await client.close();
    }
  });

  it("supports manage_routing_rules and configure_budget end-to-end", async () => {
    const { client, dataDir } = await connectClient();
    try {
      await client.callTool({
        name: "configure_preferences",
        arguments: { catalogSource: "all" },
      });

      const listEmpty = await client.callTool({
        name: "manage_routing_rules",
        arguments: { action: "list" },
      });
      expect(listEmpty.isError).not.toBe(true);
      expect(
        (listEmpty.structuredContent as { rules: unknown[] }).rules
      ).toEqual([]);

      const upsertRes = await client.callTool({
        name: "manage_routing_rules",
        arguments: {
          action: "upsert",
          rule: {
            id: "billing-rule",
            name: "Billing escalations",
            enabled: true,
            priority: 100,
            match: { pattern: "\\bbilling\\b" },
            action: { model: "gemini-4-argon", thinkingLevel: "high" },
            reason: "Escalate billing logic",
          },
        },
      });
      expect(upsertRes.isError).not.toBe(true);
      expect(
        (upsertRes.structuredContent as { rules: Array<{ id: string }> }).rules
      ).toHaveLength(1);

      const matchedCls = await client.callTool({
        name: "classify_prompt",
        arguments: { prompt: "Check billing state", recordTelemetry: false },
      });
      expect(matchedCls.isError).not.toBe(true);
      expect(
        (
          matchedCls.structuredContent as {
            selectedModel: string;
            matchedRuleId: string;
          }
        ).selectedModel
      ).toBe("gemini-4-argon");
      expect(
        (matchedCls.structuredContent as { matchedRuleId: string }).matchedRuleId
      ).toBe("billing-rule");

      const catRes = await client.callTool({
        name: "manage_routing_rules",
        arguments: {
          action: "set_category_routes",
          categoryRoutes: { background: "3.1-flash-lite" },
        },
      });
      expect(catRes.isError).not.toBe(true);
      expect(
        (
          catRes.structuredContent as {
            categoryRoutes: Record<string, string>;
          }
        ).categoryRoutes.background
      ).toBe("gemini-3.1-flash-lite");

      const delRes = await client.callTool({
        name: "manage_routing_rules",
        arguments: { action: "delete", ruleId: "billing-rule" },
      });
      expect(delRes.isError).not.toBe(true);
      expect(
        (delRes.structuredContent as { rules: unknown[] }).rules
      ).toHaveLength(0);

      // Seed today's budget ledger to verify configure_budget + hardAction=block
      const now = new Date();
      fs.writeFileSync(
        path.join(dataDir, "budget.json"),
        JSON.stringify({
          schemaVersion: 1,
          dailyDate: now.toISOString().slice(0, 10),
          dailySpendUsd: 2.0,
          dailyTokens: 10000,
          monthlyKey: now.toISOString().slice(0, 7),
          monthlySpendUsd: 2.0,
          monthlyTokens: 10000,
          updatedAt: now.toISOString(),
        }),
        "utf8"
      );

      const budgetRes = await client.callTool({
        name: "configure_budget",
        arguments: {
          enabled: true,
          dailyLimitUsd: 1.0,
          monthlyLimitUsd: 10.0,
          softLimitRatio: 0.8,
          hardAction: "block",
        },
      });
      expect(budgetRes.isError).not.toBe(true);
      expect(
        (
          budgetRes.structuredContent as {
            evaluation: { action: string };
          }
        ).evaluation.action
      ).toBe("blocked");

      const blockedCls = await client.callTool({
        name: "classify_prompt",
        arguments: { prompt: "Hello" },
      });
      expect(blockedCls.isError).toBe(true);
      expect(getFirstTextContent(blockedCls)).toContain("[BUDGET_EXCEEDED]");
    } finally {
      await client.close();
    }
  });

  it("returns structured isError: true for invalid sessionId or unknown model", async () => {
    const { client } = await connectClient();
    try {
      const badSession = await client.callTool({
        name: "set_routing_override",
        arguments: {
          scope: "session",
          sessionId: "__proto__",
          model: "argon",
        },
      });
      expect(badSession.isError).toBe(true);
      expect(getFirstTextContent(badSession)).toContain("[INVALID_SESSION_ID]");

      const badModel = await client.callTool({
        name: "set_routing_override",
        arguments: {
          scope: "global",
          model: "nonexistent-model-xyz",
        },
      });
      expect(badModel.isError).toBe(true);
      expect(getFirstTextContent(badModel)).toContain(
        "Unknown Gemini model identifier"
      );

      const badPrefModel = await client.callTool({
        name: "configure_preferences",
        arguments: {
          blockedModels: ["not-a-real-model"],
        },
      });
      expect(badPrefModel.isError).toBe(true);
    } finally {
      await client.close();
    }
  });

  it("rejects path traversal in GEMINI_ROUTER_STUDIO_HTML outside assets/", async () => {
    const traversalTarget = path.resolve(process.cwd(), "package.json");
    const { client } = await connectClient({
      GEMINI_ROUTER_STUDIO_HTML: traversalTarget,
    });
    try {
      const studioHtml = await client.readResource({
        uri: "ui://gemini-router/studio.html",
      });
      const first = studioHtml.contents[0];
      expect(first).toBeDefined();
      const text = first && "text" in first ? first.text : "";
      expect(text).toContain("<title>Gemini Router Settings</title>");
      expect(text).not.toContain('"name": "gemini-router"');
    } finally {
      await client.close();
    }
  });
});
