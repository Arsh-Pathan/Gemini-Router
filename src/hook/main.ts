import crypto from "node:crypto";
import fs from "node:fs";
import { GeminiRouter } from "../router/index.js";
import type { ClassificationResult } from "../types.js";

interface HookInputPayload {
  hookEventName?: string;
  conversationId?: string;
  invocationNum?: number;
  initialNumSteps?: number;
  transcriptPath?: string;
  modelName?: string;
  lastUserInput?: string;
  cwd?: string;
}

function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    process.stdin.on("data", (chunk: Buffer | string) => {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    });
    process.stdin.on("end", () => {
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    process.stdin.on("error", () => {
      resolve("");
    });
  });
}

function getTranscriptBytes(transcriptPath?: string): number {
  if (!transcriptPath) return 0;
  try {
    const stat = fs.statSync(transcriptPath);
    return stat.isFile() ? stat.size : 0;
  } catch {
    return 0;
  }
}

function formatHookSystemMessage(res: ClassificationResult): string {
  const overrideTag = res.overrideApplied
    ? `override=${res.overrideSource}`
    : `auto-score=${res.weightedScore}/100`;
  const dims = `C:${res.dimensions.complexity} R:${res.dimensions.reasoning} Code:${res.dimensions.coding} Ctx:${res.dimensions.context}`;
  const fallbackList =
    res.fallbackChain.length > 0 ? res.fallbackChain.join(" -> ") : "none";

  const lines = [
    `[Gemini Router] Tier=${res.tier.toUpperCase()} | Recommended=${res.selectedModel} | AntigravityTier=${res.antigravityTier} | Subagent=${res.subagentTarget} | Thinking=${res.thinkingLevel} (${overrideTag}; ${dims})`,
    `Fallbacks: ${fallbackList} | Est. Savings vs Carbon: ${res.costEstimate.savingsPercent}%`,
  ];

  if (res.substitutionNotice) {
    lines.push(`Notice: ${res.substitutionNotice}`);
  }

  lines.push(
    `Routing guidance: For delegated work, invoke subagent "${res.subagentTarget}" (model tier "${res.antigravityTier}"). For direct API execution, use "${res.selectedModel}" with thinking_level="${res.thinkingLevel}".`
  );

  return lines.join("\n");
}

function formatUserBadge(res: ClassificationResult): string {
  const modeLabel = res.overrideApplied
    ? `OVERRIDE ${res.overrideSource.toUpperCase()}`
    : `AUTO (${res.weightedScore}/100)`;
  const savings =
    res.costEstimate.savingsPercent > 0
      ? ` · ${res.costEstimate.savingsPercent}% EST. SAVINGS`
      : "";
  return `**GEMINI ROUTER** · ${res.selectedModelDisplay} · ${res.tier.toUpperCase()} · THINKING ${res.thinkingLevel.toUpperCase()} · ${modeLabel}${savings}`;
}

async function main(): Promise<void> {
  const raw = await readStdin();
  if (!raw.trim()) {
    process.stdout.write("{}\n");
    return;
  }

  let payload: HookInputPayload;
  try {
    payload = JSON.parse(raw) as HookInputPayload;
  } catch {
    process.stdout.write("{}\n");
    return;
  }

  const eventName = payload.hookEventName ?? "";

  if (eventName === "SessionStart") {
    process.stdout.write("{}\n");
    return;
  }

  if (eventName !== "PreInvocation") {
    process.stdout.write("{}\n");
    return;
  }

  // Only route on the first model call of a user turn
  if (typeof payload.invocationNum === "number" && payload.invocationNum !== 0) {
    process.stdout.write("{}\n");
    return;
  }

  const prompt = (payload.lastUserInput ?? "").trim();
  if (!prompt) {
    process.stdout.write("{}\n");
    return;
  }

  const router = new GeminiRouter();
  const prefs = router.getPreferences();

  const conversationId = payload.conversationId || "default";
  const promptHash = crypto.createHash("sha256").update(prompt).digest("hex");
  const hookState = router.store.getHookState();
  if (hookState[conversationId]?.lastPromptHash === promptHash) {
    process.stdout.write("{}\n");
    return;
  }

  const transcriptBytes = getTranscriptBytes(payload.transcriptPath);
  const result = await router.classify(
    {
      prompt,
      transcriptBytes,
      sessionId: conversationId,
    },
    {
      recordTelemetry: true,
      source: "hook",
      skipHybridApi: true,
    }
  );

  hookState[conversationId] = {
    lastPromptHash: promptHash,
    updatedAt: new Date().toISOString(),
  };
  router.store.saveHookState(hookState);

  if (!prefs.hookAutoInject) {
    process.stdout.write("{}\n");
    return;
  }

  const systemMessagePayload: {
    systemMessage: string;
    metadata?: { user_markdown: string };
  } = {
    systemMessage: formatHookSystemMessage(result),
  };

  if (prefs.showRoutingBadge) {
    systemMessagePayload.metadata = {
      user_markdown: formatUserBadge(result),
    };
  }

  const output = {
    injectSteps: [{ systemMessage: systemMessagePayload }],
    terminationBehavior: "",
  };

  process.stdout.write(`${JSON.stringify(output)}\n`);
}

main().catch(() => {
  // Always fail open so hooks never block the agent loop
  process.stdout.write("{}\n");
  process.exit(0);
});
