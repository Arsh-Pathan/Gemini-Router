import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

interface CardResult {
  selectedModel: string;
  selectedModelDisplay: string;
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

function applyTheme(ctx: ReturnType<App["getHostContext"]>) {
  if (!ctx) return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
}

function render(c: CardResult) {
  const pill = $("tier-pill");
  pill.textContent = c.tier.toUpperCase();
  pill.className = `tier-pill tier-${c.tier}`;

  $("model-title").textContent = c.selectedModelDisplay;
  $("model-sub").textContent = `${c.selectedModel}${
    c.overrideApplied ? ` · override:${c.overrideSource}` : ""
  }`;

  $("savings-val").textContent =
    c.costEstimate.savingsPercent > 0 ? `-${c.costEstimate.savingsPercent}%` : "0%";

  $("meta-score").textContent = `Score: ${c.weightedScore}/100`;
  $("meta-thinking").textContent = `Thinking: ${c.thinkingLevel}`;
  $("meta-subagent").textContent = `Subagent: ${c.subagentTarget}`;
  $("meta-tokens").textContent = `Context: ~${c.totalContextTokens.toLocaleString()} tok`;

  for (const axis of ["complexity", "reasoning", "coding", "context"] as const) {
    ($(`p-${axis}`) as HTMLProgressElement).value = c.dimensions[axis];
    $(`v-${axis}`).textContent = String(c.dimensions[axis]);
  }

  $("rationale-text").textContent = c.rationale;
  $("fallback-text").textContent =
    c.fallbackChain.length > 0
      ? `Fallback: ${c.fallbackChain.join(" → ")}`
      : "Fallback: disabled";
}

app.ontoolinput = ({ arguments: args }) => {
  const p = typeof args?.prompt === "string" ? args.prompt : "";
  if (p) {
    $("model-sub").textContent = `Routing: "${p.slice(0, 64)}${p.length > 64 ? "..." : ""}"`;
  }
};

app.ontoolresult = (result) => {
  if (result.structuredContent) {
    render(result.structuredContent as unknown as CardResult);
  }
};

app.onhostcontextchanged = (ctx) => applyTheme(ctx);

(async () => {
  await app.connect();
  applyTheme(app.getHostContext());
})();
