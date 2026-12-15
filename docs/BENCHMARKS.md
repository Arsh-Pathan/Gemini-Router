# Gemini Router v2.1 — Offline Routing Benchmark

Evaluated with `npm run eval` ([`eval/benchmark.mjs`](../eval/benchmark.mjs)) against [`eval/dataset.json`](../eval/dataset.json), executing the live TypeScript classifier and directive parser across 120 curated prompts (30 per tier: `lite`, `balanced`, `frontier`, `deep`).

## Summary Metrics

| Metric | Observed Result | Release Gate | Status |
| :--- | :--- | :--- | :--- |
| **Total Prompts** | `120` (30 per tier) | `>= 100` | Pass |
| **Exact Tier Accuracy** | **95.83%** (`115 / 120`) | `>= 90.00%` | Pass |
| **Severe Under-Routing (`deep -> lite`)** | **0** (`0.00%`) | `== 0` | Pass |
| **Override / Indentation Failures** | **0** | `== 0` | Pass |
| **Classification Latency (`p50`)** | **0.276 ms** | — | Pass |
| **Classification Latency (`p95`)** | **1.425 ms** | — | Pass |
| **Classification Latency (`p99`)** | **8.980 ms** | `< 15.000 ms` | Pass |

## Confusion Matrix

```text
actual \ pred | lite          | balanced      | frontier      | deep
-----------------------------------------------------------------------------
lite          | 30            | 0             | 0             | 0
balanced      | 0             | 30            | 0             | 0
frontier      | 0             | 5             | 25            | 0
deep          | 0             | 0             | 0             | 30
```

## Per-Tier Precision, Recall & F1

| Tier | Support | Precision | Recall | F1 Score |
| :--- | :---: | :---: | :---: | :---: |
| `lite` | 30 | `1.0000` | `1.0000` | `1.0000` |
| `balanced` | 30 | `0.8571` | `1.0000` | `0.9231` |
| `frontier` | 30 | `1.0000` | `0.8333` | `0.9091` |
| `deep` | 30 | `1.0000` | `1.0000` | `1.0000` |

## Verified Cost Savings vs. Always Running `GEMINI 4 CARBON`

Measured across the 120-prompt benchmark dataset under the default `balanced` preset:

| Catalog Mode | Overall Avg Savings | `lite` Avg Savings | `balanced` Avg Savings | `frontier` Avg Savings | `deep` Avg Savings |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Antigravity Live (`antigravity`, default)** | **40.2%** | **62.5%** | **62.5%** | **25.0%** | **0.0%** |
| **Gemini Developer API (`gemini-api`)** | **47.8%** | **87.5%** | **62.5%** | **28.8%** | **0.0%** |

## Coverage Categories Included

- **Lightweight & Conversational (`lite`)**: greetings, short translations, definitions, date/unit lookups, simple regex/formatting questions.
- **Negation & Quoted-Text Traps (`lite`)**: prompts containing high-severity keywords inside quotes (`"Translate 'formal proof of deadlock' to French"`) or explicit negations (`"Do NOT do a security audit, just fix a typo"`), verifying zero false escalation.
- **Software Engineering (`balanced`)**: TypeScript/Python/Go/Rust/Java feature implementation, unit tests, schema migrations, REST handlers, refactoring.
- **Systems, Performance & Concurrency (`frontier`)**: lock-free data structures, CUDA kernels, database deadlocks, zero-downtime migrations, complex parsers.
- **Deep Proofs, Consensus & Security Audits (`deep`)**: linearizability/TLA+ proofs, Byzantine consensus, cryptographic threat modeling, Byzantine/distributed race root-cause analysis.
- **Edge & Multi-Turn Cases**: CJK/non-English prompts, unfenced multi-language code, real stack traces vs `"Error: 404"` mentions, short follow-ups with session momentum, `@model:` inline directives with strict Python indentation preservation, and large-context escalation (`200K–600K` tokens).

## Reproducing Locally

```bash
npm run eval
```
