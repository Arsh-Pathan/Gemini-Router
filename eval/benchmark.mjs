import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const TIERS = ["lite", "balanced", "frontier", "deep"];
const DATASET_PATH = path.resolve(process.cwd(), "eval/dataset.json");

async function loadLiveModules() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gemini-router-eval-"));
  const outFile = path.join(tmpDir, "bundle.mjs");
  const entrySource = `
    export { classifyPromptCore } from "./src/classifier/engine.ts";
    export { parseInlineDirectives, resolveEffectiveOverride } from "./src/router/overrides.ts";
    export { createDefaultPreferences } from "./src/router/preferences.ts";
  `;

  await build({
    stdin: {
      contents: entrySource,
      resolveDir: process.cwd(),
      loader: "ts",
    },
    bundle: true,
    platform: "node",
    format: "esm",
    outfile: outFile,
    logLevel: "silent",
  });

  const mod = await import(pathToFileURL(outFile).href);
  return {
    mod,
    cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
  };
}

function percentile(sortedValues, p) {
  if (sortedValues.length === 0) return 0;
  const idx = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedValues.length) - 1)
  );
  return sortedValues[idx];
}

function formatMatrix(matrix) {
  const header = ["actual \\ pred", ...TIERS].map((s) => s.padEnd(13)).join(" | ");
  const divider = "-".repeat(header.length);
  const rows = TIERS.map((actual) => {
    const cells = TIERS.map((pred) => String(matrix[actual][pred]).padEnd(13));
    return [actual.padEnd(13), ...cells].join(" | ");
  });
  return [header, divider, ...rows].join("\n");
}

async function main() {
  const dataset = JSON.parse(fs.readFileSync(DATASET_PATH, "utf8"));
  const { mod, cleanup } = await loadLiveModules();

  try {
    const prefs = mod.createDefaultPreferences("balanced");
    const matrix = Object.fromEntries(
      TIERS.map((t) => [t, Object.fromEntries(TIERS.map((p) => [p, 0]))])
    );

    const latenciesMs = [];
    const failures = [];
    const overrideFailures = [];
    let correct = 0;

    // Warm-up JIT before timing
    for (let i = 0; i < 5; i++) {
      const sample = dataset[i];
      const inline = mod.parseInlineDirectives(sample.prompt);
      const resolved = mod.resolveEffectiveOverride({
        inline,
        storeData: { sessions: {} },
      });
      mod.classifyPromptCore({
        input: { prompt: sample.prompt },
        cleanedPrompt: inline.cleanedPrompt,
        prefs,
        resolvedOverride: resolved,
      });
    }

    for (const item of dataset) {
      const momentum = item.previousMomentum
        ? { ...item.previousMomentum, updatedAt: new Date().toISOString() }
        : undefined;

      const t0 = performance.now();
      const inline = mod.parseInlineDirectives(item.prompt);
      const resolvedOverride = mod.resolveEffectiveOverride({
        inline,
        storeData: { sessions: {} },
      });
      const result = mod.classifyPromptCore({
        input: {
          prompt: item.prompt,
          contextTokens: item.contextTokens,
          attachedFiles: item.attachedFiles,
        },
        cleanedPrompt: inline.cleanedPrompt,
        prefs,
        resolvedOverride,
        sessionMomentum: momentum,
      });
      const elapsed = performance.now() - t0;
      latenciesMs.push(elapsed);

      matrix[item.expectedTier][result.tier] += 1;

      if (result.tier === item.expectedTier) {
        correct += 1;
      } else {
        failures.push({
          id: item.id,
          category: item.category,
          expected: item.expectedTier,
          predicted: result.tier,
          score: result.weightedScore,
          dims: result.dimensions,
        });
      }

      if (
        item.expectedCleanedPrompt !== undefined &&
        inline.cleanedPrompt !== item.expectedCleanedPrompt
      ) {
        overrideFailures.push({
          id: item.id,
          field: "cleanedPrompt",
          expected: item.expectedCleanedPrompt,
          actual: inline.cleanedPrompt,
        });
      }
      if (
        item.expectedModel !== undefined &&
        result.selectedModel !== item.expectedModel
      ) {
        overrideFailures.push({
          id: item.id,
          field: "selectedModel",
          expected: item.expectedModel,
          actual: result.selectedModel,
        });
      }
    }

    const total = dataset.length;
    const accuracy = total > 0 ? correct / total : 0;
    const deepToLite = matrix.deep.lite;

    const sortedLat = [...latenciesMs].sort((a, b) => a - b);
    const p50Ms = percentile(sortedLat, 50);
    const p95Ms = percentile(sortedLat, 95);
    const p99Ms = percentile(sortedLat, 99);

    const perTierMetrics = {};
    for (const tier of TIERS) {
      const tp = matrix[tier][tier];
      const fp = TIERS.reduce(
        (sum, actual) => (actual === tier ? sum : sum + matrix[actual][tier]),
        0
      );
      const fn = TIERS.reduce(
        (sum, pred) => (pred === tier ? sum : sum + matrix[tier][pred]),
        0
      );
      const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
      const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
      const f1 =
        precision + recall > 0
          ? (2 * precision * recall) / (precision + recall)
          : 0;
      perTierMetrics[tier] = {
        precision: Number(precision.toFixed(4)),
        recall: Number(recall.toFixed(4)),
        f1: Number(f1.toFixed(4)),
        support: tp + fn,
      };
    }

    console.log("=== Gemini Router Offline Benchmark ===");
    console.log(
      `Prompts: ${total} | Correct: ${correct} | Accuracy: ${(accuracy * 100).toFixed(2)}%`
    );
    console.log(
      `Severe under-routing (deep -> lite): ${deepToLite} | Override/Indent failures: ${overrideFailures.length}`
    );
    console.log(
      `Latency (ms): p50=${p50Ms.toFixed(3)} | p95=${p95Ms.toFixed(3)} | p99=${p99Ms.toFixed(3)}`
    );
    console.log("\nConfusion Matrix (rows=actual, cols=predicted):");
    console.log(formatMatrix(matrix));
    console.log("\nPer-Tier Precision / Recall / F1:");
    console.log(JSON.stringify(perTierMetrics, null, 2));

    if (failures.length > 0) {
      console.log("\nMisclassifications:");
      console.log(JSON.stringify(failures, null, 2));
    }
    if (overrideFailures.length > 0) {
      console.log("\nOverride / Indentation Failures:");
      console.log(JSON.stringify(overrideFailures, null, 2));
    }

    const gatesPassed =
      accuracy >= 0.9 &&
      deepToLite === 0 &&
      p99Ms < 15 &&
      overrideFailures.length === 0;

    if (!gatesPassed) {
      console.error("\nBENCHMARK GATE FAILED!");
      process.exitCode = 1;
    } else {
      console.log("\nALL BENCHMARK GATES PASSED.");
    }
  } finally {
    cleanup();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
