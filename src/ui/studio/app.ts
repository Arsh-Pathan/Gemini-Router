import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

interface ModelCatalogItem {
  id: string;
  displayName: string;
  tier: string;
  description?: string;
  provider?: string;
  quotaGroup?: string;
}

interface QuotaBucket {
  group: string;
  label: string;
  weeklyRemainingPercent: number | null;
  weeklyResetAt?: string;
  fiveHourRemainingPercent: number | null;
  fiveHourResetAt?: string;
  fiveHourDisabled?: boolean;
  exhausted: boolean;
}

interface StudioState {
  version?: string;
  catalog: ModelCatalogItem[];
  catalogMeta?: {
    source: string;
    fetchedAt: string | null;
    count: number;
  };
  usage?: {
    fetchedAt: string;
    source: string;
    buckets: QuotaBucket[];
  } | null;
  updateStatus?: {
    currentVersion: string;
    latestVersion?: string;
    updateAvailable: boolean;
    checkedAt: string;
    releaseUrl: string;
    error?: string;
  } | null;
  budgetStatus?: {
    config?: {
      enabled: boolean;
      dailyLimitUsd: number;
      monthlyLimitUsd: number;
      softLimitRatio: number;
      hardAction: "downgrade" | "block";
    };
    ledger?: {
      dailySpendUsd: number;
      monthlySpendUsd: number;
    };
  };
  preferences: {
    preset: string;
    weights: { complexity: number; reasoning: number; coding: number; context: number };
    thresholds: { balanced: number; frontier: number; deep: number };
    freeTierOnly: boolean;
    allowedModels: string[];
    blockedModels: string[];
    hookAutoInject: boolean;
    showRoutingBadge: boolean;
    badgeStyle?: "card" | "compact";
    allowFallbackOnOverride: boolean;
    classifierMode: "local" | "hybrid";
    catalogSource?: "antigravity" | "gemini-api" | "all";
    autoSyncModels?: boolean;
    quotaAwareRouting?: boolean;
    hysteresis?: { enabled: boolean };
    budget?: {
      enabled: boolean;
      dailyLimitUsd: number;
      hardAction: "downgrade" | "block";
    };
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
    averageContextTokens?: number;
    fallbackRatePercent: number;
    overrideRatePercent?: number;
    totalEstimatedSavingsUsd?: number;
    averageSavingsPercent: number;
    modelDistribution: Record<string, number>;
    tierDistribution?: Record<string, number>;
    recentDecisions: Array<{
      promptPreview: string;
      executedModel: string;
      tier?: string;
      thinkingLevel?: string;
      weightedScore: number;
      savingsPercent: number;
      source?: string;
      timestamp?: string;
    }>;
  };
  initialTab?: string;
  initialClassification?: {
    selectedModelDisplay: string;
    tier: string;
    thinkingLevel: string;
    weightedScore: number;
    subagentTarget: string;
    agyVariantId?: string;
    quotaStatusNote?: string;
    dimensions: {
      complexity: number;
      reasoning: number;
      coding: number;
      context: number;
    };
  } | null;
}

const app = new App({ name: "Gemini Router Settings", version: "2.1.0" }, {});
let currentState: StudioState | null = null;
let themeMode: "auto" | "dark" | "light" = "auto";
let refreshSeq = 0;
let saveQueue: Promise<void> = Promise.resolve();

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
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

function setSaveBadge(label: string, isError = false) {
  const badge = $("save-badge");
  badge.textContent = label;
  badge.classList.toggle("error", isError);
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
  $("theme-label").textContent = formatTitleCase(mode);
}

function syncRangeProgress(input: HTMLInputElement) {
  const min = Number(input.min || 0);
  const max = Number(input.max || 100);
  const val = Number(input.value || 0);
  const pct = max > min ? Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100)) : 0;
  input.style.setProperty("--progress", `${pct}%`);
}

function updateNavPin(selectedTab?: HTMLButtonElement | null) {
  const pin = document.getElementById("nav-active-pin");
  const tab =
    selectedTab ??
    document.querySelector<HTMLButtonElement>('.nav-tablist [role="tab"][aria-selected="true"]');
  if (!pin || !tab) return;

  if (window.innerWidth <= 780) {
    const w = Math.max(18, tab.offsetWidth - 20);
    const x = tab.offsetLeft + 10;
    const y = tab.offsetTop + tab.offsetHeight - 3;
    pin.style.width = `${w}px`;
    pin.style.height = "3px";
    pin.style.left = "0px";
    pin.style.transform = `translate(${x}px, ${y}px)`;
  } else {
    const h = 18;
    const y = tab.offsetTop + Math.max(0, (tab.offsetHeight - h) / 2);
    pin.style.width = "3px";
    pin.style.height = `${h}px`;
    pin.style.left = "4px";
    pin.style.transform = `translateY(${y}px)`;
  }
}

function switchSection(name: "general" | "tuning" | "fallback" | "analytics") {
  const tabs = Array.from(
    document.querySelectorAll<HTMLButtonElement>('.nav-tablist [role="tab"]')
  );
  const panels = Array.from(
    document.querySelectorAll<HTMLElement>('.settings-inner [role="tabpanel"]')
  );

  let activeTab: HTMLButtonElement | null = null;
  for (const tab of tabs) {
    const selected = tab.id === `tab-${name}`;
    tab.setAttribute("aria-selected", selected ? "true" : "false");
    tab.tabIndex = selected ? 0 : -1;
    if (selected) {
      activeTab = tab;
      if (window.innerWidth <= 780) {
        tab.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    }
  }
  updateNavPin(activeTab);
  for (const panel of panels) {
    const active = panel.id === `sec-${name}`;
    if (active) {
      panel.removeAttribute("hidden");
      panel.tabIndex = 0;
    } else {
      panel.setAttribute("hidden", "until-found");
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

function isModelQuotaExhausted(
  model: ModelCatalogItem,
  state: StudioState
): boolean {
  if (!state.usage?.buckets || state.preferences.quotaAwareRouting === false) {
    return false;
  }
  const group =
    model.quotaGroup ?? (model.provider === "claude" ? "claude_gpt" : "gemini");
  const bucket = state.usage.buckets.find((b) => b.group === group);
  return Boolean(bucket?.exhausted);
}

function isModelEnabledInPolicy(
  modelId: string,
  prefs: StudioState["preferences"]
): boolean {
  if (prefs.blockedModels.includes(modelId)) return false;
  if (prefs.allowedModels.length > 0 && !prefs.allowedModels.includes(modelId)) {
    return false;
  }
  return true;
}

function renderDiagnosticClassification(
  c: NonNullable<StudioState["initialClassification"]>
) {
  const out = $("diag-result");
  out.hidden = false;
  out.replaceChildren();
  const line1 = document.createElement("div");
  line1.className = "mono";
  const variantTag = c.agyVariantId ? ` (${c.agyVariantId})` : "";
  line1.textContent = `Result: ${formatUpperNoHyphens(
    c.selectedModelDisplay
  )}${variantTag} · Tier ${formatTitleCase(c.tier)} · Thinking ${formatTitleCase(
    c.thinkingLevel
  )} · Subagent ${formatTitleCase(c.subagentTarget)}`;

  const line2 = document.createElement("div");
  line2.className = "muted-xs mono";
  line2.style.marginTop = "4px";
  const quotaPart = c.quotaStatusNote ? ` · Quota: ${formatTitleCase(c.quotaStatusNote)}` : "";
  line2.textContent = `Score ${c.weightedScore}/100 (C:${c.dimensions.complexity} R:${c.dimensions.reasoning} Code:${c.dimensions.coding} Ctx:${c.dimensions.context})${quotaPart}`;
  out.append(line1, line2);
}

const MODEL_CLASS_PATHS = {
  lite: "m10.55 18.2l5.175-6.2h-4l.725-5.675L7.825 13H11.3zM9 15H5.9q-.6 0-.888-.537t.063-1.038l7.475-10.75q.25-.35.65-.487t.825.012t.625.525t.15.8L14 10h3.875q.65 0 .913.575t-.163 1.075L10.4 21.5q-.275.325-.675.425t-.775-.075t-.587-.537t-.163-.788z",
  balanced: "M10.45 15.5q.6.6 1.55.588t1.4-.688l4.225-6.325q.225-.35-.062-.638t-.638-.062L10.6 12.6q-.675.45-.712 1.375t.562 1.525M12 4q.9 0 1.775.15t1.7.475q.4.15.85.563t.25.787t-.9.5t-1.125-.025q-.625-.225-1.262-.337T12 6Q8.675 6 6.337 8.338T4 14q0 1.05.288 2.075T5.1 18h13.8q.575-.95.838-1.975T20 13.9q0-.65-.113-1.275T19.55 11.4q-.15-.425-.05-.825t.45-.675q.325-.25.713-.15t.537.45q.375.875.575 1.788T22 13.85q.025 1.425-.325 2.725T20.65 19.05q-.275.45-.75.7t-1 .25H5.1q-.525 0-1-.25t-.75-.7q-.65-1.125-1-2.387T2 14q0-2.075.788-3.887t2.15-3.175t3.187-2.15T12 4m.175 7.825",
  frontier: "m12 14.95l2.775 2.1q.3.2.6.013t.175-.538L14.5 13.05l2.725-1.95q.3-.225.175-.563t-.475-.337H13.6l-1.125-3.65Q12.35 6.2 12 6.2t-.475.35L10.4 10.2H7.075q-.35 0-.475.338t.175.562L9.5 13.05l-1.05 3.475q-.125.35.175.538t.6-.013zM12 22q-2.075 0-3.9-.788t-3.175-2.137T2.788 15.9T2 12t.788-3.9t2.137-3.175T8.1 2.788T12 2t3.9.788t3.175 2.137T21.213 8.1T22 12t-.788 3.9t-2.137 3.175t-3.175 2.138T12 22m0-2q3.325 0 5.663-2.337T20 12t-2.337-5.663T12 4T6.337 6.338T4 12t2.338 5.663T12 20",
  deep: "m10.6 20.6l-6.3-6.225q-.55-.55-.6-1.325t.45-1.375l3.25-3.95q.275-.35.687-.537T8.95 7h6.1q.45 0 .863.188t.687.537l3.25 3.95q.5.6.45 1.375t-.6 1.325L13.4 20.6q-.575.575-1.4.575t-1.4-.575M3.175 4.175q.3-.3.7-.3t.7.3l.725.7q.3.3.3.713t-.3.712t-.712.3t-.713-.3l-.7-.725q-.3-.3-.3-.7t.3-.7M12 2q.425 0 .713.288T13 3v1q0 .425-.288.713T12 5t-.712-.288T11 4V3q0-.425.288-.712T12 2m8.8 2.175q.3.3.288.7t-.313.7l-.7.725q-.3.3-.7.3t-.7-.3t-.3-.712t.3-.713l.7-.7q.3-.3.713-.3t.712.3M6.75 14L12 19.2l5.25-5.2zm-.275-2h11.05L15.05 9h-6.1z",
  orchestrator: "M6 23q-1.25 0-2.125-.875T3 20t.875-2.125T6 17q.35 0 .65.075t.575.2L8.65 15.5q-.7-.775-.975-1.75T7.55 11.8l-2.025-.675q-.425.625-1.075 1T3 12.5q-1.25 0-2.125-.875T0 9.5t.875-2.125T3 6.5t2.125.875T6 9.5v.2l2.025.7q.5-.9 1.338-1.525t1.887-.8V5.9q-.975-.275-1.612-1.063T9 3q0-1.25.875-2.125T12 0t2.125.875T15 3q0 1.05-.65 1.838T12.75 5.9v2.175q1.05.175 1.888.8t1.337 1.525L18 9.7v-.2q0-1.25.875-2.125T21 6.5t2.125.875T24 9.5t-.875 2.125T21 12.5q-.8 0-1.463-.375t-1.062-1l-2.025.675q.15.975-.125 1.938T15.35 15.5l1.425 1.75q.275-.125.575-.187T18 17q1.25 0 2.125.875T21 20t-.875 2.125T18 23t-2.125-.875T15 20q0-.5.163-.962t.437-.838l-1.425-1.775Q13.15 17 11.988 17T9.8 16.425L8.4 18.2q.275.375.438.838T9 20q0 1.25-.875 2.125T6 23",
  claude: "m10.85 13.75l.1.8q.025.2.163.325t.337.125h1.1q.2 0 .338-.125t.162-.325l.1-.8q.2-.075.363-.175t.287-.225l.75.325q.175.075.35.025t.275-.225l.55-.95q.1-.175.063-.35t-.188-.3l-.65-.475q.05-.2.05-.4t-.05-.4l.65-.475q.15-.125.188-.3t-.063-.35l-.55-.95q-.1-.175-.275-.225t-.35.025l-.75.325q-.125-.125-.288-.225t-.362-.175l-.1-.8q-.025-.2-.162-.325T12.55 7h-1.1q-.2 0-.337.125t-.163.325l-.1.8q-.2.075-.362.175t-.288.225l-.75-.325Q9.275 8.25 9.1 8.3t-.275.225l-.55.95q-.1.175-.062.35t.187.3l.65.475Q9 10.8 9 11t.05.4l-.65.475q-.15.125-.187.3t.062.35l.55.95q.1.175.275.225t.35-.025l.75-.325q.125.125.288.225t.362.175M12 12.5q-.625 0-1.062-.437T10.5 11t.438-1.062T12 9.5t1.063.438T13.5 11t-.437 1.063T12 12.5m-6 5.2q-1.425-1.3-2.212-3.037T3 11q0-3.75 2.625-6.375T12 2q3.125 0 5.538 1.838t3.137 4.787l1.3 5.125q.125.475-.175.863T21 15h-2v3q0 .825-.587 1.413T17 20h-2v1q0 .425-.288.713T14 22t-.712-.288T13 21v-2q0-.425.288-.712T14 18h3v-4q0-.425.288-.712T18 13h1.7l-.95-3.875q-.575-2.275-2.45-3.7T12 4Q9.1 4 7.05 6.025T5 10.95q0 1.5.613 2.85t1.737 2.4l.65.6V21q0 .425-.288.713T7 22t-.712-.288T6 21z",
} as const;

function createModelClassBadge(model: ModelCatalogItem): HTMLSpanElement {
  const badge = document.createElement("span");
  badge.setAttribute("aria-hidden", "true");

  const isOrch =
    model.provider === "orchestrator" || model.id.includes("orchestrator");
  const isClaude =
    model.provider === "claude" ||
    model.quotaGroup === "claude_gpt" ||
    model.id.includes("claude");

  let classCss = "class-balanced";
  let pathData: string = MODEL_CLASS_PATHS.balanced;

  if (isOrch) {
    classCss = model.tier === "deep" ? "class-deep" : model.tier === "frontier" ? "class-frontier" : "class-orch";
    pathData = MODEL_CLASS_PATHS.orchestrator;
  } else if (isClaude) {
    classCss = "class-claude";
    pathData = MODEL_CLASS_PATHS.claude;
  } else if (model.tier === "lite") {
    classCss = "class-lite";
    pathData = MODEL_CLASS_PATHS.lite;
  } else if (model.tier === "frontier") {
    classCss = "class-frontier";
    pathData = MODEL_CLASS_PATHS.frontier;
  } else if (model.tier === "deep") {
    classCss = "class-deep";
    pathData = MODEL_CLASS_PATHS.deep;
  }

  badge.className = `model-class-badge ${classCss}`;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "m3-icon");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", pathData);
  svg.appendChild(path);
  badge.appendChild(svg);
  return badge;
}

function renderDynamicModelRows(
  state: StudioState,
  currentModel: string
) {
  const autoBtn = document.querySelector<HTMLButtonElement>(
    '#override-list .model-row[data-model=""]'
  );
  if (autoBtn) {
    autoBtn.classList.toggle("selected", currentModel === "");
  }

  const container = $("dynamic-model-rows");
  container.replaceChildren();

  for (const m of state.catalog) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "model-row";
    btn.dataset.model = m.id;
    btn.classList.toggle("selected", currentModel === m.id);

    const left = document.createElement("span");
    left.className = "model-row-left";

    const badge = createModelClassBadge(m);

    const textWrap = document.createElement("span");
    const title = document.createElement("strong");
    title.className = "model-title";
    title.textContent = formatUpperNoHyphens(m.displayName || m.id);

    const sub = document.createElement("span");
    sub.className = "model-sub";
    const exhausted = isModelQuotaExhausted(m, state);
    sub.textContent = exhausted
      ? `${m.description ?? formatTitleCase(m.tier)} · Quota Exhausted`
      : (m.description ?? `Tier: ${formatTitleCase(m.tier)}`);

    textWrap.append(title, sub);
    left.append(badge, textWrap);

    const right = document.createElement("span");
    right.className = "model-row-right";

    const tag = document.createElement("span");
    tag.className = "tier-tag";
    tag.textContent = exhausted
      ? `${formatTitleCase(m.tier)} · 0%`
      : formatTitleCase(m.tier);

    const check = document.createElement("span");
    check.className = "row-check";
    check.textContent = "✓";

    right.append(tag, check);
    btn.append(left, right);

    btn.addEventListener("click", () => {
      void runSerializedSave(async () => {
        const scope = ($("override-scope") as HTMLSelectElement).value as
          | "global"
          | "session";
        setSaveBadge("SAVING...");
        await app.callServerTool({
          name: "app_set_override",
          arguments: { scope, model: m.id },
        });
        await refreshState();
        setSaveBadge("SAVED");
      });
    });

    container.appendChild(btn);
  }
}

function renderTierStack(
  barEl: HTMLElement,
  legendEl: HTMLElement,
  tierDist: Record<string, number> | undefined,
  total: number
) {
  barEl.replaceChildren();
  legendEl.replaceChildren();
  const tiers: Array<{ key: "lite" | "balanced" | "frontier" | "deep"; label: string }> = [
    { key: "lite", label: "Lite" },
    { key: "balanced", label: "Balanced" },
    { key: "frontier", label: "Frontier" },
    { key: "deep", label: "Deep" },
  ];
  const counts = tiers.map((t) => ({
    ...t,
    count: tierDist?.[t.key] ?? 0,
  }));
  const denom = Math.max(
    1,
    total || counts.reduce((sum, item) => sum + item.count, 0)
  );

  for (const item of counts) {
    if (item.count > 0) {
      const seg = document.createElement("div");
      seg.className = `tier-seg seg-${item.key}`;
      seg.style.width = `${Math.max(2, Math.round((item.count / denom) * 1000) / 10)}%`;
      seg.title = `${item.label}: ${item.count}`;
      barEl.appendChild(seg);
    }

    const leg = document.createElement("span");
    const dot = document.createElement("span");
    dot.className = `tier-dot seg-${item.key}`;
    const pct = total > 0 ? Math.round((item.count / denom) * 100) : 0;
    leg.append(dot, document.createTextNode(`${item.label} ${item.count} (${pct}%)`));
    legendEl.appendChild(leg);
  }
}

function renderOverviewAnalytics(state: StudioState) {
  const a = state.analytics;
  $("ov-kpi-total").textContent = String(a.totalRouted);
  $("ov-kpi-savings").textContent = `${a.averageSavingsPercent}%`;
  $("ov-kpi-score").textContent = `${a.averageScore}/100`;

  const quotaEl = $("ov-kpi-quota");
  const geminiBucket =
    state.usage?.buckets?.find((b) => b.group === "gemini") ??
    state.usage?.buckets?.[0];
  quotaEl.classList.remove("quota-ok", "quota-warn", "quota-bad");
  let quotaSummary = "—";
  if (!geminiBucket) {
    quotaEl.textContent = "—";
  } else if (geminiBucket.exhausted) {
    quotaSummary = "0% Exhausted";
    quotaEl.textContent = quotaSummary;
    quotaEl.classList.add("quota-bad");
  } else {
    const fiveH =
      geminiBucket.fiveHourRemainingPercent !== null
        ? `5h ${geminiBucket.fiveHourRemainingPercent}%`
        : "5h —";
    const wk =
      geminiBucket.weeklyRemainingPercent !== null
        ? `Wk ${geminiBucket.weeklyRemainingPercent}%`
        : "";
    quotaSummary = wk ? `${fiveH} · ${wk}` : fiveH;
    quotaEl.textContent = quotaSummary;
    const minPct = Math.min(
      geminiBucket.fiveHourRemainingPercent ?? 100,
      geminiBucket.weeklyRemainingPercent ?? 100
    );
    quotaEl.classList.add(minPct <= 15 ? "quota-warn" : "quota-ok");
  }

  const ovStatus = $("ov-sync-status");
  if (state.catalogMeta) {
    const syncTime = state.catalogMeta.fetchedAt
      ? `synced ${new Date(state.catalogMeta.fetchedAt).toLocaleTimeString()}`
      : "built-in defaults";
    const statusText = `${state.catalogMeta.count} models active (${formatTitleCase(
      state.catalogMeta.source
    )} · ${syncTime}) · auto-refresh 15s`;
    ovStatus.textContent = statusText;
  }

  renderTierStack(
    $("ov-tier-bar"),
    $("ov-tier-legend"),
    a.tierDistribution,
    a.totalRouted
  );

  const lastEl = $("ov-last-decision");
  const latest = a.recentDecisions[0];
  if (!latest) {
    lastEl.textContent = "Waiting for first routed turn...";
  } else {
    const tierPart = latest.tier ? ` · ${formatTitleCase(latest.tier)}` : "";
    const thinkPart = latest.thinkingLevel
      ? ` · Think ${formatTitleCase(latest.thinkingLevel)}`
      : "";
    lastEl.textContent = `Last turn: ${formatUpperNoHyphens(
      latest.executedModel
    )}${tierPart}${thinkPart} · Score ${latest.weightedScore}/100 · ${
      latest.savingsPercent
    }% saved · "${latest.promptPreview}"`;
  }
}

function renderQuotaCard(state: StudioState) {
  const listEl = $("quota-list");
  const metaEl = $("quota-updated-at");
  const usage = state.usage;

  if (!usage || !usage.buckets || usage.buckets.length === 0) {
    metaEl.textContent =
      "No cached quota snapshot yet — click Refresh Quota to query `agy usage`.";
    listEl.replaceChildren();
    const empty = document.createElement("div");
    empty.className = "muted-xs";
    empty.textContent = "Quota telemetry unavailable or offline.";
    listEl.appendChild(empty);
    return;
  }

  metaEl.textContent = `Last synced ${new Date(usage.fetchedAt).toLocaleTimeString()} via ${formatTitleCase(usage.source)}; 0% providers are automatically skipped.`;
  listEl.replaceChildren();

  for (const b of usage.buckets) {
    const pct =
      b.fiveHourDisabled
        ? 0
        : (b.fiveHourRemainingPercent ?? b.weeklyRemainingPercent ?? 0);

    const row = document.createElement("div");
    row.className = "dist-row";

    const label = document.createElement("span");
    label.className = "mono";
    label.textContent = formatUpperNoHyphens(b.label);

    const status = document.createElement("span");
    status.className = `mono ${
      b.exhausted ? "quota-bad" : pct <= 20 ? "quota-warn" : "quota-ok"
    }`;
    const fiveHText = b.fiveHourDisabled
      ? "5h Disabled"
      : b.fiveHourRemainingPercent !== null
        ? `5h ${b.fiveHourRemainingPercent}%`
        : "5h N/A";
    const wkText =
      b.weeklyRemainingPercent !== null ? `Weekly ${b.weeklyRemainingPercent}%` : "";
    status.textContent = `${fiveHText}${wkText ? ` · ${wkText}` : ""}${
      b.exhausted ? " · Skipped" : ""
    }`;

    const track = document.createElement("div");
    track.className = "meter-track";
    const fill = document.createElement("div");
    fill.className = `meter-fill ${
      b.exhausted ? "bad" : pct <= 20 ? "warn" : "good"
    }`;
    fill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
    track.appendChild(fill);

    row.append(label, status, track);
    listEl.appendChild(row);
  }
}

function renderState(state: StudioState) {
  currentState = state;
  const p = state.preferences;

  const updateBtn = $("btn-check-update");
  const ver = state.version ?? state.updateStatus?.currentVersion ?? "2.1.0";
  if (state.updateStatus?.updateAvailable && state.updateStatus.latestVersion) {
    updateBtn.textContent = `Update v${state.updateStatus.latestVersion}`;
    updateBtn.classList.add("pill-alert");
  } else {
    updateBtn.textContent = `v${ver}`;
    updateBtn.classList.remove("pill-alert");
  }

  const metaEl = $("catalog-sync-meta");
  if (state.catalogMeta) {
    const syncTime = state.catalogMeta.fetchedAt
      ? `synced ${new Date(state.catalogMeta.fetchedAt).toLocaleTimeString()}`
      : "built-in defaults";
    metaEl.textContent = `${state.catalogMeta.count} models active (${formatTitleCase(
      state.catalogMeta.source
    )} · ${syncTime}).`;
  }

  const scope = ($("override-scope") as HTMLSelectElement).value;
  const rule =
    scope === "global" ? state.overrides.global : state.overrides.sessions.default;
  const currentModel = rule?.model ?? "";
  renderDynamicModelRows(state, currentModel);

  const activeLabel = currentModel
    ? formatUpperNoHyphens(
        state.catalog.find((m) => m.id === currentModel)?.displayName ?? currentModel
      )
    : "Auto Routing";
  $("nav-active-target").textContent = activeLabel;
  $("nav-preset-chip").textContent = formatTitleCase(p.preset);

  for (const btn of document.querySelectorAll<HTMLButtonElement>(".preset-card")) {
    btn.classList.toggle("selected", btn.dataset.preset === p.preset);
  }

  ($("sel-catalog-source") as HTMLSelectElement).value =
    p.catalogSource ?? "antigravity";
  ($("chk-auto-sync") as HTMLInputElement).checked = p.autoSyncModels !== false;
  ($("chk-quota-aware") as HTMLInputElement).checked =
    p.quotaAwareRouting !== false;
  ($("chk-free-tier") as HTMLInputElement).checked = p.freeTierOnly;
  ($("chk-hook-inject") as HTMLInputElement).checked = p.hookAutoInject;
  ($("chk-badge") as HTMLInputElement).checked = p.showRoutingBadge;
  ($("sel-badge-style") as HTMLSelectElement).value = p.badgeStyle ?? "card";
  ($("chk-fallback-ovr") as HTMLInputElement).checked = p.allowFallbackOnOverride;
  ($("chk-hybrid-cls") as HTMLInputElement).checked = p.classifierMode === "hybrid";

  for (const axis of ["complexity", "reasoning", "coding", "context"] as const) {
    const pct = Math.round(p.weights[axis] * 100);
    const slider = $(`w-${axis}`) as HTMLInputElement;
    slider.value = String(pct);
    syncRangeProgress(slider);
    $(`w-${axis}-val`).textContent = `${pct}%`;
  }
  ($("t-balanced") as HTMLInputElement).value = String(p.thresholds.balanced);
  ($("t-frontier") as HTMLInputElement).value = String(p.thresholds.frontier);
  ($("t-deep") as HTMLInputElement).value = String(p.thresholds.deep);
  updateThresholdScale();

  ($("chk-hysteresis") as HTMLInputElement).checked =
    p.hysteresis?.enabled !== false;
  const budgetCfg = state.budgetStatus?.config ?? p.budget;
  ($("chk-budget-enabled") as HTMLInputElement).checked = Boolean(
    budgetCfg?.enabled
  );
  ($("budget-daily-limit") as HTMLInputElement).value = String(
    budgetCfg?.dailyLimitUsd ?? 5
  );
  ($("budget-hard-action") as HTMLSelectElement).value =
    budgetCfg?.hardAction ?? "downgrade";
  const spent = state.budgetStatus?.ledger?.dailySpendUsd ?? 0;
  ($("budget-spend-readonly") as HTMLInputElement).value = `$${spent.toFixed(4)}`;

  const enabledList = $("enabled-models-list");
  enabledList.replaceChildren();
  for (const m of state.catalog) {
    const row = document.createElement("label");
    row.className = "setting-row";

    const left = document.createElement("span");
    const strong = document.createElement("strong");
    strong.textContent = formatUpperNoHyphens(m.displayName || m.id);
    const sub = document.createElement("small");
    const exhausted = isModelQuotaExhausted(m, state);
    sub.textContent = exhausted
      ? `Tier: ${formatTitleCase(m.tier)} · Quota Exhausted`
      : `Tier: ${formatTitleCase(m.tier)}`;
    left.append(strong, sub);

    const toggle = document.createElement("input");
    toggle.type = "checkbox";
    toggle.className = "ag-switch";
    toggle.checked = isModelEnabledInPolicy(m.id, p);
    toggle.addEventListener("change", () => {
      const nextBlocked = new Set(currentState?.preferences.blockedModels ?? []);
      const curAllowed = currentState?.preferences.allowedModels ?? [];
      let nextAllowed: string[] | undefined;

      if (toggle.checked) {
        nextBlocked.delete(m.id);
        if (curAllowed.length > 0 && !curAllowed.includes(m.id)) {
          nextAllowed = [...curAllowed, m.id];
        }
      } else {
        nextBlocked.add(m.id);
        if (curAllowed.length > 0) {
          nextAllowed = curAllowed.filter((id) => id !== m.id);
        }
      }
      const patch: Record<string, unknown> = {
        blockedModels: Array.from(nextBlocked),
      };
      if (nextAllowed !== undefined) {
        patch.allowedModels = nextAllowed;
      }
      void savePreferencesPatch(patch);
    });

    row.append(left, toggle);
    enabledList.appendChild(row);
  }

  renderQuotaCard(state);
  renderOverviewAnalytics(state);

  ($("chk-fb-enabled") as HTMLInputElement).checked = p.fallback.enabled;
  ($("fb-retries") as HTMLInputElement).value = String(p.fallback.maxRetriesPerModel);
  ($("fb-threshold") as HTMLInputElement).value = String(
    p.fallback.circuitFailureThreshold
  );
  ($("fb-cooldown") as HTMLInputElement).value = String(
    Math.round(p.fallback.circuitCooldownMs / 1000)
  );

  const circuitEl = $("circuit-list");
  circuitEl.replaceChildren();
  const catalogById = new Map(state.catalog.map((m) => [m.id, m]));
  const orderedIds = [
    ...state.catalog.map((m) => m.id),
    ...Object.keys(state.circuits).filter((id) => !catalogById.has(id)),
  ];

  for (const model of orderedIds) {
    const rec = state.circuits[model];
    if (!rec) continue;
    const itemMeta = catalogById.get(model);
    const exhausted = itemMeta ? isModelQuotaExhausted(itemMeta, state) : false;

    const row = document.createElement("div");
    row.className = "circuit-item";

    const info = document.createElement("div");
    const nameEl = document.createElement("strong");
    nameEl.className = "mono";
    nameEl.textContent = formatUpperNoHyphens(itemMeta?.displayName || model);

    const chain = p.fallback.chains[model] ?? [];
    const chainEl = document.createElement("div");
    chainEl.className = "muted-xs mono";
    chainEl.textContent = `OK ${rec.totalSuccesses} · Fail ${rec.totalFailures} · Chain: ${
      chain.length > 0 ? chain.map(formatUpperNoHyphens).join(" → ") : "None"
    }`;
    info.append(nameEl, chainEl);

    const stateEl = document.createElement("span");
    stateEl.className = `mono ${exhausted ? "quota-bad" : `state-${rec.state}`}`;
    const stateStrong = document.createElement("strong");
    stateStrong.textContent = exhausted
      ? `Quota 0% · ${formatTitleCase(rec.state)}`
      : formatTitleCase(rec.state);
    stateEl.appendChild(stateStrong);

    row.append(info, stateEl);
    circuitEl.appendChild(row);
  }

  const a = state.analytics;
  $("kpi-total").textContent = String(a.totalRouted);
  $("kpi-score").textContent = `${a.averageScore}/100`;
  $("kpi-savings").textContent = `${a.averageSavingsPercent}%`;
  $("kpi-fallback").textContent = `${a.fallbackRatePercent}%`;
  $("kpi-usd").textContent = `$${(a.totalEstimatedSavingsUsd ?? 0).toFixed(4)}`;
  $("kpi-ctx").textContent = `${(a.averageContextTokens ?? 0).toLocaleString()} tok`;
  $("kpi-override").textContent = `${a.overrideRatePercent ?? 0}%`;

  renderTierStack(
    $("analytics-tier-bar"),
    $("analytics-tier-legend"),
    a.tierDistribution,
    a.totalRouted
  );

  const distEl = $("model-dist");
  distEl.replaceChildren();
  const counts = Object.values(a.modelDistribution);
  const maxCount = Math.max(1, ...counts);
  for (const [model, count] of Object.entries(a.modelDistribution)) {
    const row = document.createElement("div");
    row.className = "dist-row";
    const label = document.createElement("span");
    label.className = "mono";
    label.textContent = formatUpperNoHyphens(catalogById.get(model)?.displayName || model);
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
    td.colSpan = 6;
    td.className = "muted-xs";
    td.textContent = "No routing decisions recorded yet.";
    tr.appendChild(td);
    tbody.appendChild(tr);
  } else {
    for (const item of a.recentDecisions.slice(0, 15)) {
      const tr = document.createElement("tr");
      const tdPrompt = document.createElement("td");
      tdPrompt.dataset.label = "Prompt";
      tdPrompt.textContent = item.promptPreview;
      const tdModel = document.createElement("td");
      tdModel.dataset.label = "Provider";
      tdModel.className = "mono";
      tdModel.textContent = formatUpperNoHyphens(item.executedModel);
      const tdTier = document.createElement("td");
      tdTier.dataset.label = "Tier";
      tdTier.className = "mono";
      tdTier.textContent = item.tier ? formatTitleCase(item.tier) : "—";
      const tdScore = document.createElement("td");
      tdScore.dataset.label = "Score";
      tdScore.className = "mono";
      tdScore.textContent = String(item.weightedScore);
      const tdSav = document.createElement("td");
      tdSav.dataset.label = "Savings";
      tdSav.className = "mono";
      tdSav.textContent = `${item.savingsPercent}%`;
      const tdSource = document.createElement("td");
      tdSource.dataset.label = "Source";
      const pill = document.createElement("span");
      pill.className = "source-pill mono";
      pill.textContent = item.source ? formatTitleCase(item.source) : "Auto";
      tdSource.appendChild(pill);
      tr.append(tdPrompt, tdModel, tdTier, tdScore, tdSav, tdSource);
      tbody.appendChild(tr);
    }
  }
}

async function refreshState() {
  const seq = ++refreshSeq;
  try {
    const res = await app.callServerTool({ name: "app_get_state", arguments: {} });
    if (seq === refreshSeq && res.structuredContent) {
      renderState(res.structuredContent as unknown as StudioState);
    }
  } catch (err) {
    setSaveBadge("Error", true);
    console.error("Failed to refresh Gemini Router state:", err);
  }
}

function runSerializedSave(task: () => Promise<void>): Promise<void> {
  saveQueue = saveQueue
    .then(task)
    .catch((err) => {
      setSaveBadge("Error", true);
      console.error("Gemini Router UI operation failed:", err);
    });
  return saveQueue;
}

async function savePreferencesPatch(patch: Record<string, unknown>) {
  return runSerializedSave(async () => {
    setSaveBadge("Saving...");
    await app.callServerTool({
      name: "app_save_preferences",
      arguments: { patch },
    });
    await refreshState();
    setSaveBadge("Saved");
  });
}

async function runLiveSync() {
  return runSerializedSave(async () => {
    setSaveBadge("Syncing...");
    const res = await app.callServerTool({
      name: "app_sync_live",
      arguments: { force: true },
    });
    if (res.structuredContent) {
      renderState(res.structuredContent as unknown as StudioState);
    } else {
      await refreshState();
    }
    setSaveBadge("Synced");
  });
}

function wireEvents() {
  $("btn-theme-cycle").addEventListener("click", () => {
    const order: Array<"auto" | "dark" | "light"> = ["auto", "dark", "light"];
    const next = order[(order.indexOf(themeMode) + 1) % order.length] ?? "auto";
    setThemeMode(next);
  });

  $("btn-sync-live").addEventListener("click", () => void runLiveSync());
  $("btn-sync-quota").addEventListener("click", () => void runLiveSync());
  $("btn-goto-analytics").addEventListener("click", () => switchSection("analytics"));

  // Left nav mobile drawer toggle
  $("btn-nav-drawer").addEventListener("click", () => {
    const nav = $("settings-nav");
    const collapsed = nav.classList.toggle("nav-collapsed");
    $("btn-nav-drawer").setAttribute("aria-expanded", collapsed ? "false" : "true");
    if (!collapsed) requestAnimationFrame(() => updateNavPin());
  });

  // Expandable Accordions (rotating chevron + smooth grid transition)
  for (const trigger of document.querySelectorAll<HTMLButtonElement>(".gfd-expandable-trigger")) {
    trigger.addEventListener("click", () => {
      const container = trigger.closest<HTMLElement>(".gfd-expandable");
      if (!container) return;
      const nextOpen = container.dataset.open !== "true";
      container.dataset.open = nextOpen ? "true" : "false";
      trigger.setAttribute("aria-expanded", nextOpen ? "true" : "false");
    });
  }

  // Reveal hidden="until-found" tabpanel on Find-in-Page match
  for (const panel of document.querySelectorAll<HTMLElement>('.settings-inner [role="tabpanel"]')) {
    panel.addEventListener("beforematch", () => {
      const sec = panel.id.replace("sec-", "") as
        | "general"
        | "tuning"
        | "fallback"
        | "analytics";
      switchSection(sec);
    });
  }

  $("btn-check-update").addEventListener("click", () => {
    void runSerializedSave(async () => {
      setSaveBadge("Checking...");
      const applyUpdate = Boolean(currentState?.updateStatus?.updateAvailable);
      const res = await app.callServerTool({
        name: "app_check_updates",
        arguments: { force: true, applyUpdate },
      });
      await refreshState();
      const sc = res.structuredContent as
        | { updateStatus?: { updateAvailable?: boolean } }
        | undefined;
      setSaveBadge(
        sc?.updateStatus?.updateAvailable ? "Update Ready" : "Up to Date"
      );
    });
  });

  $("btn-reset-defaults").addEventListener("click", () => {
    void runSerializedSave(async () => {
      setSaveBadge("Resetting...");
      await app.callServerTool({
        name: "app_save_preferences",
        arguments: { patch: { resetToPreset: true } },
      });
      await app.callServerTool({
        name: "app_set_override",
        arguments: { scope: "global", clear: true },
      });
      await refreshState();
      setSaveBadge("Saved");
    });
  });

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

  const autoBtn = document.querySelector<HTMLButtonElement>(
    '#override-list .model-row[data-model=""]'
  );
  if (autoBtn) {
    autoBtn.addEventListener("click", () => {
      void runSerializedSave(async () => {
        const scope = ($("override-scope") as HTMLSelectElement).value as
          | "global"
          | "session";
        setSaveBadge("Saving...");
        await app.callServerTool({
          name: "app_set_override",
          arguments: { scope, clear: true },
        });
        await refreshState();
        setSaveBadge("Saved");
      });
    });
  }

  for (const btn of document.querySelectorAll<HTMLButtonElement>(".preset-card")) {
    btn.addEventListener("click", () => {
      void savePreferencesPatch({ preset: btn.dataset.preset ?? "balanced" });
    });
  }

  $("sel-catalog-source").addEventListener("change", (e) => {
    void savePreferencesPatch({
      catalogSource: (e.target as HTMLSelectElement).value,
    });
  });
  $("chk-auto-sync").addEventListener("change", (e) => {
    void savePreferencesPatch({
      autoSyncModels: (e.target as HTMLInputElement).checked,
    });
  });
  $("chk-quota-aware").addEventListener("change", (e) => {
    void savePreferencesPatch({
      quotaAwareRouting: (e.target as HTMLInputElement).checked,
    });
  });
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
  $("sel-badge-style").addEventListener("change", (e) => {
    void savePreferencesPatch({
      badgeStyle: (e.target as HTMLSelectElement).value,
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
    const slider = $(`w-${axis}`) as HTMLInputElement;
    syncRangeProgress(slider);
    slider.addEventListener("input", (e) => {
      const target = e.target as HTMLInputElement;
      syncRangeProgress(target);
      $(`w-${axis}-val`).textContent = `${target.value}%`;
    });
  }
  for (const tid of ["t-balanced", "t-frontier", "t-deep"]) {
    $(tid).addEventListener("input", updateThresholdScale);
  }

  $("btn-save-tuning").addEventListener("click", () => {
    void savePreferencesPatch({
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

  $("btn-save-guardrails").addEventListener("click", () => {
    const dailyVal = Number(($("budget-daily-limit") as HTMLInputElement).value);
    void savePreferencesPatch({
      hysteresis: {
        enabled: ($("chk-hysteresis") as HTMLInputElement).checked,
      },
      budget: {
        enabled: ($("chk-budget-enabled") as HTMLInputElement).checked,
        dailyLimitUsd: Number.isFinite(dailyVal) && dailyVal > 0 ? dailyVal : 5,
        hardAction: ($("budget-hard-action") as HTMLSelectElement).value,
      },
    });
  });

  $("btn-run-diag").addEventListener("click", async () => {
    const prompt =
      ($("diag-input") as HTMLInputElement).value.trim() ||
      "Prove linearizability and diagnose a Redis lock race condition.";
    const ctx = Number(($("diag-ctx") as HTMLSelectElement).value);
    try {
      setSaveBadge("Testing...");
      const res = await app.callServerTool({
        name: "app_test_prompt",
        arguments: {
          prompt,
          contextTokens: ctx > 0 ? ctx : undefined,
          recordTelemetry: false,
        },
      });
      const sc = res.structuredContent as {
        classification?: StudioState["initialClassification"];
      };
      if (sc?.classification) {
        renderDiagnosticClassification(sc.classification);
      }
      setSaveBadge("Ready");
    } catch (err) {
      setSaveBadge("Error", true);
      console.error("Diagnostic test failed:", err);
    }
  });

  $("btn-save-fallback").addEventListener("click", () => {
    void savePreferencesPatch({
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

  $("btn-reset-circuits").addEventListener("click", () => {
    void runSerializedSave(async () => {
      setSaveBadge("Resetting...");
      await app.callServerTool({ name: "app_reset_circuits", arguments: {} });
      await refreshState();
      setSaveBadge("Saved");
    });
  });

  for (const btn of document.querySelectorAll<HTMLButtonElement>(".drill-btn")) {
    btn.addEventListener("click", async () => {
      const errType = btn.dataset.err ?? "rate_limit_429";
      try {
        setSaveBadge("Drilling...");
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
            ex.fallbackTriggered ? "Fallback Succeeded" : "Direct"
          })`;
          out.appendChild(head);
          for (const a of ex.attempts) {
            const line = document.createElement("div");
            line.className = "muted-xs mono";
            line.style.marginTop = "4px";
            line.textContent = `• ${formatUpperNoHyphens(a.model)} (#${
              a.attemptNumber
            }): ${formatTitleCase(a.status)}${a.error ? ` — ${a.error}` : ""}`;
            out.appendChild(line);
          }
        }
        setSaveBadge("Ready");
      } catch (err) {
        setSaveBadge("Error", true);
        console.error("Fault drill failed:", err);
      }
    });
  }

  $("btn-refresh-analytics").addEventListener("click", () => void refreshState());
  $("btn-clear-history").addEventListener("click", () => {
    void runSerializedSave(async () => {
      setSaveBadge("Clearing...");
      await app.callServerTool({ name: "app_clear_history", arguments: {} });
      await refreshState();
      setSaveBadge("Ready");
    });
  });

  window.addEventListener("resize", () => updateNavPin());
  requestAnimationFrame(() => updateNavPin());

  window.addEventListener("focus", () => {
    void refreshState();
  });
  setInterval(() => {
    if (document.visibilityState === "visible") {
      void refreshState();
    }
  }, 15_000);
}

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
  if (sc.initialClassification) {
    renderDiagnosticClassification(sc.initialClassification);
  }
};

wireEvents();

(async () => {
  try {
    await app.connect();
    applyContextTheme(app.getHostContext());
    await refreshState();
  } catch (err) {
    setSaveBadge("Offline", true);
    console.error("Gemini Router UI connection failed:", err);
  }
})();
