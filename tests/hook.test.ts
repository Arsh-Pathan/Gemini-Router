import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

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
    expect(steps[0]?.systemMessage.systemMessage).toContain("gemini-3.5-flash-lite");
    expect(steps[0]?.systemMessage.metadata?.user_markdown).toContain(
      "GEMINI ROUTER"
    );
    expect(steps[0]?.systemMessage.metadata?.user_markdown).toContain(
      "GEMINI 3.5 FLASH LITE"
    );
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
});
