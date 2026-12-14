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
    global?: { model?: string; tier?: string; thinkingLevel?: string } | null;
    sessions: Record<string, { model?: string; tier?: string; thinkingLevel?: string }>;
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
let currentState: StudioState | null = null;
let themeMode: "auto" | "dark" | "light" = "auto";
let simulatedContextTokens = 0;
let pinnedThinking: string = "";

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el;
}

/** Formats any provider, model, subagent, or preset identifier in CAPITAL LETTERS WITHOUT HYPHENS. */
function formatUpperNoHyphens(value: string): string {
  return value.trim().replace(/[-_]+/g, " ").replace(/\s+/g, " ").toUpperCase();
}

function applyContextTheme(ctx: ReturnType<App["getHostContext"]>) {
  if (!ctx || themeMode !== "auto") return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
}

function setThemeMode(mode: "auto" | "dark" | "light") {
  themeMode = mode;
  const root = document.documentElement;
  if (mode === "auto") {
    root.removeAttribute("data-theme");
    applyContextTheme(app.getHostContext());
  } else {
    root.setAttribute("data-theme", mode);
  }
  $("theme-label").textContent = mode.toUpperCase();
}

function closeAllPopovers() {
  for (const pop of document.querySelectorAll<HTMLElement>(".dark-popover")) {
    pop.hidden = true;
  }
  for (const btn of document.querySelectorAll<HTMLElement>("[aria-expanded]")) {
    if (btn.id !== "btn-toggle-rail") {
      btn.setAttribute("aria-expanded", "false");
      btn.classList.remove("active");
    }
  }
}

function togglePopover(btnId: string, popId: string) {
  const pop = $(popId);
  const btn = $(btnId);
  const willOpen = pop.hidden;
  closeAllPopovers();
  if (willOpen) {
    pop.hidden = false;
    btn.setAttribute("aria-expanded", "true");
    btn.classList.add("active");
  }
}

function switchRailTab(tabName: "telemetry" | "rules" | "health") {
  const tabs = Array.from(
    document.querySelectorAll<HTMLButtonElement>('.rail-tabs [role="tab"]')
  );
  const panels = Array.from(
    document.querySelectorAll<HTMLElement>('.rail-body [role="tabpanel"]')
  );

  for (const tab of tabs) {
    const selected = tab.id === `rtab-${tabName}`;
    tab.setAttribute("aria-selected", selected ? "true" : "false");
    tab.tabIndex = selected ? 0 : -1;
  }
  for (const panel of panels) {
    const active = panel.id === `rpanel-${tabName}`;
    if (active) {
      panel.removeAttribute("hidden");
      panel.tabIndex = 0;
    } else {
      panel.setAttribute("hidden", "");
      panel.tabIndex = -1;
    }
  }
}

function createSparkleSvg(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "18");
  svg.setAttribute("height", "18");

  const paths = [
    { d: "M12 2C12.8 7.5 16.5 11.2 22 12C16.5 12.8 12.8 16.5 12 22C11.2 16.5 7.5 12.8 2 12C7.5 11.2 11.2 7.5 12 2Z", fill: "#4285F4" },
    { d: "M12 2C11.2 7.5 7.5 11.2 2 12H12V2Z", fill: "#FBBC05" },
    { d: "M22 12C16.5 12.8 12.8 16.5 12 22V12H22Z", fill: "#34A853" },
    { d: "M12 12H2C7.5 12.8 11.2 16.5 12 22V12Z", fill: "#EA4335" },
  ];
  for (const spec of paths) {
    const p = document.createElementNS(ns, "path");
    p.setAttribute("d", spec.d);
    p.setAttribute("fill", spec.fill);
    svg.appendChild(p);
  }
  return svg;
}

function appendRoutingTurn(promptText: string, c: ClassificationPayload) {
  $("welcome-hero").hidden = true;
  const thread = $("chat-thread");
  thread.hidden = false;

  // User prompt bubble
  const userRow = document.createElement("div");
  userRow.className = "msg-user-row";
  const bubble = document.createElement("div");
  bubble.className = "msg-user-bubble";
  bubble.textContent = promptText;
  userRow.appendChild(bubble);

  // Assistant Routing Card
  const card = document.createElement("article");
  card.className = "route-card";

  const head = document.createElement("div");
  head.className = "route-card-head";

  const titleLeft = document.createElement("div");
  titleLeft.className = "route-model-title";
  const modelNameEl = document.createElement("span");
  modelNameEl.className = "route-model-name";
  modelNameEl.textContent = formatUpperNoHyphens(
    c.selectedModelDisplay || c.selectedModel
  );
  titleLeft.append(createSparkleSvg(), modelNameEl);

  const badges = document.createElement("div");
  badges.className = "route-badges";

  const tierPill = document.createElement("span");
  tierPill.className = `route-pill tier-${c.tier}`;
  tierPill.textContent = formatUpperNoHyphens(c.tier);

  const thinkPill = document.createElement("span");
  thinkPill.className = "route-pill";
  thinkPill.textContent = `THINKING ${formatUpperNoHyphens(c.thinkingLevel)}`;

  const savPill = document.createElement("span");
  savPill.className = "route-pill savings";
  savPill.textContent =
    c.costEstimate.savingsPercent > 0
      ? `-${c.costEstimate.savingsPercent}% SAVINGS`
      : "BASELINE";

  badges.append(tierPill, thinkPill, savPill);
  head.append(titleLeft, badges);

  // 4-axis sleek custom bars
  const grid = document.createElement("div");
  grid.className = "route-metrics-grid";
  for (const [label, key] of [
    ["COMPLEXITY", "complexity"],
    ["REASONING", "reasoning"],
    ["CODING", "coding"],
    ["CONTEXT", "context"],
  ] as const) {
    const val = c.dimensions[key];
    const cell = document.createElement("div");
    cell.className = "metric-cell";

    const top = document.createElement("div");
    top.className = "metric-top";
    const kEl = document.createElement("span");
    kEl.textContent = label;
    const vEl = document.createElement("span");
    vEl.className = "mono";
    vEl.textContent = String(val);
    top.append(kEl, vEl);

    const track = document.createElement("div");
    track.className = "meter-track";
    const fill = document.createElement("div");
    fill.className = "meter-fill";
    fill.style.width = `${Math.max(0, Math.min(100, val))}%`;
    track.appendChild(fill);

    cell.append(top, track);
    grid.appendChild(cell);
  }

  const metaLine = document.createElement("div");
  metaLine.className = "route-meta-line mono";
  metaLine.textContent = `SCORE ${c.weightedScore}/100 · SUBAGENT ${formatUpperNoHyphens(
    c.subagentTarget
  )} · ~${c.totalContextTokens.toLocaleString()} TOK · FALLBACK: ${
    c.fallbackChain.length > 0
      ? c.fallbackChain.map(formatUpperNoHyphens).join(" → ")
      : "DISABLED"
  }`;

  const signalsDiv = document.createElement("div");
  signalsDiv.className = "route-signals";
  for (const sig of c.signals.slice(0, 5)) {
    const chip = document.createElement("span");
    chip.className = "signal-chip";
    chip.textContent = `${sig.label} (${sig.impact >= 0 ? "+" : ""}${sig.impact})`;
    signalsDiv.appendChild(chip);
  }

  const actions = document.createElement("div");
  actions.className = "route-actions";

  const drillSlot = document.createElement("div");

  for (const [errType, btnLabel] of [
    ["rate_limit_429", "Simulate 429 Fallback"],
    ["overloaded_503", "Simulate 503 Overload"],
  ] as const) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "action-btn";
    btn.textContent = btnLabel;
    btn.addEventListener("click", async () => {
      await runInlineDrill(c.cleanedPrompt, errType, drillSlot);
    });
    actions.appendChild(btn);
  }

  const caps = app.getHostCapabilities();
  if (caps?.updateModelContext) {
    const attachBtn = document.createElement("button");
    attachBtn.type = "button";
    attachBtn.className = "action-btn";
    attachBtn.textContent = "Attach to Prompt";
    attachBtn.addEventListener("click", async () => {
      await app.updateModelContext({
        content: [
          {
            type: "text",
            text: `Gemini Router Plan: model=${c.selectedModel}, tier=${c.tier}, thinking=${c.thinkingLevel}, subagent=${c.subagentTarget}`,
            _meta: {
              "com.google.antigravity/ui": {
                label: `Route -> ${formatUpperNoHyphens(c.selectedModelDisplay)}`,
              },
            },
          } as unknown as { type: "text"; text: string },
        ],
      });
      attachBtn.textContent = "Attached ✓";
    });
    actions.appendChild(attachBtn);
  }

  card.append(head, grid, metaLine, signalsDiv, actions, drillSlot);
  thread.append(userRow, card);

  const scroller = $("ag-scroll-area");
  scroller.scrollTop = scroller.scrollHeight;
}

async function runInlineDrill(
  prompt: string,
  simulateError: string,
  targetEl: HTMLElement
) {
  const res = await app.callServerTool({
    name: "app_simulate_fallback",
    arguments: { prompt, simulateError, persistCircuit: false },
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
    renderDrillInto(targetEl, sc.execution);
  }
  if (sc?.analytics && currentState) {
    renderState({ ...currentState, analytics: sc.analytics });
  }
}

function renderDrillInto(
  container: HTMLElement,
  ex: {
    executedModel: string;
    fallbackTriggered: boolean;
    classification: { selectedModel: string };
    attempts: Array<{
      model: string;
      attemptNumber: number;
      status: string;
      error?: string;
    }>;
  }
) {
  container.replaceChildren();
  const box = document.createElement("div");
  box.className = "drill-trace";

  const head = document.createElement("div");
  head.className = "mono";
  head.textContent = `${formatUpperNoHyphens(
    ex.classification.selectedModel
  )} → ${formatUpperNoHyphens(ex.executedModel)} (${
    ex.fallbackTriggered ? "FALLBACK SUCCEEDED" : "DIRECT"
  })`;
  box.appendChild(head);

  for (const a of ex.attempts) {
    const line = document.createElement("div");
    line.className = "muted-xs mono";
    line.style.marginTop = "4px";
    line.textContent = `• ${formatUpperNoHyphens(a.model)} (#${a.attemptNumber}): ${a.status.toUpperCase()}${
      a.error ? ` — ${a.error}` : ""
    }`;
    box.appendChild(line);
  }
  container.appendChild(box);
}

function renderState(state: StudioState) {
  currentState = state;

  const scope = ($("override-scope") as HTMLSelectElement).value;
  const rule =
    scope === "global" ? state.overrides.global : state.overrides.sessions.default;
  const currentModel = rule?.model ?? "";

  $("model-trigger-label").textContent = currentModel
    ? formatUpperNoHyphens(currentModel)
    : "AUTO ROUTING";
  for (const opt of document.querySelectorAll<HTMLButtonElement>(".model-opt")) {
    opt.classList.toggle("selected", (opt.dataset.model ?? "") === currentModel);
  }

  const presetLabel = formatUpperNoHyphens(state.preferences.preset);
  $("hdr-preset-chip").textContent = presetLabel;
  $("preset-trigger-label").textContent = presetLabel;
  for (const opt of document.querySelectorAll<HTMLButtonElement>(".preset-opt")) {
    opt.classList.toggle("selected", opt.dataset.preset === state.preferences.preset);
  }

  // Rules sliders & toggles
  const w = state.preferences.weights;
  for (const axis of ["complexity", "reasoning", "coding", "context"] as const) {
    const pct = Math.round(w[axis] * 100);
    ($(`w-${axis}`) as HTMLInputElement).value = String(pct);
    $(`w-${axis}-val`).textContent = `${pct}%`;
  }

  ($("t-balanced") as HTMLInputElement).value = String(state.preferences.thresholds.balanced);
  ($("t-frontier") as HTMLInputElement).value = String(state.preferences.thresholds.frontier);
  ($("t-deep") as HTMLInputElement).value = String(state.preferences.thresholds.deep);

  ($("chk-free-tier") as HTMLInputElement).checked = state.preferences.freeTierOnly;
  ($("chk-hook-inject") as HTMLInputElement).checked = state.preferences.hookAutoInject;
  ($("chk-badge") as HTMLInputElement).checked = state.preferences.showRoutingBadge;
  ($("chk-fallback-ovr") as HTMLInputElement).checked =
    state.preferences.allowFallbackOnOverride;

  // Circuits (XSS-safe DOM nodes, uppercase hyphen-free model names)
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
    metaEl.className = "muted-xs mono";
    const errSuffix = rec.lastError ? ` · ${rec.lastError.slice(0, 36)}` : "";
    metaEl.textContent = `OK ${rec.totalSuccesses} · FAIL ${rec.totalFailures}${errSuffix}`;
    info.append(nameEl, metaEl);

    const stateEl = document.createElement("span");
    stateEl.className = `mono state-${rec.state}`;
    const strong = document.createElement("strong");
    strong.textContent = formatUpperNoHyphens(rec.state);
    stateEl.appendChild(strong);

    row.append(info, stateEl);
    circuitEl.appendChild(row);
  }

  // Telemetry KPIs & custom distribution bars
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
    const num = document.createElement("span");
    num.className = "mono";
    num.textContent = String(count);

    const track = document.createElement("div");
    track.className = "meter-track";
    const fill = document.createElement("div");
    fill.className = "meter-fill";
    fill.style.width = `${Math.round((count / maxCount) * 100)}%`;
    track.appendChild(fill);

    row.append(label, num, track);
    distEl.appendChild(row);
  }

  // Recent history
  const histEl = $("history-list");
  histEl.replaceChildren();
  if (a.recentDecisions.length === 0) {
    const empty = document.createElement("div");
    empty.className = "muted-xs";
    empty.textContent = "No routing decisions recorded yet.";
    histEl.appendChild(empty);
  } else {
    for (const item of a.recentDecisions.slice(0, 12)) {
      const card = document.createElement("div");
      card.className = "history-item";
      const p = document.createElement("div");
      p.textContent = item.promptPreview;
      const meta = document.createElement("div");
      meta.className = "history-item-top mono";
      const left = document.createElement("span");
      left.textContent = formatUpperNoHyphens(item.executedModel);
      const right = document.createElement("span");
      right.textContent = `${item.weightedScore}/100 · -${item.savingsPercent}%`;
      meta.append(left, right);
      card.append(p, meta);
      histEl.appendChild(card);
    }
  }
}

async function refreshState() {
  const res = await app.callServerTool({ name: "app_get_state", arguments: {} });
  if (res.structuredContent) {
    renderState(res.structuredContent as unknown as StudioState);
  }
}

async function submitPrompt(explicitText?: string) {
  const textarea = $("prompt-input") as HTMLTextAreaElement;
  const raw = (explicitText ?? textarea.value).trim();
  if (!raw) return;

  const effectivePrompt =
    pinnedThinking && !raw.includes("@thinking:")
      ? `@thinking:${pinnedThinking} ${raw}`
      : raw;

  if (!explicitText) {
    textarea.value = "";
    textarea.style.height = "auto";
  }

  const res = await app.callServerTool({
    name: "app_test_prompt",
    arguments: {
      prompt: effectivePrompt,
      contextTokens: simulatedContextTokens > 0 ? simulatedContextTokens : undefined,
      recordTelemetry: true,
    },
  });

  const sc = res.structuredContent as
    | { classification?: ClassificationPayload; analytics?: StudioState["analytics"] }
    | undefined;
  if (sc?.classification) {
    appendRoutingTurn(raw, sc.classification);
  }
  if (sc?.analytics && currentState) {
    renderState({ ...currentState, analytics: sc.analytics });
  }
}

function wireEvents() {
  $("btn-new-chat").addEventListener("click", () => {
    $("chat-thread").replaceChildren();
    $("chat-thread").hidden = true;
    $("welcome-hero").hidden = false;
  });

  $("btn-theme-cycle").addEventListener("click", () => {
    const order: Array<"auto" | "dark" | "light"> = ["auto", "dark", "light"];
    const next = order[(order.indexOf(themeMode) + 1) % order.length] ?? "auto";
    setThemeMode(next);
  });

  $("btn-toggle-rail").addEventListener("click", () => {
    const rail = $("router-rail");
    const btn = $("btn-toggle-rail");
    const nextHidden = !rail.hidden;
    rail.hidden = nextHidden;
    btn.setAttribute("aria-expanded", nextHidden ? "false" : "true");
    btn.classList.toggle("active", !nextHidden);
  });

  // Rail tablist keyboard + click
  const rTabs = Array.from(
    document.querySelectorAll<HTMLButtonElement>('.rail-tabs [role="tab"]')
  );
  rTabs.forEach((tab, idx) => {
    const id = tab.id.replace("rtab-", "") as "telemetry" | "rules" | "health";
    tab.addEventListener("click", () => switchRailTab(id));
    tab.addEventListener("keydown", (e) => {
      let nextIdx = -1;
      if (e.key === "ArrowRight") nextIdx = (idx + 1) % rTabs.length;
      if (e.key === "ArrowLeft") nextIdx = (idx - 1 + rTabs.length) % rTabs.length;
      if (nextIdx >= 0) {
        e.preventDefault();
        const target = rTabs[nextIdx];
        if (target) {
          target.focus();
          switchRailTab(
            target.id.replace("rtab-", "") as "telemetry" | "rules" | "health"
          );
        }
      }
    });
  });

  // Sample hero prompt chips
  for (const btn of document.querySelectorAll<HTMLButtonElement>(".prompt-chip")) {
    btn.addEventListener("click", () => {
      const sample = SAMPLE_PROMPTS[btn.dataset.sample ?? "simple"] ?? "";
      void submitPrompt(sample);
    });
  }

  // Composer textarea auto-grow + IME-safe Enter submit
  const textarea = $("prompt-input") as HTMLTextAreaElement;
  textarea.addEventListener("input", () => {
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(130, textarea.scrollHeight)}px`;
  });
  textarea.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void submitPrompt();
    }
  });
  $("btn-send").addEventListener("click", () => void submitPrompt());

  // Popover toggles
  $("btn-ctx-pop").addEventListener("click", (e) => {
    e.stopPropagation();
    togglePopover("btn-ctx-pop", "pop-context");
  });
  $("btn-model-pop").addEventListener("click", (e) => {
    e.stopPropagation();
    togglePopover("btn-model-pop", "pop-model");
  });
  $("btn-think-pop").addEventListener("click", (e) => {
    e.stopPropagation();
    togglePopover("btn-think-pop", "pop-thinking");
  });
  $("btn-preset-pop").addEventListener("click", (e) => {
    e.stopPropagation();
    togglePopover("btn-preset-pop", "pop-preset");
  });

  document.addEventListener("click", (e) => {
    if (!(e.target as HTMLElement)?.closest(".popover-anchor")) {
      closeAllPopovers();
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeAllPopovers();
  });

  // Simulated context selection
  for (const opt of document.querySelectorAll<HTMLButtonElement>(".ctx-opt")) {
    opt.addEventListener("click", () => {
      simulatedContextTokens = Number(opt.dataset.ctx ?? "0");
      for (const o of document.querySelectorAll<HTMLButtonElement>(".ctx-opt")) {
        o.classList.toggle("selected", o === opt);
      }
      const badge = $("ctx-badge");
      if (simulatedContextTokens > 0) {
        badge.textContent = `${Math.round(simulatedContextTokens / 1000)}K CTX`;
        badge.hidden = false;
      } else {
        badge.hidden = true;
      }
      closeAllPopovers();
    });
  }

  // Model override selection
  for (const opt of document.querySelectorAll<HTMLButtonElement>(".model-opt")) {
    opt.addEventListener("click", async () => {
      const model = opt.dataset.model ?? "";
      const scope = ($("override-scope") as HTMLSelectElement).value as
        | "global"
        | "session";
      await app.callServerTool({
        name: "app_set_override",
        arguments: model ? { scope, model } : { scope, clear: true },
      });
      closeAllPopovers();
      await refreshState();
    });
  }

  // Thinking effort selection
  for (const opt of document.querySelectorAll<HTMLButtonElement>(".think-opt")) {
    opt.addEventListener("click", () => {
      pinnedThinking = opt.dataset.think ?? "";
      for (const o of document.querySelectorAll<HTMLButtonElement>(".think-opt")) {
        o.classList.toggle("selected", o === opt);
      }
      $("think-trigger-label").textContent = pinnedThinking
        ? `THINKING ${formatUpperNoHyphens(pinnedThinking)}`
        : "THINKING AUTO";
      closeAllPopovers();
    });
  }

  // Preset selection
  for (const opt of document.querySelectorAll<HTMLButtonElement>(".preset-opt")) {
    opt.addEventListener("click", async () => {
      const preset = opt.dataset.preset ?? "balanced";
      await app.callServerTool({
        name: "app_save_preferences",
        arguments: { patch: { preset } },
      });
      closeAllPopovers();
      await refreshState();
    });
  }

  $("override-scope").addEventListener("change", () => {
    if (currentState) renderState(currentState);
  });

  for (const axis of ["complexity", "reasoning", "coding", "context"]) {
    $(`w-${axis}`).addEventListener("input", (e) => {
      $(`w-${axis}-val`).textContent = `${(e.target as HTMLInputElement).value}%`;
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
    $("prefs-status").textContent = "Rules saved.";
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
        SAMPLE_PROMPTS.coding ||
        "Implement a TypeScript rate limiter";
      await runInlineDrill(prompt, errType, $("drill-output"));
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
  if (sc.initialTab === "preferences") switchRailTab("rules");
  if (sc.initialTab === "fallback") switchRailTab("health");
  if (sc.initialTab === "analytics") switchRailTab("telemetry");
  if (sc.initialClassification) {
    appendRoutingTurn(
      sc.initialClassification.cleanedPrompt,
      sc.initialClassification
    );
  }
};

wireEvents();

(async () => {
  await app.connect();
  applyContextTheme(app.getHostContext());
  await refreshState();
})();
