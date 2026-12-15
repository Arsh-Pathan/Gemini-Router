import crypto from "node:crypto";
import fs from "node:fs";
import { LightweightGeminiRouter } from "../router/lightweight.js";
import type { ClassificationResult, RoutingBadgeStyle } from "../types.js";
import { log } from "../utils/logger.js";
import { sanitizeSessionId } from "../utils/security.js";

const MAX_STDIN_BYTES = 2 * 1024 * 1024;
const STDIN_TIMEOUT_MS = 3_000;
const DEBOUNCE_WINDOW_MS = 10_000;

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
    let totalBytes = 0;
    let settled = false;

    const finish = (text: string, destroyStream = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.stdin.removeListener("data", onData);
      process.stdin.removeListener("end", onEnd);
      process.stdin.removeListener("error", onError);
      try {
        process.stdin.pause();
        if (destroyStream && typeof process.stdin.destroy === "function") {
          process.stdin.destroy();
        }
      } catch {
        // Ignore stream cleanup errors
      }
      resolve(text);
    };

    const timer = setTimeout(() => {
      log("warn", "hook_stdin_timeout", { timeoutMs: STDIN_TIMEOUT_MS });
      finish("", true);
    }, STDIN_TIMEOUT_MS);

    const onData = (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      totalBytes += buf.byteLength;
      if (totalBytes > MAX_STDIN_BYTES) {
        log("warn", "hook_stdin_exceeded", { maxBytes: MAX_STDIN_BYTES });
        finish("", true);
        return;
      }
      chunks.push(buf);
    };

    const onEnd = () => {
      finish(Buffer.concat(chunks).toString("utf8"));
    };

    const onError = () => {
      finish("");
    };

    process.stdin.on("data", onData);
    process.stdin.on("end", onEnd);
    process.stdin.on("error", onError);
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
  const modelTarget = res.agyVariantId ?? res.selectedModel;

  const lines = [
    `[Gemini Router] Tier=${res.tier.toUpperCase()} | Recommended=${modelTarget} (${res.selectedModel}) | AntigravityTier=${res.antigravityTier} | Subagent=${res.subagentTarget} | Thinking=${res.thinkingLevel} (${overrideTag}; ${dims})`,
    `Fallbacks: ${fallbackList} | Est. Savings vs Carbon: ${res.costEstimate.savingsPercent}%`,
  ];

  if (res.quotaStatusNote) {
    lines.push(`Quota: ${res.quotaStatusNote}`);
  }

  if (res.matchedRuleId) {
    lines.push(`Rule: ${res.matchedRuleId}`);
  }

  if (res.hysteresisApplied) {
    lines.push(`Hysteresis: session momentum held (${res.tier})`);
  }

  if (res.budgetAction && res.budgetAction !== "none") {
    lines.push(`Budget Policy: ${res.budgetAction}`);
  }

  if (res.substitutionNotice) {
    lines.push(`Notice: ${res.substitutionNotice}`);
  }

  lines.push(
    `Routing guidance: For delegated work, invoke subagent "${res.subagentTarget}" (model tier "${res.antigravityTier}"). For direct execution, prefer "${modelTarget}" with thinking_level="${res.thinkingLevel}".`
  );

  return lines.join("\n");
}

function renderScoreMeter(score: number): string {
  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const filled = Math.max(0, Math.min(10, Math.round(clamped / 10)));
  return `${"█".repeat(filled)}${"░".repeat(10 - filled)}`;
}

function formatUserBadge(
  res: ClassificationResult,
  style: RoutingBadgeStyle = "card"
): string {
  const modeLabel = res.overrideApplied
    ? `OVERRIDE ${res.overrideSource.toUpperCase()}`
    : "AUTO";

  if (style === "compact") {
    const compactMode = res.overrideApplied
      ? modeLabel
      : `AUTO (${res.weightedScore}/100)`;
    const savings =
      res.costEstimate.savingsPercent > 0
        ? ` · ${res.costEstimate.savingsPercent}% EST. SAVINGS`
        : "";
    const quota = res.quotaStatusNote
      ? ` · ${res.quotaStatusNote.toUpperCase()}`
      : "";
    return `**GEMINI ROUTER** · ${res.selectedModelDisplay} · ${res.tier.toUpperCase()} · THINKING ${res.thinkingLevel.toUpperCase()} · ${compactMode}${savings}${quota}`;
  }

  const alertTag =
    (res.budgetAction && res.budgetAction !== "none") ||
    /0%|disabled|skipped/i.test(res.quotaStatusNote ?? "")
      ? "[!WARNING]"
      : res.tier === "lite" || res.costEstimate.savingsPercent >= 50
        ? "[!TIP]"
        : "[!NOTE]";

  const headerParts = [
    `**GEMINI ROUTER**`,
    `**\`${res.selectedModelDisplay}\`**`,
    `\`${res.tier.toUpperCase()}\``,
    `\`THINKING ${res.thinkingLevel.toUpperCase()}\``,
  ];
  if (res.hysteresisApplied) {
    headerParts.push("`HYSTERESIS`");
  }
  if (res.matchedRuleId) {
    const ruleLabel = res.matchedRuleId
      .replace(/[-_:]+/g, " ")
      .replace(/\s+/g, " ")
      .toUpperCase();
    headerParts.push(`\`RULE ${ruleLabel}\``);
  }

  const meter = renderScoreMeter(res.weightedScore);
  const dimStrip = `\`C ${res.dimensions.complexity}\` \`R ${res.dimensions.reasoning}\` \`CODE ${res.dimensions.coding}\` \`CTX ${res.dimensions.context}\``;
  const telemetryParts = [
    `\`${modeLabel}\` **${res.weightedScore}**/100 \`${meter}\``,
    dimStrip,
  ];
  if (res.costEstimate.savingsPercent > 0) {
    telemetryParts.push(`**${res.costEstimate.savingsPercent}% SAVED**`);
  }
  if (res.quotaStatusNote) {
    const cleanQuota = res.quotaStatusNote
      .replace(/[-_=]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .toUpperCase();
    if (cleanQuota) {
      telemetryParts.push(`\`${cleanQuota}\``);
    }
  }
  telemetryParts.push(`[Overview & Settings](customization://gemini-router)`);

  return `> ${alertTag}\n> ${headerParts.join(" · ")}\n> ${telemetryParts.join(" · ")}`;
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
  } catch (err) {
    log("warn", "hook_invalid_json", { error: err });
    process.stdout.write("{}\n");
    return;
  }

  const eventName = payload.hookEventName ?? "";

  if (eventName === "SessionStart") {
    try {
      const router = new LightweightGeminiRouter();
      router.store.pruneExpiredState();
      if (process.env.GEMINI_ROUTER_SYNC_ON_SESSION_START === "1") {
        const {
          syncLiveModels,
          syncLiveUsage,
          isCacheStale,
          DEFAULT_MODEL_CACHE_TTL_MS,
          DEFAULT_USAGE_CACHE_TTL_MS,
        } = await import("../catalog/sync.js");
        const prefs = router.getPreferences();
        if (prefs.autoSyncModels !== false) {
          const mCache = router.store.getModelCache();
          const uCache = router.store.getUsageSnapshot();
          const tasks: Promise<unknown>[] = [];
          if (!mCache || isCacheStale(mCache.fetchedAt, DEFAULT_MODEL_CACHE_TTL_MS)) {
            tasks.push(
              syncLiveModels({ source: prefs.catalogSource ?? "antigravity" }).then((m) => {
                if (m) router.store.saveModelCache(m);
              })
            );
          }
          if (!uCache || isCacheStale(uCache.fetchedAt, DEFAULT_USAGE_CACHE_TTL_MS)) {
            tasks.push(
              syncLiveUsage().then((u) => {
                if (u) router.store.saveUsageSnapshot(u);
              })
            );
          }
          if (tasks.length > 0) {
            await Promise.race([
              Promise.all(tasks),
              new Promise<void>((r) => setTimeout(r, 1_500)),
            ]);
          }
        }
      }
    } catch (err) {
      log("warn", "hook_session_start_prune_failed", { error: err });
    }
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

  const router = new LightweightGeminiRouter();
  const prefs = router.getPreferences();

  const conversationId = sanitizeSessionId(payload.conversationId) ?? "default";
  const stepKey =
    typeof payload.initialNumSteps === "number" && Number.isFinite(payload.initialNumSteps)
      ? String(payload.initialNumSteps)
      : "no-step";
  const promptHash = crypto
    .createHash("sha256")
    .update(`${stepKey}::${prompt}`)
    .digest("hex");

  let shouldDebounce = false;
  router.store.updateHookStateAtomic((hookState) => {
    const prevEntry = Object.prototype.hasOwnProperty.call(hookState, conversationId)
      ? hookState[conversationId]
      : undefined;

    if (prevEntry?.lastPromptHash === promptHash) {
      if (stepKey !== "no-step") {
        shouldDebounce = true;
        return hookState;
      }
      const ageMs = Date.now() - Date.parse(prevEntry.updatedAt);
      if (!Number.isNaN(ageMs) && ageMs < DEBOUNCE_WINDOW_MS) {
        shouldDebounce = true;
        return hookState;
      }
    }
    return {
      ...hookState,
      [conversationId]: {
        lastPromptHash: promptHash,
        updatedAt: new Date().toISOString(),
      },
    };
  });

  if (shouldDebounce) {
    process.stdout.write("{}\n");
    return;
  }

  const transcriptBytes = getTranscriptBytes(payload.transcriptPath);
  const result = await router.classifyLocal(
    {
      prompt,
      transcriptBytes,
      sessionId: conversationId,
    },
    {
      recordTelemetry: true,
      source: "hook",
    }
  );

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
      user_markdown: formatUserBadge(result, prefs.badgeStyle ?? "card"),
    };
  }

  const output = {
    injectSteps: [{ systemMessage: systemMessagePayload }],
    terminationBehavior: "",
  };

  process.stdout.write(`${JSON.stringify(output)}\n`);
}

main().catch((err) => {
  // Log diagnostic info strictly to stderr and fail open on stdout
  log("error", "hook_fatal_fail_open", { error: err });
  process.stdout.write("{}\n");
  process.exit(0);
});
