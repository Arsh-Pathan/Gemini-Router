import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, describe, expect, it } from "vitest";

const SERVER_SCRIPT = path.resolve(process.cwd(), "scripts/mcp-server.mjs");
const tempDirs: string[] = [];

async function connectClient() {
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
    },
  });

  const client = new Client({ name: "vitest-mcp-client", version: "1.0.0" });
  await client.connect(transport);
  return { client, transport, dataDir };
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
      expect(toolNames).toContain("app_get_state");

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
        expect("text" in first && first.text).toContain("#000000");
        expect("text" in first && first.text).toContain("data-theme");
        expect("text" in first && first.text).toContain("settings-nav");
        expect("text" in first && first.text).toContain("tier-band");
        expect("text" in first && first.text).not.toContain("composer-pill");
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
      ).toBe(6);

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
});
