import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

interface CardResult {
  selectedModel: string;
  selectedModelDisplay: string;
  agyVariantId?: string;
  quotaStatusNote?: string;
  tier: string;
  thinkingLevel: string;
  subagentTarget: string;
  weightedScore: number;
  totalContextTokens: number;
  overrideApplied: boolean;
  overrideSource: string;
  dimensions: {
    complexity: number;
    reasoning: number;
    coding: number;
    context: number;
  };
  fallbackChain: string[];
  rationale: string;
  costEstimate: {
    savingsPercent: number;
  };
}

const app = new App({ name: "Gemini Router Card", version: "1.0.0" }, {});

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing #${id}`);
  return el;
}

function formatTitleCase(value: string): string {
  const cleaned = value.trim().replace(/[-_]+/g, " ").replace(/\s+/g, " ");
  if (!cleaned) return "";
  return cleaned
    .split(" ")
    .map((word) => {
      if (/^(ai|api|usd|tok|mcp|agy)$/i.test(word)) return word.toUpperCase();
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    })
    .join(" ");
}

function formatUpperNoHyphens(value: string): string {
  return value.trim().replace(/[-_]+/g, " ").replace(/\s+/g, " ").toUpperCase();
}

function applyTheme(ctx: ReturnType<App["getHostContext"]>) {
  if (!ctx) return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
}

function render(c: CardResult) {
  const pill = $("tier-pill");
  pill.textContent = formatTitleCase(c.tier);
  pill.className = `tier-pill tier-${c.tier}`;

  $("model-title").textContent = formatUpperNoHyphens(
    c.selectedModelDisplay || c.selectedModel
  );
  const variantLabel = c.agyVariantId
    ? ` · ${formatUpperNoHyphens(c.agyVariantId)}`
    : "";
  $("model-sub").textContent = c.overrideApplied
    ? `Override ${formatTitleCase(c.overrideSource)}${variantLabel}`
    : `Antigravity Auto Routed${variantLabel}`;

  $("savings-val").textContent =
    c.costEstimate.savingsPercent > 0 ? `-${c.costEstimate.savingsPercent}%` : "0%";

  $("meta-score").textContent = `Score: ${c.weightedScore}/100`;
  $("meta-thinking").textContent = `Thinking: ${formatTitleCase(c.thinkingLevel)}`;
  $("meta-subagent").textContent = `Subagent: ${formatTitleCase(c.subagentTarget)}`;
  $("meta-tokens").textContent = `Context: ~${c.totalContextTokens.toLocaleString()} tok`;

  for (const axis of ["complexity", "reasoning", "coding", "context"] as const) {
    const val = Math.max(0, Math.min(100, c.dimensions[axis]));
    $(`p-${axis}`).style.width = `${val}%`;
    $(`v-${axis}`).textContent = String(val);
  }

  $("rationale-text").textContent = c.rationale;
  const fbText =
    c.fallbackChain.length > 0
      ? `Fallback: ${c.fallbackChain.map(formatUpperNoHyphens).join(" → ")}`
      : "Fallback: Disabled";
  const quotaSuffix = c.quotaStatusNote
    ? ` · Quota: ${formatTitleCase(c.quotaStatusNote)}`
    : "";
  $("fallback-text").textContent = `${fbText}${quotaSuffix}`;
}

app.ontoolinput = ({ arguments: args }) => {
  const p = typeof args?.prompt === "string" ? args.prompt : "";
  if (p) {
    $("model-sub").textContent = `Routing: "${p.slice(0, 60)}${p.length > 60 ? "..." : ""}"`;
  }
};

app.ontoolresult = (result) => {
  if (result.structuredContent) {
    render(result.structuredContent as unknown as CardResult);
  }
};

app.onhostcontextchanged = (ctx) => applyTheme(ctx);

(async () => {
  try {
    await app.connect();
    applyTheme(app.getHostContext());
  } catch (err) {
    console.error("Gemini Router Card connection error:", err);
  }
})();
