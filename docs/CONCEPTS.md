# Concepts & Terminology

This guide explains how **Gemini Router** works behind the scenes and what every term in the chat card, Settings Studio, and logs means.

---

## 1. End-to-End Flow

```text
Your Prompt (+ Context / Files)
  │
  ├─► 1. Inline Directive Parser (@model:..., @tier:..., @thinking:..., @route:auto)
  ├─► 2. Override Check (Inline > Request > Session > Global)
  ├─► 3. 4-Axis Local Classifier (Complexity, Reasoning, Coding, Context -> 0-100 score)
  ├─► 4. Guardrails & Adjustments (Peak-Escalation Guard, Rules, Hysteresis, Quota, Budget)
  ├─► 5. Model + Thinking Effort + Fallback Chain Selection
  └─► 6. Output Delivery:
          • Antigravity PreInvocation Hook (GFM Alert Card + agent/subagent guidance)
          • MCP Server & Settings Studio (interactive UI + Interactions API execution)
          • Optional Local HTTP Proxy (127.0.0.1:8787 for CLI / external SDKs)
```

---

## 2. Chat Alert Card Anatomy

When **Inline Routing Badge** is enabled (default `badgeStyle: "card"`), every user turn begins with an adaptive GitHub-flavored Markdown alert card:

- **Alert Type**:
  - **`[!TIP]`** (green): Lightweight prompt (`LITE`) or `>= 50%` estimated savings vs. `GEMINI 4 CARBON`.
  - **`[!NOTE]`** (blue): Standard balanced, frontier, or deep routing.
  - **`[!WARNING]`** (amber): A budget guardrail downgrade triggered, or an account quota bucket hit `0%` / `disabled`.
- **Model Name** (e.g., `GEMINI 4 HYDROGEN`, `GEMINI 4 NEON`, `GEMINI 4 CARBON`, `ORCHESTRATOR NEON`, `CLAUDE SONNET 5.5`): Formatted in **uppercase without hyphens** across all UI surfaces.
- **Tier**:
  - **`LITE`**: Greetings, translations, quick lookups, simple formatting.
  - **`BALANCED`**: Everyday engineering, refactoring, API routes, unit tests, SQL migrations.
  - **`FRONTIER`**: Systems design, performance bottlenecks, complex debugging, multi-module synthesis.
  - **`DEEP`**: Formal proofs, consensus protocols, distributed race conditions, security threat modeling.
- **Thinking Effort (`MINIMAL` / `LOW` / `MEDIUM` / `HIGH` / `XHIGH`)**: Internal reasoning budget (`thinking_level`). Mapped to live Antigravity variants (such as `gemini-4-hydrogen-low` vs. `gemini-4-neon-high`) and clamped automatically to each model's supported effort range.
- **`AUTO` vs. `OVERRIDE`**:
  - **`AUTO`**: Picked dynamically by the 4-axis classifier.
  - **`OVERRIDE GLOBAL / SESSION / INLINE`**: Pinned explicitly via Settings or an inline directive (e.g., `@model:carbon`).
- **Weighted Score (`0–100`) & Meter (`███░░░░░░░`)**: Composite score from your active weights (default `balanced`: Complexity `25%`, Reasoning `35%`, Coding `25%`, Context `15%`), compared against tier cutoffs (`>= 24` Balanced, `>= 52` Frontier, `>= 76` Deep).
- **Four Scoring Axes**:
  - **`C` (Complexity)**: Multi-step instructions, acceptance criteria, system trade-offs.
  - **`R` (Reasoning)**: Root-cause analysis, mathematical proofs, concurrency/deadlock signals, security audits. (Ignores quoted strings and negated phrases like `"What does Error 404 mean?"`.)
  - **`CODE` (Coding)**: Fenced code blocks, stack traces, SQL/systems syntax density, error diagnostics.
  - **`CTX` (Context)**: Prompt length, conversation transcript size, and attached file pressure.
- **`SAVED %` / `EST. USD SAVED`**: Estimated cost reduction compared against always running prompts on `GEMINI 4 CARBON`.
- **`QUOTA` (`5H` / `WK`)**: Live Antigravity quota remaining from `agy usage` (**5H** = rolling 5-hour window, **WK** = weekly limit).
- **`HYSTERESIS`**: Session Momentum held the previous turn's higher tier on a short follow-up so the model doesn't downgrade mid-task.
- **`RULE`**: A declarative rule or category route (`background`, `think`, `longContext`, `webSearch`, `code`) matched the prompt.

---

## 3. Core Intelligence & Reliability Mechanisms

- **Peak-Escalation Guard**: Prevents short-but-hard prompts (e.g., `"Prove by induction that this lock-free ring buffer has no race condition"`) from being dragged into `LITE` simply because `CTX` is `0`.
- **Session Momentum Hysteresis**: Holds tier stability across short follow-up messages (e.g., `"Now fix line 42"`) up to `stickyTurns`, while immediately resetting on trivial interrupts like `"Thanks!"`.
- **Live Catalog & Quota-Aware Routing**: Periodically syncs live models from `agy models` (`models-cache.json`, 6h TTL) and provider quotas from `agy usage` (`usage-cache.json`, 5m TTL). When a quota bucket (such as `Claude and GPT models`) reaches `0%` or `disabled`, affected models are skipped automatically.
- **Spend Guardrails (Budgets)**: Optional daily and monthly USD limits tracked in `budget.json`. At `softLimitRatio` (default `80%`), heavy tiers step down softly; at `100%`, `hardAction` enforces either `downgrade` (cheapest eligible model) or `block` (throws `RouterBudgetExceededError` in auto mode while still permitting explicit `@model:` overrides).
- **Fallback Cascade & Circuit Breakers**:
  - **`CLOSED`**: Model is healthy and accepts primary traffic.
  - **`OPEN`**: Model tripped after `circuitFailureThreshold` consecutive errors; skipped until `circuitCooldownMs` expires.
  - **`HALF OPEN`**: Cooldown elapsed; a single-flight atomic probe lease allows one test call across processes before re-closing or re-opening the circuit.
