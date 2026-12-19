import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDefaultPreferences } from "../src/router/preferences.js";

const HOOK_SCRIPT = path.resolve(process.cwd(), "scripts/router-hook.mjs");
const tempDirs: string[] = [];

function runHook(
  payload: unknown,
  dataDir: string
): Record<string, unknown> {
  const input =
    typeof payload === "string" ? payload : JSON.stringify(payload);
  const stdout = execFileSync("node", [HOOK_SCRIPT], {
    input,
    encoding: "utf8",
    env: {
      ...process.env,
      PLUGIN_DATA: dataDir,
    },
  });
  return JSON.parse(stdout.trim()) as Record<string, unknown>;
}

function makeDataDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gemini-router-hook-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Antigravity Lifecycle Hook (scripts/router-hook.mjs)", () => {
  it("outputs strict PreInvocationHookResult protojson on invocationNum === 0", () => {
    const dataDir = makeDataDir();
    const out = runHook(
      {
        hookEventName: "PreInvocation",
        conversationId: "conv-1",
        invocationNum: 0,
        lastUserInput: "Hi, what is a mutex?",
      },
      dataDir
    );

    expect(Object.keys(out).sort()).toEqual([
      "injectSteps",
      "terminationBehavior",
    ]);
    const steps = out.injectSteps as Array<{
      systemMessage: {
        systemMessage: string;
        metadata?: { user_markdown?: string };
      };
    }>;
    expect(steps).toHaveLength(1);
    expect(steps[0]?.systemMessage.systemMessage).toContain("[Gemini Router]");
    expect(steps[0]?.systemMessage.systemMessage).toContain("gemini-4-hydrogen-low");
    const userMarkdown = steps[0]?.systemMessage.metadata?.user_markdown ?? "";
    expect(userMarkdown).toContain("GEMINI ROUTER");
    expect(userMarkdown).toContain("GEMINI 4 HYDROGEN");
    expect(userMarkdown).toMatch(/^> \[!(TIP|NOTE|WARNING)\]/);
    expect(userMarkdown).toMatch(/[█░]{10}/);
    expect(userMarkdown).toContain("`C ");
    expect(userMarkdown).toContain("`R ");
    expect(userMarkdown).toContain("`CODE ");
    expect(userMarkdown).toContain("`CTX ");
    expect(userMarkdown).toContain("[Overview & Settings](customization://gemini-router)");
  });

  it("supports compact single-line badgeStyle when configured in preferences", () => {
    const dataDir = makeDataDir();
    fs.writeFileSync(
      path.join(dataDir, "config.json"),
      JSON.stringify(
        {
          ...createDefaultPreferences("balanced"),
          badgeStyle: "compact",
        },
        null,
        2
      ),
      "utf8"
    );
    const out = runHook(
      {
        hookEventName: "PreInvocation",
        conversationId: "conv-compact",
        invocationNum: 0,
        lastUserInput: "Hi, what is a mutex?",
      },
      dataDir
    );
    const steps = out.injectSteps as Array<{
      systemMessage: { metadata?: { user_markdown?: string } };
    }>;
    const badge = steps[0]?.systemMessage.metadata?.user_markdown ?? "";
    expect(badge).toContain("**GEMINI ROUTER** · GEMINI 4 HYDROGEN");
    expect(badge).not.toContain("> [!");
  });

  it("debounces identical prompts in the same conversation and skips invocationNum > 0", () => {
    const dataDir = makeDataDir();
    const first = runHook(
      {
        hookEventName: "PreInvocation",
        conversationId: "conv-debounce",
        invocationNum: 0,
        lastUserInput: "Implement a binary tree in TypeScript",
      },
      dataDir
    );
    expect(first.injectSteps).toBeDefined();

    // Same prompt again in same conversation -> debounced to {}
    const duplicate = runHook(
      {
        hookEventName: "PreInvocation",
        conversationId: "conv-debounce",
        invocationNum: 0,
        lastUserInput: "Implement a binary tree in TypeScript",
      },
      dataDir
    );
    expect(duplicate).toEqual({});

    // Follow-up model call after tool execution (invocationNum = 1) -> {}
    const followUp = runHook(
      {
        hookEventName: "PreInvocation",
        conversationId: "conv-debounce",
        invocationNum: 1,
        lastUserInput: "New prompt ignored on invocationNum 1",
      },
      dataDir
    );
    expect(followUp).toEqual({});
  });

  it("respects inline @model:carbon directive inside hook payload", () => {
    const dataDir = makeDataDir();
    const out = runHook(
      {
        hookEventName: "PreInvocation",
        conversationId: "conv-override",
        invocationNum: 0,
        lastUserInput: "@model:carbon Say hello",
      },
      dataDir
    );

    const steps = out.injectSteps as Array<{
      systemMessage: { systemMessage: string };
    }>;
    expect(steps[0]?.systemMessage.systemMessage).toContain("gemini-4-carbon");
    expect(steps[0]?.systemMessage.systemMessage).toContain("override=inline");
  });

  it("handles SessionStart and malformed stdin safely (fail-open)", () => {
    const dataDir = makeDataDir();
    expect(runHook({ hookEventName: "SessionStart" }, dataDir)).toEqual({});
    expect(runHook("{ broken json", dataDir)).toEqual({});
  });

  it("keeps scripts/router-hook.mjs slim (< 200 KB without @google/genai)", () => {
    const stat = fs.statSync(HOOK_SCRIPT);
    expect(stat.size).toBeLessThan(200 * 1024);
  });

  it("allows repeated 'continue' prompts when initialNumSteps advances across turns", () => {
    const dataDir = makeDataDir();

    const turn1 = runHook(
      {
        hookEventName: "PreInvocation",
        conversationId: "conv-steps",
        invocationNum: 0,
        initialNumSteps: 1,
        lastUserInput: "continue",
      },
      dataDir
    );
    expect(turn1.injectSteps).toBeDefined();

    // Exact same initialNumSteps + prompt -> debounced
    const sameTurnDuplicate = runHook(
      {
        hookEventName: "PreInvocation",
        conversationId: "conv-steps",
        invocationNum: 0,
        initialNumSteps: 1,
        lastUserInput: "continue",
      },
      dataDir
    );
    expect(sameTurnDuplicate).toEqual({});

    // Advanced initialNumSteps -> allowed again
    const turn2 = runHook(
      {
        hookEventName: "PreInvocation",
        conversationId: "conv-steps",
        invocationNum: 0,
        initialNumSteps: 2,
        lastUserInput: "continue",
      },
      dataDir
    );
    expect(turn2.injectSteps).toBeDefined();
  });

  it("fails open with {} on oversized (> 2 MB) stdin payload", () => {
    const dataDir = makeDataDir();
    const oversizedPayload = JSON.stringify({
      hookEventName: "PreInvocation",
      conversationId: "conv-big",
      invocationNum: 0,
      lastUserInput: "x".repeat(2 * 1024 * 1024 + 4096),
    });
    expect(runHook(oversizedPayload, dataDir)).toEqual({});
  });

  it("reads bounded transcript tail for live token usage and deictic context inheritance", () => {
    const dataDir = makeDataDir();
    const transcriptPath = path.join(dataDir, "transcript.jsonl");

    // Pad with > 4.5 MB of historical tool output (would previously pin Ctx:95)
    const padChunk = JSON.stringify({
      type: "GENERIC",
      content: "x".repeat(16_000),
    });
    const lines: string[] = [];
    for (let i = 0; i < 300; i++) {
      lines.push(padChunk);
    }
    lines.push(
      JSON.stringify({
        type: "USER_INPUT",
        content:
          "<USER_REQUEST>Refactor the TypeScript rate limiter middleware and circuit breaker with Vitest unit tests.</USER_REQUEST>",
      })
    );
    lines.push(
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        content:
          "Updated the middleware state machine and added concurrency edge-case tests for race conditions.",
        input_tokens: 140_000,
        cache_read_tokens: 15_000,
      })
    );
    fs.writeFileSync(transcriptPath, `${lines.join("\n")}\n`, "utf8");

    const editorial = runHook(
      {
        hookEventName: "PreInvocation",
        conversationId: "conv-tail-1",
        invocationNum: 0,
        initialNumSteps: 1,
        transcriptPath,
        lastUserInput: "make it shoter",
      },
      dataDir
    );
    const editorialMsg = (
      editorial.injectSteps as Array<{ systemMessage: { systemMessage: string } }>
    )[0]?.systemMessage.systemMessage ?? "";
    expect(editorialMsg).toContain("Tier=LITE");
    expect(editorialMsg).toContain("gemini-4-hydrogen-low");
    expect(editorialMsg).not.toContain("Ctx:95");

    const deictic = runHook(
      {
        hookEventName: "PreInvocation",
        conversationId: "conv-tail-2",
        invocationNum: 0,
        initialNumSteps: 2,
        transcriptPath,
        lastUserInput: "Can you suggest actual improvements for this?",
      },
      dataDir
    );
    const deicticMsg = (
      deictic.injectSteps as Array<{ systemMessage: { systemMessage: string } }>
    )[0]?.systemMessage.systemMessage ?? "";
    expect(deicticMsg).toMatch(/Tier=(BALANCED|FRONTIER)/);
    expect(deicticMsg).not.toContain("Ctx:95");

    const cont = runHook(
      {
        hookEventName: "PreInvocation",
        conversationId: "conv-tail-3",
        invocationNum: 0,
        initialNumSteps: 3,
        transcriptPath,
        lastUserInput: "contniue",
      },
      dataDir
    );
    const contMsg = (
      cont.injectSteps as Array<{ systemMessage: { systemMessage: string } }>
    )[0]?.systemMessage.systemMessage ?? "";
    expect(contMsg).toMatch(/Tier=(BALANCED|FRONTIER)/);
    expect(contMsg).not.toContain("Ctx:95");
  });
});
