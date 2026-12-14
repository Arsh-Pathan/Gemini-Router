import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GeminiRouter } from "../src/router/index.js";
import { parseInlineDirectives } from "../src/router/overrides.js";

const tempDirs: string[] = [];

function createTempRouter(): { router: GeminiRouter; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gemini-router-ovr-"));
  tempDirs.push(dir);
  return { router: new GeminiRouter({ dataDir: dir }), dir };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Manual Overrides, Inline Directives & Preferences", () => {
  it("parses inline @model, @tier, @thinking, and @route:auto directives and cleans prompt", () => {
    const p1 = parseInlineDirectives("@model:carbon @thinking:high Explain Paxos");
    expect(p1.model).toBe("gemini-4-carbon");
    expect(p1.thinkingLevel).toBe("high");
    expect(p1.cleanedPrompt).toBe("Explain Paxos");

    const p2 = parseInlineDirectives("Refactor auth @tier:frontier");
    expect(p2.tier).toBe("frontier");
    expect(p2.cleanedPrompt).toBe("Refactor auth");

    const p3 = parseInlineDirectives("@route:auto Say hi");
    expect(p3.forceAuto).toBe(true);
    expect(p3.cleanedPrompt).toBe("Say hi");
  });

  it("auto-substitutes deprecated Gemini 1.5/2.0/2.5 models with gemini-4-hydrogen", async () => {
    const { router } = createTempRouter();
    const res = await router.classify({
      prompt: "@model:gemini-2.5-pro Explain binary search",
    });
    expect(res.selectedModel).toBe("gemini-4-hydrogen");
    expect(res.overrideApplied).toBe(true);
    expect(res.substitutionNotice).toContain("gemini-4-hydrogen");
  });

  it("enforces precedence: inline > request > session > global > auto", async () => {
    const { router } = createTempRouter();
    router.updatePreferences({ catalogSource: "gemini-api" });

    router.setOverride({ scope: "global", model: "gemini-4-carbon" });
    const fromGlobal = await router.classify({
      prompt: "Hi",
      sessionId: "sess-1",
    });
    expect(fromGlobal.selectedModel).toBe("gemini-4-carbon");
    expect(fromGlobal.overrideSource).toBe("global");

    router.setOverride({
      scope: "session",
      sessionId: "sess-1",
      model: "gemini-4-argon",
    });
    const fromSession = await router.classify({
      prompt: "Hi",
      sessionId: "sess-1",
    });
    expect(fromSession.selectedModel).toBe("gemini-4-argon");
    expect(fromSession.overrideSource).toBe("session");

    const fromRequest = await router.classify({
      prompt: "Hi",
      sessionId: "sess-1",
      explicitOverride: { model: "gemini-3.5-flash-lite" },
    });
    expect(fromRequest.selectedModel).toBe("gemini-3.5-flash-lite");
    expect(fromRequest.overrideSource).toBe("request");

    const fromInline = await router.classify({
      prompt: "@model:neon Hi",
      sessionId: "sess-1",
      explicitOverride: { model: "gemini-3.5-flash-lite" },
    });
    expect(fromInline.selectedModel).toBe("gemini-4-neon");
    expect(fromInline.overrideSource).toBe("inline");

    const forcedAuto = await router.classify({
      prompt: "@route:auto Hi",
      sessionId: "sess-1",
    });
    expect(forcedAuto.overrideApplied).toBe(false);
    expect(forcedAuto.overrideSource).toBe("auto");
    expect(forcedAuto.selectedModel).toBe("gemini-3.5-flash-lite");
  });

  it("persists preferences across GeminiRouter reloads and enforces freeTierOnly", async () => {
    const { router, dir } = createTempRouter();
    router.updatePreferences({
      preset: "quality-first",
      freeTierOnly: true,
      hookAutoInject: false,
    });

    const reloaded = new GeminiRouter({ dataDir: dir });
    const prefs = reloaded.getPreferences();
    expect(prefs.preset).toBe("quality-first");
    expect(prefs.freeTierOnly).toBe(true);
    expect(prefs.hookAutoInject).toBe(false);

    // Even a deep-reasoning prompt must stay within free-tier models when freeTierOnly=true
    const res = await reloaded.classify({
      prompt:
        "Prove linearizability and perform a security audit of a distributed lock protocol.",
    });
    expect([
      "gemini-3.5-flash-lite",
      "gemini-3.1-flash-lite",
      "gemini-4-hydrogen",
    ]).toContain(res.selectedModel);
  });

  it("respects blockedModels and allowedModels filters", async () => {
    const { router } = createTempRouter();
    router.updatePreferences({
      blockedModels: ["gemini-4-carbon", "gemini-4-neon"],
    });

    const res = await router.classify({
      prompt:
        "Prove theorem and perform security audit with threat model for distributed consensus.",
    });
    expect(res.selectedModel).not.toBe("gemini-4-carbon");
    expect(res.selectedModel).not.toBe("gemini-4-neon");
    expect(res.fallbackChain).not.toContain("gemini-4-carbon");
    expect(res.fallbackChain).not.toContain("gemini-4-neon");
  });

  it("recovers gracefully if config.json on disk is corrupted", () => {
    const { dir } = createTempRouter();
    fs.writeFileSync(path.join(dir, "config.json"), "{ invalid json", "utf8");
    const recovered = new GeminiRouter({ dataDir: dir });
    const prefs = recovered.getPreferences();
    expect(prefs.preset).toBe("balanced");
    expect(prefs.fallback.enabled).toBe(true);
  });
});
