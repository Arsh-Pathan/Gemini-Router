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
  line1.textContent = `RESULT: ${formatUpperNoHyphens(
    c.selectedModelDisplay
  )}${variantTag} · TIER ${formatUpperNoHyphens(c.tier)} · THINKING ${formatUpperNoHyphens(
    c.thinkingLevel
  )} · SUBAGENT ${formatUpperNoHyphens(c.subagentTarget)}`;

  const line2 = document.createElement("div");
  line2.className = "muted-xs mono";
  line2.style.marginTop = "4px";
  const quotaPart = c.quotaStatusNote ? ` · QUOTA ${c.quotaStatusNote.toUpperCase()}` : "";
  line2.textContent = `SCORE ${c.weightedScore}/100 (C:${c.dimensions.complexity} R:${c.dimensions.reasoning} CODE:${c.dimensions.coding} CTX:${c.dimensions.context})${quotaPart}`;
  out.append(line1, line2);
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

    const spark = document.createElement("span");
    spark.className = "spark-icon";

    const textWrap = document.createElement("span");
    const title = document.createElement("strong");
    title.className = "model-title";
    title.textContent = formatUpperNoHyphens(m.displayName || m.id);

    const sub = document.createElement("span");
    sub.className = "model-sub";
    const exhausted = isModelQuotaExhausted(m, state);
    sub.textContent = exhausted
      ? `${m.description ?? m.tier} · QUOTA EXHAUSTED`
      : (m.description ?? `Tier: ${formatUpperNoHyphens(m.tier)}`);

    textWrap.append(title, sub);
    left.append(spark, textWrap);

    const right = document.createElement("span");
    right.className = "model-row-right";

    const tag = document.createElement("span");
    tag.className = "tier-tag";
    tag.textContent = exhausted
      ? `${formatUpperNoHyphens(m.tier)} · 0%`
      : formatUpperNoHyphens(m.tier);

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
    { key: "lite", label: "LITE" },
    { key: "balanced", label: "BALANCED" },
    { key: "frontier", label: "FRONTIER" },
    { key: "deep", label: "DEEP" },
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
  if (!geminiBucket) {
    quotaEl.textContent = "—";
  } else if (geminiBucket.exhausted) {
    quotaEl.textContent = "0% EXHAUSTED";
    quotaEl.classList.add("quota-bad");
  } else {
    const fiveH =
      geminiBucket.fiveHourRemainingPercent !== null
        ? `5H ${geminiBucket.fiveHourRemainingPercent}%`
        : "5H —";
    const wk =
      geminiBucket.weeklyRemainingPercent !== null
        ? `WK ${geminiBucket.weeklyRemainingPercent}%`
        : "";
    quotaEl.textContent = wk ? `${fiveH} · ${wk}` : fiveH;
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
    ovStatus.textContent = `${state.catalogMeta.count} models active (${formatUpperNoHyphens(
      state.catalogMeta.source
    )} · ${syncTime}) · auto-refresh 15s`;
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
    const tierPart = latest.tier ? ` · ${formatUpperNoHyphens(latest.tier)}` : "";
    const thinkPart = latest.thinkingLevel
      ? ` · THINK ${formatUpperNoHyphens(latest.thinkingLevel)}`
      : "";
    lastEl.textContent = `LAST TURN: ${formatUpperNoHyphens(
      latest.executedModel
    )}${tierPart}${thinkPart} · SCORE ${latest.weightedScore}/100 · ${
      latest.savingsPercent
    }% SAVED · "${latest.promptPreview}"`;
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

  metaEl.textContent = `Last synced ${new Date(usage.fetchedAt).toLocaleTimeString()} via ${usage.source.toUpperCase()}; 0% providers are automatically skipped.`;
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
      ? "5H DISABLED"
      : b.fiveHourRemainingPercent !== null
        ? `5H ${b.fiveHourRemainingPercent}%`
        : "5H N/A";
    const wkText =
      b.weeklyRemainingPercent !== null ? `WEEKLY ${b.weeklyRemainingPercent}%` : "";
    status.textContent = `${fiveHText}${wkText ? ` · ${wkText}` : ""}${
      b.exhausted ? " · SKIPPED" : ""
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

  // Update pill & sync metadata
  const updateBtn = $("btn-check-update");
  const ver = state.version ?? state.updateStatus?.currentVersion ?? "2.1.0";
  if (state.updateStatus?.updateAvailable && state.updateStatus.latestVersion) {
    updateBtn.textContent = `UPDATE v${state.updateStatus.latestVersion}`;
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
    metaEl.textContent = `${state.catalogMeta.count} models active (${formatUpperNoHyphens(
      state.catalogMeta.source
    )} · ${syncTime}).`;
  }

  // Override selection & dynamic model rows
  const scope = ($("override-scope") as HTMLSelectElement).value;
  const rule =
    scope === "global" ? state.overrides.global : state.overrides.sessions.default;
  const currentModel = rule?.model ?? "";
  renderDynamicModelRows(state, currentModel);

  // Presets
  for (const btn of document.querySelectorAll<HTMLButtonElement>(".preset-card")) {
    btn.classList.toggle("selected", btn.dataset.preset === p.preset);
  }

  // Behavior & Sync switches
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

  // Hysteresis & Daily Budget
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
    const exhausted = isModelQuotaExhausted(m, state);
    sub.textContent = exhausted
      ? `Tier: ${formatUpperNoHyphens(m.tier)} · Quota Exhausted`
      : `Tier: ${formatUpperNoHyphens(m.tier)}`;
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

  // Quota card & Overview analytics
  renderQuotaCard(state);
  renderOverviewAnalytics(state);

  // Fallback policy
  ($("chk-fb-enabled") as HTMLInputElement).checked = p.fallback.enabled;
  ($("fb-retries") as HTMLInputElement).value = String(p.fallback.maxRetriesPerModel);
  ($("fb-threshold") as HTMLInputElement).value = String(
    p.fallback.circuitFailureThreshold
  );
  ($("fb-cooldown") as HTMLInputElement).value = String(
    Math.round(p.fallback.circuitCooldownMs / 1000)
  );

  // Circuit breakers & chains (ordered by active catalog first)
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
    chainEl.textContent = `OK ${rec.totalSuccesses} · FAIL ${rec.totalFailures} · CHAIN: ${
      chain.length > 0 ? chain.map(formatUpperNoHyphens).join(" → ") : "NONE"
    }`;
    info.append(nameEl, chainEl);

    const stateEl = document.createElement("span");
    stateEl.className = `mono ${exhausted ? "quota-bad" : `state-${rec.state}`}`;
    const stateStrong = document.createElement("strong");
    stateStrong.textContent = exhausted
      ? `QUOTA 0% · ${formatUpperNoHyphens(rec.state)}`
      : formatUpperNoHyphens(rec.state);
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
  $("kpi-usd").textContent = `$${(a.totalEstimatedSavingsUsd ?? 0).toFixed(4)}`;
  $("kpi-ctx").textContent = `${(a.averageContextTokens ?? 0).toLocaleString()} TOK`;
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
      tdPrompt.textContent = item.promptPreview;
      const tdModel = document.createElement("td");
      tdModel.className = "mono";
      tdModel.textContent = formatUpperNoHyphens(item.executedModel);
      const tdTier = document.createElement("td");
      tdTier.className = "mono";
      tdTier.textContent = item.tier ? formatUpperNoHyphens(item.tier) : "—";
      const tdScore = document.createElement("td");
      tdScore.className = "mono";
      tdScore.textContent = String(item.weightedScore);
      const tdSav = document.createElement("td");
      tdSav.className = "mono";
      tdSav.textContent = `${item.savingsPercent}%`;
      const tdSource = document.createElement("td");
      const pill = document.createElement("span");
      pill.className = "source-pill mono";
      pill.textContent = item.source ? formatUpperNoHyphens(item.source) : "AUTO";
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
    setSaveBadge("ERROR", true);
    console.error("Failed to refresh Gemini Router state:", err);
  }
}

function runSerializedSave(task: () => Promise<void>): Promise<void> {
  saveQueue = saveQueue
    .then(task)
    .catch((err) => {
      setSaveBadge("ERROR", true);
      console.error("Gemini Router UI operation failed:", err);
    });
  return saveQueue;
}

async function savePreferencesPatch(patch: Record<string, unknown>) {
  return runSerializedSave(async () => {
    setSaveBadge("SAVING...");
    await app.callServerTool({
      name: "app_save_preferences",
      arguments: { patch },
    });
    await refreshState();
    setSaveBadge("SAVED");
  });
}

async function runLiveSync() {
  return runSerializedSave(async () => {
    setSaveBadge("SYNCING...");
    const res = await app.callServerTool({
      name: "app_sync_live",
      arguments: { force: true },
    });
    if (res.structuredContent) {
      renderState(res.structuredContent as unknown as StudioState);
    } else {
      await refreshState();
    }
    setSaveBadge("SYNCED");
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

  $("btn-check-update").addEventListener("click", () => {
    void runSerializedSave(async () => {
      setSaveBadge("CHECKING...");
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
        sc?.updateStatus?.updateAvailable ? "UPDATE READY" : "UP TO DATE"
      );
    });
  });

  $("btn-reset-defaults").addEventListener("click", () => {
    void runSerializedSave(async () => {
      setSaveBadge("RESETTING...");
      await app.callServerTool({
        name: "app_save_preferences",
        arguments: { patch: { resetToPreset: true } },
      });
      await app.callServerTool({
        name: "app_set_override",
        arguments: { scope: "global", clear: true },
      });
      await refreshState();
      setSaveBadge("SAVED");
    });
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

  // Static AUTO ROUTING button handler
  const autoBtn = document.querySelector<HTMLButtonElement>(
    '#override-list .model-row[data-model=""]'
  );
  if (autoBtn) {
    autoBtn.addEventListener("click", () => {
      void runSerializedSave(async () => {
        const scope = ($("override-scope") as HTMLSelectElement).value as
          | "global"
          | "session";
        setSaveBadge("SAVING...");
        await app.callServerTool({
          name: "app_set_override",
          arguments: { scope, clear: true },
        });
        await refreshState();
        setSaveBadge("SAVED");
      });
    });
  }

  for (const btn of document.querySelectorAll<HTMLButtonElement>(".preset-card")) {
    btn.addEventListener("click", () => {
      void savePreferencesPatch({ preset: btn.dataset.preset ?? "balanced" });
    });
  }

  // Behavior & Sync controls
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
    $(`w-${axis}`).addEventListener("input", (e) => {
      $(`w-${axis}-val`).textContent = `${(e.target as HTMLInputElement).value}%`;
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
      setSaveBadge("TESTING...");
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
      setSaveBadge("READY");
    } catch (err) {
      setSaveBadge("ERROR", true);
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
      setSaveBadge("RESETTING...");
      await app.callServerTool({ name: "app_reset_circuits", arguments: {} });
      await refreshState();
      setSaveBadge("SAVED");
    });
  });

  for (const btn of document.querySelectorAll<HTMLButtonElement>(".drill-btn")) {
    btn.addEventListener("click", async () => {
      const errType = btn.dataset.err ?? "rate_limit_429";
      try {
        setSaveBadge("DRILLING...");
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
        setSaveBadge("READY");
      } catch (err) {
        setSaveBadge("ERROR", true);
        console.error("Fault drill failed:", err);
      }
    });
  }

  $("btn-refresh-analytics").addEventListener("click", () => void refreshState());
  $("btn-clear-history").addEventListener("click", () => {
    void runSerializedSave(async () => {
      setSaveBadge("CLEARING...");
      await app.callServerTool({ name: "app_clear_history", arguments: {} });
      await refreshState();
      setSaveBadge("READY");
    });
  });

  // Live auto-refresh every 15s while visible + on window focus
  window.addEventListener("focus", () => {
    void refreshState();
  });
  setInterval(() => {
    if (document.visibilityState === "visible") {
      void refreshState();
    }
  }, 15_000);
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
    setSaveBadge("OFFLINE", true);
    console.error("Gemini Router UI connection failed:", err);
  }
})();
