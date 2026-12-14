import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

interface ModelCatalogItem {
  id: string;
  displayName: string;
  tier: string;
}

interface StudioState {
  catalog: ModelCatalogItem[];
  preferences: {
    preset: string;
    weights: { complexity: number; reasoning: number; coding: number; context: number };
    thresholds: { balanced: number; frontier: number; deep: number };
    freeTierOnly: boolean;
    allowedModels: string[];
    blockedModels: string[];
    hookAutoInject: boolean;
    showRoutingBadge: boolean;
    allowFallbackOnOverride: boolean;
    classifierMode: "local" | "hybrid";
    fallback: {
      enabled: boolean;
      maxRetriesPerModel: number;
      baseDelayMs: number;
      circuitFailureThreshold: number;
      circuitCooldownMs: number;
      chains: Record<string, string[]>;
    };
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
  initialTab?: string;
}

const app = new App({ name: "Gemini Router Settings", version: "1.0.0" }, {});
let currentState: StudioState | null = null;
let themeMode: "auto" | "dark" | "light" = "auto";

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el;
}

function formatUpperNoHyphens(value: string): string {
  return value.trim().replace(/[-_]+/g, " ").replace(/\s+/g, " ").toUpperCase();
}

function setSaveBadge(label: string) {
  $("save-badge").textContent = label;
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

function switchSection(name: "general" | "tuning" | "fallback" | "analytics") {
  const tabs = Array.from(
    document.querySelectorAll<HTMLButtonElement>('.nav-tablist [role="tab"]')
  );
  const panels = Array.from(
    document.querySelectorAll<HTMLElement>('.settings-inner [role="tabpanel"]')
  );

  for (const tab of tabs) {
    const selected = tab.id === `tab-${name}`;
    tab.setAttribute("aria-selected", selected ? "true" : "false");
    tab.tabIndex = selected ? 0 : -1;
  }
  for (const panel of panels) {
    const active = panel.id === `sec-${name}`;
    if (active) {
      panel.removeAttribute("hidden");
      panel.tabIndex = 0;
    } else {
      panel.setAttribute("hidden", "");
      panel.tabIndex = -1;
    }
  }
}

function updateThresholdScale() {
  const b = Number(($("t-balanced") as HTMLInputElement).value);
  const f = Math.max(b + 1, Number(($("t-frontier") as HTMLInputElement).value));
  const d = Math.max(f + 1, Number(($("t-deep") as HTMLInputElement).value));
  $("band-lite-range").textContent = `0–${Math.max(0, b - 1)}`;
  $("band-bal-range").textContent = `${b}–${Math.max(b, f - 1)}`;
  $("band-front-range").textContent = `${f}–${Math.max(f, d - 1)}`;
  $("band-deep-range").textContent = `${d}–100`;
}

function renderState(state: StudioState) {
  currentState = state;
  const p = state.preferences;

  // Override selection
  const scope = ($("override-scope") as HTMLSelectElement).value;
  const rule =
    scope === "global" ? state.overrides.global : state.overrides.sessions.default;
  const currentModel = rule?.model ?? "";
  for (const btn of document.querySelectorAll<HTMLButtonElement>(".model-row")) {
    btn.classList.toggle("selected", (btn.dataset.model ?? "") === currentModel);
  }

  // Presets
  for (const btn of document.querySelectorAll<HTMLButtonElement>(".preset-card")) {
    btn.classList.toggle("selected", btn.dataset.preset === p.preset);
  }

  // Behavior switches
  ($("chk-free-tier") as HTMLInputElement).checked = p.freeTierOnly;
  ($("chk-hook-inject") as HTMLInputElement).checked = p.hookAutoInject;
  ($("chk-badge") as HTMLInputElement).checked = p.showRoutingBadge;
  ($("chk-fallback-ovr") as HTMLInputElement).checked = p.allowFallbackOnOverride;
  ($("chk-hybrid-cls") as HTMLInputElement).checked = p.classifierMode === "hybrid";

  // Dimension weights & thresholds
  for (const axis of ["complexity", "reasoning", "coding", "context"] as const) {
    const pct = Math.round(p.weights[axis] * 100);
    ($(`w-${axis}`) as HTMLInputElement).value = String(pct);
    $(`w-${axis}-val`).textContent = `${pct}%`;
  }
  ($("t-balanced") as HTMLInputElement).value = String(p.thresholds.balanced);
  ($("t-frontier") as HTMLInputElement).value = String(p.thresholds.frontier);
  ($("t-deep") as HTMLInputElement).value = String(p.thresholds.deep);
  updateThresholdScale();

  // Enabled models toggles
  const enabledList = $("enabled-models-list");
  enabledList.replaceChildren();
  for (const m of state.catalog) {
    const row = document.createElement("label");
    row.className = "setting-row";

    const left = document.createElement("span");
    const strong = document.createElement("strong");
    strong.textContent = formatUpperNoHyphens(m.displayName || m.id);
    const sub = document.createElement("small");
    sub.textContent = `Tier: ${formatUpperNoHyphens(m.tier)}`;
    left.append(strong, sub);

    const toggle = document.createElement("input");
    toggle.type = "checkbox";
    toggle.className = "ag-switch";
    toggle.checked = !p.blockedModels.includes(m.id);
    toggle.addEventListener("change", async () => {
      const nextBlocked = new Set(currentState?.preferences.blockedModels ?? []);
      if (toggle.checked) {
        nextBlocked.delete(m.id);
      } else {
        nextBlocked.add(m.id);
      }
      await savePreferencesPatch({ blockedModels: Array.from(nextBlocked) });
    });

    row.append(left, toggle);
    enabledList.appendChild(row);
  }

  // Fallback policy
  ($("chk-fb-enabled") as HTMLInputElement).checked = p.fallback.enabled;
  ($("fb-retries") as HTMLInputElement).value = String(p.fallback.maxRetriesPerModel);
  ($("fb-threshold") as HTMLInputElement).value = String(
    p.fallback.circuitFailureThreshold
  );
  ($("fb-cooldown") as HTMLInputElement).value = String(
    Math.round(p.fallback.circuitCooldownMs / 1000)
  );

  // Circuit breakers & chains
  const circuitEl = $("circuit-list");
  circuitEl.replaceChildren();
  for (const [model, rec] of Object.entries(state.circuits)) {
    const row = document.createElement("div");
    row.className = "circuit-item";

    const info = document.createElement("div");
    const nameEl = document.createElement("strong");
    nameEl.className = "mono";
    nameEl.textContent = formatUpperNoHyphens(model);

    const chain = p.fallback.chains[model] ?? [];
    const chainEl = document.createElement("div");
    chainEl.className = "muted-xs mono";
    chainEl.textContent = `OK ${rec.totalSuccesses} · FAIL ${rec.totalFailures} · CHAIN: ${
      chain.length > 0 ? chain.map(formatUpperNoHyphens).join(" → ") : "NONE"
    }`;
    info.append(nameEl, chainEl);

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

  const tbody = $("history-tbody");
  tbody.replaceChildren();
  if (a.recentDecisions.length === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 4;
    td.className = "muted-xs";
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

async function savePreferencesPatch(patch: Record<string, unknown>) {
  setSaveBadge("SAVING...");
  await app.callServerTool({
    name: "app_save_preferences",
    arguments: { patch },
  });
  await refreshState();
  setSaveBadge("SAVED");
}

function wireEvents() {
  $("btn-theme-cycle").addEventListener("click", () => {
    const order: Array<"auto" | "dark" | "light"> = ["auto", "dark", "light"];
    const next = order[(order.indexOf(themeMode) + 1) % order.length] ?? "auto";
    setThemeMode(next);
  });

  $("btn-reset-defaults").addEventListener("click", async () => {
    await savePreferencesPatch({ resetToPreset: true });
    await app.callServerTool({
      name: "app_set_override",
      arguments: { scope: "global", clear: true },
    });
    await refreshState();
  });

  // Left Settings nav tablist
  const tabs = Array.from(
    document.querySelectorAll<HTMLButtonElement>('.nav-tablist [role="tab"]')
  );
  tabs.forEach((tab, idx) => {
    const id = tab.id.replace("tab-", "") as
      | "general"
      | "tuning"
      | "fallback"
      | "analytics";
    tab.addEventListener("click", () => switchSection(id));
    tab.addEventListener("keydown", (e) => {
      let nextIdx = -1;
      if (e.key === "ArrowDown" || e.key === "ArrowRight")
        nextIdx = (idx + 1) % tabs.length;
      if (e.key === "ArrowUp" || e.key === "ArrowLeft")
        nextIdx = (idx - 1 + tabs.length) % tabs.length;
      if (nextIdx >= 0) {
        e.preventDefault();
        const target = tabs[nextIdx];
        if (target) {
          target.focus();
          switchSection(
            target.id.replace("tab-", "") as
              | "general"
              | "tuning"
              | "fallback"
              | "analytics"
          );
        }
      }
    });
  });

  $("override-scope").addEventListener("change", () => {
    if (currentState) renderState(currentState);
  });

  for (const btn of document.querySelectorAll<HTMLButtonElement>(".model-row")) {
    btn.addEventListener("click", async () => {
      const model = btn.dataset.model ?? "";
      const scope = ($("override-scope") as HTMLSelectElement).value as
        | "global"
        | "session";
      setSaveBadge("SAVING...");
      await app.callServerTool({
        name: "app_set_override",
        arguments: model ? { scope, model } : { scope, clear: true },
      });
      await refreshState();
      setSaveBadge("SAVED");
    });
  }

  for (const btn of document.querySelectorAll<HTMLButtonElement>(".preset-card")) {
    btn.addEventListener("click", async () => {
      await savePreferencesPatch({ preset: btn.dataset.preset ?? "balanced" });
    });
  }

  // Eager auto-save on Behavior toggles
  $("chk-free-tier").addEventListener("change", (e) => {
    void savePreferencesPatch({
      freeTierOnly: (e.target as HTMLInputElement).checked,
    });
  });
  $("chk-hook-inject").addEventListener("change", (e) => {
    void savePreferencesPatch({
      hookAutoInject: (e.target as HTMLInputElement).checked,
    });
  });
  $("chk-badge").addEventListener("change", (e) => {
    void savePreferencesPatch({
      showRoutingBadge: (e.target as HTMLInputElement).checked,
    });
  });
  $("chk-fallback-ovr").addEventListener("change", (e) => {
    void savePreferencesPatch({
      allowFallbackOnOverride: (e.target as HTMLInputElement).checked,
    });
  });
  $("chk-hybrid-cls").addEventListener("change", (e) => {
    void savePreferencesPatch({
      classifierMode: (e.target as HTMLInputElement).checked ? "hybrid" : "local",
    });
  });

  for (const axis of ["complexity", "reasoning", "coding", "context"]) {
    $(`w-${axis}`).addEventListener("input", (e) => {
      $(`w-${axis}-val`).textContent = `${(e.target as HTMLInputElement).value}%`;
    });
  }
  for (const tid of ["t-balanced", "t-frontier", "t-deep"]) {
    $(tid).addEventListener("input", updateThresholdScale);
  }

  $("btn-save-tuning").addEventListener("click", async () => {
    await savePreferencesPatch({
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
    });
  });

  $("btn-run-diag").addEventListener("click", async () => {
    const prompt =
      ($("diag-input") as HTMLInputElement).value.trim() ||
      "Prove linearizability and diagnose a Redis lock race condition.";
    const ctx = Number(($("diag-ctx") as HTMLSelectElement).value);
    const res = await app.callServerTool({
      name: "app_test_prompt",
      arguments: {
        prompt,
        contextTokens: ctx > 0 ? ctx : undefined,
        recordTelemetry: false,
      },
    });
    const sc = res.structuredContent as {
      classification?: {
        selectedModelDisplay: string;
        tier: string;
        thinkingLevel: string;
        weightedScore: number;
        subagentTarget: string;
        dimensions: {
          complexity: number;
          reasoning: number;
          coding: number;
          context: number;
        };
      };
    };
    if (sc?.classification) {
      const c = sc.classification;
      const out = $("diag-result");
      out.hidden = false;
      out.replaceChildren();
      const line1 = document.createElement("div");
      line1.className = "mono";
      line1.textContent = `RESULT: ${formatUpperNoHyphens(
        c.selectedModelDisplay
      )} · TIER ${formatUpperNoHyphens(c.tier)} · THINKING ${formatUpperNoHyphens(
        c.thinkingLevel
      )} · SUBAGENT ${formatUpperNoHyphens(c.subagentTarget)}`;

      const line2 = document.createElement("div");
      line2.className = "muted-xs mono";
      line2.style.marginTop = "4px";
      line2.textContent = `SCORE ${c.weightedScore}/100 (C:${c.dimensions.complexity} R:${c.dimensions.reasoning} CODE:${c.dimensions.coding} CTX:${c.dimensions.context})`;
      out.append(line1, line2);
    }
  });

  $("btn-save-fallback").addEventListener("click", async () => {
    await savePreferencesPatch({
      fallback: {
        enabled: ($("chk-fb-enabled") as HTMLInputElement).checked,
        maxRetriesPerModel: Number(($("fb-retries") as HTMLInputElement).value),
        circuitFailureThreshold: Number(
          ($("fb-threshold") as HTMLInputElement).value
        ),
        circuitCooldownMs:
          Number(($("fb-cooldown") as HTMLInputElement).value) * 1000,
      },
    });
  });

  $("btn-reset-circuits").addEventListener("click", async () => {
    await app.callServerTool({ name: "app_reset_circuits", arguments: {} });
    await refreshState();
  });

  for (const btn of document.querySelectorAll<HTMLButtonElement>(".drill-btn")) {
    btn.addEventListener("click", async () => {
      const errType = btn.dataset.err ?? "rate_limit_429";
      const res = await app.callServerTool({
        name: "app_simulate_fallback",
        arguments: {
          prompt: "Implement a TypeScript rate limiter with Vitest tests.",
          simulateError: errType,
          persistCircuit: false,
        },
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
      };
      if (sc?.execution) {
        const ex = sc.execution;
        const out = $("drill-output");
        out.replaceChildren();
        const head = document.createElement("div");
        head.className = "mono";
        head.textContent = `${formatUpperNoHyphens(
          ex.classification.selectedModel
        )} → ${formatUpperNoHyphens(ex.executedModel)} (${
          ex.fallbackTriggered ? "FALLBACK SUCCEEDED" : "DIRECT"
        })`;
        out.appendChild(head);
        for (const a of ex.attempts) {
          const line = document.createElement("div");
          line.className = "muted-xs mono";
          line.style.marginTop = "4px";
          line.textContent = `• ${formatUpperNoHyphens(a.model)} (#${
            a.attemptNumber
          }): ${a.status.toUpperCase()}${a.error ? ` — ${a.error}` : ""}`;
          out.appendChild(line);
        }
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
  if (sc.initialTab === "preferences") switchSection("tuning");
  if (sc.initialTab === "fallback") switchSection("fallback");
  if (sc.initialTab === "analytics") switchSection("analytics");
};

wireEvents();

(async () => {
  await app.connect();
  applyContextTheme(app.getHostContext());
  await refreshState();
})();
