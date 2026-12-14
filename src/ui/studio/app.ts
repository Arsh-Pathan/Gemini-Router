import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

interface ClassificationPayload {
  promptPreview: string;
  cleanedPrompt: string;
  totalContextTokens: number;
  dimensions: {
    complexity: number;
    reasoning: number;
    coding: number;
    context: number;
  };
  weightedScore: number;
  signals: Array<{ dimension: string; label: string; impact: number }>;
  tier: string;
  selectedModel: string;
  selectedModelDisplay: string;
  subagentTarget: string;
  thinkingLevel: string;
  confidence: number;
  overrideApplied: boolean;
  overrideSource: string;
  fallbackChain: string[];
  rationale: string;
  costEstimate: {
    selectedModelCostUsd: number;
    baselineCarbonCostUsd: number;
    savingsPercent: number;
  };
}

interface StudioState {
  preferences: {
    preset: string;
    weights: { complexity: number; reasoning: number; coding: number; context: number };
    thresholds: { balanced: number; frontier: number; deep: number };
    freeTierOnly: boolean;
    hookAutoInject: boolean;
    showRoutingBadge: boolean;
    allowFallbackOnOverride: boolean;
  };
  overrides: {
    global?: { model?: string; tier?: string } | null;
    sessions: Record<string, { model?: string; tier?: string }>;
  };
  circuits: Record<
    string,
    {
      state: string;
      consecutiveFailures: number;
      totalSuccesses: number;
      totalFailures: number;
      lastError?: string;
    }
  >;
  analytics: {
    totalRouted: number;
    averageScore: number;
    fallbackRatePercent: number;
    averageSavingsPercent: number;
    modelDistribution: Record<string, number>;
    recentDecisions: Array<{
      promptPreview: string;
      executedModel: string;
      weightedScore: number;
      savingsPercent: number;
    }>;
  };
  hasApiKey: boolean;
  initialTab?: string;
  initialClassification?: ClassificationPayload | null;
}

const SAMPLE_PROMPTS: Record<string, string> = {
  simple: "Summarize what an HTTP 429 status code means in 2 short bullet points.",
  coding:
    "Implement a TypeScript rate limiter middleware with sliding window counters and unit tests in Vitest.",
  proof:
    "Prove linearizability and diagnose potential race conditions in a Redis-backed distributed lock with background TTL renewal, then provide a threat model.",
};

const app = new App({ name: "Gemini Router Studio", version: "1.0.0" }, {});
let latestClassification: ClassificationPayload | null = null;
let currentState: StudioState | null = null;
let themeMode: "auto" | "obsidian" | "light" = "auto";

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el;
}

/** Formats any model, provider, subagent, or preset identifier in CAPITAL LETTERS WITHOUT HYPHENS. */
function formatUpperNoHyphens(value: string): string {
  return value.trim().replace(/[-_]+/g, " ").replace(/\s+/g, " ").toUpperCase();
}

function applyContextTheme(ctx: ReturnType<App["getHostContext"]>) {
  if (!ctx) return;
  if (themeMode === "auto") {
    if (ctx.theme) applyDocumentTheme(ctx.theme);
    if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  }
}

function setThemeChoice(choice: "auto" | "obsidian" | "light") {
  themeMode = choice;
  const root = document.documentElement;
  if (choice === "auto") {
    root.removeAttribute("data-theme");
    applyContextTheme(app.getHostContext());
  } else {
    root.setAttribute("data-theme", choice);
  }
  for (const btn of document.querySelectorAll<HTMLButtonElement>(".theme-btn")) {
    btn.classList.toggle("active", btn.dataset.themeChoice === choice);
  }
}

function switchTab(tabId: string) {
  const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  const panels = Array.from(document.querySelectorAll<HTMLElement>('[role="tabpanel"]'));

  for (const tab of tabs) {
    const selected = tab.id === `tab-${tabId}`;
    tab.setAttribute("aria-selected", selected ? "true" : "false");
    tab.tabIndex = selected ? 0 : -1;
  }
  for (const panel of panels) {
    const active = panel.id === `panel-${tabId}`;
    if (active) {
      panel.removeAttribute("hidden");
      panel.tabIndex = 0;
    } else {
      panel.setAttribute("hidden", "");
      panel.tabIndex = -1;
    }
  }
}

function renderClassification(c: ClassificationPayload) {
  latestClassification = c;
  const badge = $("decision-tier-badge");
  badge.textContent = formatUpperNoHyphens(c.tier);
  badge.className = `tier-badge tier-${c.tier}`;

  $("decision-model").textContent = formatUpperNoHyphens(
    c.selectedModelDisplay || c.selectedModel
  );
  $("decision-meta").textContent = c.overrideApplied
    ? `OVERRIDE ${formatUpperNoHyphens(c.overrideSource)}`
    : `CONFIDENCE ${Math.round(c.confidence * 100)}%`;

  const savingsEl = $("decision-savings");
  savingsEl.textContent =
    c.costEstimate.savingsPercent > 0
      ? `-${c.costEstimate.savingsPercent}%`
      : "0% BASELINE";

  $("pipe-tokens").textContent = c.totalContextTokens.toLocaleString();
  $("pipe-score").textContent = `${c.weightedScore}/100`;
  $("pipe-subagent").textContent = formatUpperNoHyphens(c.subagentTarget);
  $("pipe-thinking").textContent = formatUpperNoHyphens(c.thinkingLevel);

  for (const axis of ["complexity", "reasoning", "coding", "context"] as const) {
    const val = c.dimensions[axis];
    ($(`bar-${axis}`) as HTMLProgressElement).value = val;
    $(`val-${axis}`).textContent = String(val);
  }

  const signalsEl = $("decision-signals");
  signalsEl.replaceChildren();
  for (const sig of c.signals.slice(0, 5)) {
    const span = document.createElement("span");
    span.className = "signal-tag";
    const sign = sig.impact >= 0 ? "+" : "";
    span.textContent = `${sig.label} (${sign}${sig.impact})`;
    signalsEl.appendChild(span);
  }

  $("decision-rationale").textContent = c.rationale;
  $("decision-fallback").textContent =
    c.fallbackChain.length > 0
      ? c.fallbackChain.map(formatUpperNoHyphens).join(" → ")
      : "DISABLED";

  const attachBtn = $("btn-attach-ctx") as HTMLButtonElement;
  const caps = app.getHostCapabilities();
  attachBtn.hidden = !caps?.updateModelContext;
}

function renderState(state: StudioState) {
  currentState = state;

  const activeOvr = state.overrides.global?.model || state.overrides.global?.tier;
  $("pill-mode").textContent = activeOvr
    ? `PINNED: ${formatUpperNoHyphens(activeOvr)}`
    : "AUTO ROUTING";
  $("pill-preset").textContent = formatUpperNoHyphens(state.preferences.preset);
  $("pill-api").textContent = state.hasApiKey
    ? "LIVE GEMINI API READY"
    : "LOCAL / DRY RUN READY";

  // Model picker active checkmark
  const scope = ($("override-scope") as HTMLSelectElement).value;
  const rule =
    scope === "global" ? state.overrides.global : state.overrides.sessions.default;
  const currentModel = rule?.model ?? "";
  for (const btn of document.querySelectorAll<HTMLButtonElement>(".picker-row")) {
    btn.classList.toggle("active", (btn.dataset.model ?? "") === currentModel);
  }

  // Preset buttons
  for (const btn of document.querySelectorAll<HTMLButtonElement>(".preset-btn")) {
    btn.classList.toggle("active", btn.dataset.preset === state.preferences.preset);
  }

  // Weights & thresholds
  const w = state.preferences.weights;
  const setSlider = (id: string, val: number) => {
    ($(`w-${id}`) as HTMLInputElement).value = String(Math.round(val * 100));
    $(`w-${id}-val`).textContent = `${Math.round(val * 100)}%`;
  };
  setSlider("complexity", w.complexity);
  setSlider("reasoning", w.reasoning);
  setSlider("coding", w.coding);
  setSlider("context", w.context);

  ($("t-balanced") as HTMLInputElement).value = String(state.preferences.thresholds.balanced);
  ($("t-frontier") as HTMLInputElement).value = String(state.preferences.thresholds.frontier);
  ($("t-deep") as HTMLInputElement).value = String(state.preferences.thresholds.deep);

  ($("chk-free-tier") as HTMLInputElement).checked = state.preferences.freeTierOnly;
  ($("chk-hook-inject") as HTMLInputElement).checked = state.preferences.hookAutoInject;
  ($("chk-badge") as HTMLInputElement).checked = state.preferences.showRoutingBadge;
  ($("chk-fallback-ovr") as HTMLInputElement).checked =
    state.preferences.allowFallbackOnOverride;

  // Circuits (safe DOM nodes, uppercase hyphen-free model names)
  const circuitEl = $("circuit-list");
  circuitEl.replaceChildren();
  for (const [model, rec] of Object.entries(state.circuits)) {
    const row = document.createElement("div");
    row.className = "circuit-item";

    const info = document.createElement("div");
    const nameEl = document.createElement("strong");
    nameEl.className = "mono";
    nameEl.textContent = formatUpperNoHyphens(model);

    const metaEl = document.createElement("div");
    metaEl.className = "model-meta";
    const errSuffix = rec.lastError ? ` · ${rec.lastError.slice(0, 48)}` : "";
    metaEl.textContent = `OK: ${rec.totalSuccesses} · FAIL: ${rec.totalFailures}${errSuffix}`;
    info.append(nameEl, metaEl);

    const stateEl = document.createElement("span");
    stateEl.className = `mono state-${rec.state}`;
    const stateStrong = document.createElement("strong");
    stateStrong.textContent = formatUpperNoHyphens(rec.state);
    stateEl.appendChild(stateStrong);

    row.append(info, stateEl);
    circuitEl.appendChild(row);
  }

  // Analytics
  const a = state.analytics;
  $("kpi-total").textContent = String(a.totalRouted);
  $("kpi-score").textContent = `${a.averageScore}/100`;
  $("kpi-savings").textContent = `${a.averageSavingsPercent}%`;
  $("kpi-fallback").textContent = `${a.fallbackRatePercent}%`;

  const distEl = $("model-dist");
  distEl.replaceChildren();
  const maxCount = Math.max(1, ...Object.values(a.modelDistribution));
  for (const [model, count] of Object.entries(a.modelDistribution)) {
    const row = document.createElement("div");
    row.className = "dist-row";
    const label = document.createElement("span");
    label.className = "mono";
    label.textContent = formatUpperNoHyphens(model);
    const prog = document.createElement("progress");
    prog.max = maxCount;
    prog.value = count;
    const num = document.createElement("span");
    num.className = "mono";
    num.textContent = String(count);
    row.append(label, prog, num);
    distEl.appendChild(row);
  }

  const tbody = $("history-tbody");
  tbody.replaceChildren();
  if (a.recentDecisions.length === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 4;
    td.className = "help-text";
    td.textContent = "No routing decisions recorded yet.";
    tr.appendChild(td);
    tbody.appendChild(tr);
  } else {
    for (const item of a.recentDecisions.slice(0, 15)) {
      const tr = document.createElement("tr");
      const tdPrompt = document.createElement("td");
      tdPrompt.textContent = item.promptPreview;
      const tdModel = document.createElement("td");
      tdModel.className = "mono";
      tdModel.textContent = formatUpperNoHyphens(item.executedModel);
      const tdScore = document.createElement("td");
      tdScore.className = "mono";
      tdScore.textContent = String(item.weightedScore);
      const tdSav = document.createElement("td");
      tdSav.className = "mono";
      tdSav.textContent = `${item.savingsPercent}%`;
      tr.append(tdPrompt, tdModel, tdScore, tdSav);
      tbody.appendChild(tr);
    }
  }
}

async function refreshState() {
  const res = await app.callServerTool({ name: "app_get_state", arguments: {} });
  if (res.structuredContent) {
    renderState(res.structuredContent as unknown as StudioState);
  }
}

async function runClassification() {
  const prompt = ($("prompt-input") as HTMLTextAreaElement).value.trim();
  if (!prompt) return;
  const ctxTokens = Number(($("ctx-slider") as HTMLInputElement).value);
  const res = await app.callServerTool({
    name: "app_test_prompt",
    arguments: {
      prompt,
      contextTokens: ctxTokens > 0 ? ctxTokens : undefined,
      recordTelemetry: true,
    },
  });
  const sc = res.structuredContent as
    | { classification?: ClassificationPayload; analytics?: StudioState["analytics"] }
    | undefined;
  if (sc?.classification) {
    renderClassification(sc.classification);
  }
  if (sc?.analytics && currentState) {
    renderState({ ...currentState, analytics: sc.analytics });
  }
}

function wireEvents() {
  for (const btn of document.querySelectorAll<HTMLButtonElement>(".theme-btn")) {
    btn.addEventListener("click", () => {
      const choice = (btn.dataset.themeChoice ?? "auto") as
        | "auto"
        | "obsidian"
        | "light";
      setThemeChoice(choice);
    });
  }

  const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  tabs.forEach((tab, idx) => {
    const id = tab.id.replace("tab-", "");
    tab.addEventListener("click", () => switchTab(id));
    tab.addEventListener("keydown", (e) => {
      let nextIdx = -1;
      if (e.key === "ArrowRight") nextIdx = (idx + 1) % tabs.length;
      if (e.key === "ArrowLeft") nextIdx = (idx - 1 + tabs.length) % tabs.length;
      if (e.key === "Home") nextIdx = 0;
      if (e.key === "End") nextIdx = tabs.length - 1;
      if (nextIdx >= 0) {
        e.preventDefault();
        const target = tabs[nextIdx];
        if (target) {
          target.focus();
          switchTab(target.id.replace("tab-", ""));
        }
      }
    });
  });

  for (const btn of document.querySelectorAll<HTMLButtonElement>(".chip-btn")) {
    btn.addEventListener("click", () => {
      const key = btn.dataset.sample ?? "simple";
      ($("prompt-input") as HTMLTextAreaElement).value = SAMPLE_PROMPTS[key] ?? "";
      void runClassification();
    });
  }

  $("ctx-slider").addEventListener("input", (e) => {
    const val = Number((e.target as HTMLInputElement).value);
    $("ctx-value").textContent = val > 0 ? val.toLocaleString() : "AUTO";
  });

  $("btn-analyze").addEventListener("click", () => void runClassification());

  $("btn-attach-ctx").addEventListener("click", async () => {
    if (!latestClassification) return;
    await app.updateModelContext({
      content: [
        {
          type: "text",
          text: `Gemini Router Plan: model=${latestClassification.selectedModel}, tier=${latestClassification.tier}, thinking=${latestClassification.thinkingLevel}, subagent=${latestClassification.subagentTarget}`,
          _meta: {
            "com.google.antigravity/ui": {
              label: `Route -> ${formatUpperNoHyphens(latestClassification.selectedModelDisplay)}`,
            },
          },
        } as unknown as { type: "text"; text: string },
      ],
    });
  });

  $("override-scope").addEventListener("change", () => {
    if (currentState) renderState(currentState);
  });

  for (const btn of document.querySelectorAll<HTMLButtonElement>(".picker-row")) {
    btn.addEventListener("click", async () => {
      const model = btn.dataset.model ?? "";
      const scope = ($("override-scope") as HTMLSelectElement).value as
        | "global"
        | "session";
      await app.callServerTool({
        name: "app_set_override",
        arguments: model ? { scope, model } : { scope, clear: true },
      });
      await refreshState();
      if (($("prompt-input") as HTMLTextAreaElement).value.trim()) {
        await runClassification();
      }
    });
  }

  for (const btn of document.querySelectorAll<HTMLButtonElement>(".preset-btn")) {
    btn.addEventListener("click", async () => {
      const preset = btn.dataset.preset ?? "balanced";
      await app.callServerTool({
        name: "app_save_preferences",
        arguments: { patch: { preset } },
      });
      $("prefs-status").textContent = `Applied preset: ${formatUpperNoHyphens(preset)}`;
      await refreshState();
    });
  }

  for (const axis of ["complexity", "reasoning", "coding", "context"]) {
    $(`w-${axis}`).addEventListener("input", (e) => {
      const v = (e.target as HTMLInputElement).value;
      $(`w-${axis}-val`).textContent = `${v}%`;
    });
  }

  $("btn-save-prefs").addEventListener("click", async () => {
    const patch = {
      preset: "custom",
      weights: {
        complexity: Number(($("w-complexity") as HTMLInputElement).value) / 100,
        reasoning: Number(($("w-reasoning") as HTMLInputElement).value) / 100,
        coding: Number(($("w-coding") as HTMLInputElement).value) / 100,
        context: Number(($("w-context") as HTMLInputElement).value) / 100,
      },
      thresholds: {
        balanced: Number(($("t-balanced") as HTMLInputElement).value),
        frontier: Number(($("t-frontier") as HTMLInputElement).value),
        deep: Number(($("t-deep") as HTMLInputElement).value),
      },
      freeTierOnly: ($("chk-free-tier") as HTMLInputElement).checked,
      hookAutoInject: ($("chk-hook-inject") as HTMLInputElement).checked,
      showRoutingBadge: ($("chk-badge") as HTMLInputElement).checked,
      allowFallbackOnOverride: ($("chk-fallback-ovr") as HTMLInputElement).checked,
    };

    await app.callServerTool({
      name: "app_save_preferences",
      arguments: { patch },
    });
    $("prefs-status").textContent = "Preferences saved to persistent plugin storage.";
    await refreshState();
  });

  $("btn-reset-circuits").addEventListener("click", async () => {
    await app.callServerTool({ name: "app_reset_circuits", arguments: {} });
    await refreshState();
  });

  for (const btn of document.querySelectorAll<HTMLButtonElement>(".drill-btn")) {
    btn.addEventListener("click", async () => {
      const errType = btn.dataset.err ?? "rate_limit_429";
      const prompt =
        ($("prompt-input") as HTMLTextAreaElement).value.trim() ||
        SAMPLE_PROMPTS.coding;
      const res = await app.callServerTool({
        name: "app_simulate_fallback",
        arguments: { prompt, simulateError: errType, persistCircuit: false },
      });
      const sc = res.structuredContent as {
        execution?: {
          executedModel: string;
          fallbackTriggered: boolean;
          classification: { selectedModel: string };
          attempts: Array<{
            model: string;
            attemptNumber: number;
            status: string;
            error?: string;
          }>;
        };
        analytics?: StudioState["analytics"];
      };
      if (sc?.execution) {
        const ex = sc.execution;
        const drillOut = $("drill-output");
        drillOut.replaceChildren();

        const summaryDiv = document.createElement("div");
        const primaryStrong = document.createElement("strong");
        primaryStrong.textContent = "PRIMARY: ";
        const primaryCode = document.createElement("span");
        primaryCode.className = "mono";
        primaryCode.textContent = formatUpperNoHyphens(ex.classification.selectedModel);

        const arrowText = document.createTextNode(" → ");
        const execStrong = document.createElement("strong");
        execStrong.textContent = "EXECUTED: ";
        const execCode = document.createElement("span");
        execCode.className = "mono";
        execCode.textContent = formatUpperNoHyphens(ex.executedModel);

        const statusText = document.createTextNode(
          ` (${ex.fallbackTriggered ? "FALLBACK SUCCEEDED" : "DIRECT"})`
        );
        summaryDiv.append(
          primaryStrong,
          primaryCode,
          arrowText,
          execStrong,
          execCode,
          statusText
        );

        const listDiv = document.createElement("div");
        listDiv.style.marginTop = "8px";
        for (const a of ex.attempts) {
          const row = document.createElement("div");
          row.className = "attempt-row";
          const left = document.createElement("span");
          left.className = "mono";
          left.textContent = `${formatUpperNoHyphens(a.model)} (#${a.attemptNumber})`;
          const right = document.createElement("span");
          right.className = "mono";
          right.textContent = `${a.status.toUpperCase()}${
            a.error ? ` — ${a.error}` : ""
          }`;
          row.append(left, right);
          listDiv.appendChild(row);
        }

        drillOut.append(summaryDiv, listDiv);
      }
      if (sc?.analytics && currentState) {
        renderState({ ...currentState, analytics: sc.analytics });
      }
    });
  }

  $("btn-refresh-analytics").addEventListener("click", () => void refreshState());
  $("btn-clear-history").addEventListener("click", async () => {
    await app.callServerTool({ name: "app_clear_history", arguments: {} });
    await refreshState();
  });
}

// Register handlers BEFORE connect()
app.onhostcontextchanged = (ctx) => applyContextTheme(ctx);
app.ontoolresult = (result) => {
  const sc = result.structuredContent as unknown as StudioState | undefined;
  if (!sc) return;
  if (sc.preferences && sc.circuits && sc.analytics) {
    renderState(sc);
  }
  if (sc.initialTab) {
    switchTab(sc.initialTab);
  }
  if (sc.initialClassification) {
    ($("prompt-input") as HTMLTextAreaElement).value =
      sc.initialClassification.cleanedPrompt;
    renderClassification(sc.initialClassification);
  }
};

wireEvents();

(async () => {
  await app.connect();
  applyContextTheme(app.getHostContext());
  const caps = app.getHostCapabilities();
  ($("btn-attach-ctx") as HTMLButtonElement).hidden = !caps?.updateModelContext;
  await refreshState();
})();
