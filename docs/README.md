# Gemini Router Documentation

Welcome to the documentation hub for **Gemini Router (v2.1.0)** — an intelligent prompt-classification, model-routing, quota-aware, and resilient execution plugin for Google Antigravity.

| Document | Audience | Summary |
| :--- | :--- | :--- |
| [**Concepts & Glossary**](CONCEPTS.md) | Users & Contributors | Plain-English explanation of the Alert Card, 4-axis scoring, tiers, thinking effort, quota-aware routing, hysteresis, and circuit breakers. |
| [**Architecture Guide**](ARCHITECTURE.md) | Engineers & Contributors | Deep dive into the 4-axis classifier, model ladders, routing pipeline, `@google/genai` executor, file locking, and Antigravity surfaces. |
| [**Configuration Reference**](CONFIGURATION.md) | Users & Power Users | Complete reference for inline `@model:` / `@tier:` directives, presets, catalog sources, rules, budgets, MCP tools, HTTP proxy, and env vars. |
| [**Contributor Guide**](CONTRIBUTING.md) | Contributors | Repository map, local build/test setup, `build.mjs` bundle checks, plugin invariants, and PR checklist. |
| [**Benchmarks**](BENCHMARKS.md) | Everyone | Offline 120-prompt classification accuracy (`95.83%`), confusion matrix, latency percentiles, and reproduction command. |
| [**Test Results**](TEST_RESULTS.md) | Contributors & Reviewers | Verified summary of all 11 Vitest suites (`105/105` passing), strict `agy plugin validate`, and multi-OS CI coverage. |
| [**Screenshots**](screenshots/) | Everyone | UI screenshots of **Overview & Model**, **Scoring & Tuning**, **Usage & Analytics**, and the **Inline Routing Card**. |
