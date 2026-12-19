import type { DimensionBreakdown, RouteCategory, SignalMatch } from "../types.js";
import { isDenseScriptCharCode, splitCodeAndProse } from "./tokenizer.js";

export interface SignalExtractOptions {
  transcriptOnlyContext?: boolean;
  recentContextText?: string;
  _allowContextInheritance?: boolean;
}

export interface SignalAnalysis {
  dimensions: DimensionBreakdown;
  signals: SignalMatch[];
  codeBlockCount: number;
  hasStackTrace: boolean;
  expectsLongOutput: boolean;
  wordCount: number;
  isExplicitTrivial: boolean;
  isEditorialTrivial: boolean;
  usesFullTranscriptContext: boolean;
  routeCategory: RouteCategory;
  proseText: string;
  codeText: string;
}

interface PatternRule {
  dimension: keyof DimensionBreakdown;
  label: string;
  regex: RegExp;
  impact: number;
  scope?: "instruction" | "full" | "code";
}

const PATTERN_RULES: PatternRule[] = [
  // Complexity (multi-step, constraints, architecture, cross-domain)
  {
    dimension: "complexity",
    label: "multi-step orchestration",
    regex:
      /\b(step[- ]by[- ]step|end[- ]to[- ]end|full[- ]stack|pipeline|workflow|orchestrat\w*|multi[- ]stage|roadmap|migration plan|phases?)\b/i,
    impact: 20,
    scope: "instruction",
  },
  {
    dimension: "complexity",
    label: "strict constraints & requirements",
    regex:
      /\b(constraints?|requirements?|acceptance criteria|trade[- ]?offs?|edge cases?|invariants?|backward[- ]compatible|idempoten\w*|sla|slo)\b/i,
    impact: 16,
    scope: "instruction",
  },
  {
    dimension: "complexity",
    label: "system-level scope",
    regex:
      /\b(architect(?:ure|ural)?|microservice\w*|distributed|multi[- ]tenant|schema design|event[- ]driven|observability|deployment|high availability|failover)\b/i,
    impact: 20,
    scope: "instruction",
  },
  {
    dimension: "complexity",
    label: "comparative synthesis",
    regex:
      /\b(compare|contrast|evaluate|benchmark|pros and cons|matrix|deep dive|comprehensive|thorough|exhaustive)\b/i,
    impact: 12,
    scope: "instruction",
  },
  {
    dimension: "complexity",
    label: "simple lookup / quick task",
    regex:
      /^(hi|hello|hey|thanks|thank you|what is|who is|when was|where is|what does|how do you spell|define |translate |convert |format |rephrase |summarize briefly|tl;?dr)\b/i,
    impact: -22,
    scope: "instruction",
  },

  // Reasoning (math, proofs, root-cause, security, formal logic)
  {
    dimension: "reasoning",
    label: "formal mathematical proof",
    regex:
      /\b(prove|formal proof|by induction|theorem|lemma\w*|bijection|spectral theorem|np[- ]hard\w*|nash equilibrium|strong duality|type soundness|ergodicity|flp impossibility)\b/i,
    impact: 70,
    scope: "instruction",
  },
  {
    dimension: "reasoning",
    label: "quantitative & algorithmic analysis",
    regex:
      /(?:\b(proof|induction|eigen\w*|differential|bayesian|markov|convex|big[- ]o|amortized|asymptotic|recurrence|lipschitz|kkt|polynomial time)\b|(?<!\w)o\([^)\n]{1,40}\)(?!\w))/i,
    impact: 22,
    scope: "instruction",
  },
  {
    dimension: "reasoning",
    label: "concurrency & protocol verification",
    regex:
      /\b(linearizabilit\w*|linearizable|serializabilit\w*|consensus|raft|paxos|byzantine|happens[- ]before|memory barrier\w*)\b/i,
    impact: 38,
    scope: "instruction",
  },
  {
    dimension: "reasoning",
    label: "concurrency & race diagnosis",
    regex:
      /\b(race condition\w*|workers?\s+race|race\s+on|deadlock\w*|livelock\w*|atomic\w*|lock[- ]free|distributed lock\w*|data race|use-after-free)\b/i,
    impact: 20,
    scope: "instruction",
  },
  {
    dimension: "reasoning",
    label: "formal security audit & threat modeling",
    regex:
      /\b(security audit|threat model\w*|vulnerability audit|exploit chain\w*|side[- ]channel|zero[- ]knowledge|speculative execution)\b/i,
    impact: 36,
    scope: "instruction",
  },
  {
    dimension: "reasoning",
    label: "security & vulnerability analysis",
    regex:
      /\b(vulnerabilit\w*|exploit\w*|xss|csrf|ssrf|sql injection|privilege escalation|cryptograph\w*|oauth|jwt signature|constant-time)\b/i,
    impact: 34,
    scope: "instruction",
  },
  {
    dimension: "reasoning",
    label: "root-cause debugging",
    regex:
      /\b(root cause|why does|why is [^.\n]{0,80} failing|intermittent|flaky|heisenbug|memory leak\w*|corrupt\w*|sigkill|segfault|silent (?:data )?corrupt\w*|regress\w*|diagnose|investigate|subtle bug)\b/i,
    impact: 28,
    scope: "instruction",
  },
  {
    dimension: "reasoning",
    label: "analytical & causal thinking",
    regex:
      /\b(analyze|reason|deduce|infer|optimize|bottleneck|trade[- ]?offs?|design decision|first principles|counterexample)\b/i,
    impact: 18,
    scope: "instruction",
  },

  // Coding difficulty
  {
    dimension: "coding",
    label: "systems / compiler / kernel / GPU",
    regex:
      /(?:\b(rust|tokio|cargo|llvm|webassembly|wasm|cuda|shader|kernel|allocator|simd|ast|parser|compiler|bytecode|virtual machine|ebpf|grpc|false sharing|warp divergence)\b|(?<![\w+])c\+\+(?![\w+]))/i,
    impact: 42,
    scope: "full",
  },
  {
    dimension: "reasoning",
    label: "systems / low-level architecture reasoning",
    regex:
      /(?:\b(llvm|webassembly|wasm|cuda|shader|kernel|allocator|simd|compiler|bytecode|virtual machine|ebpf|false sharing|warp divergence|borrow checker|wal)\b|(?<![\w+])c\+\+(?![\w+]))/i,
    impact: 22,
    scope: "instruction",
  },
  {
    dimension: "coding",
    label: "refactoring & codebase engineering",
    regex:
      /\b(refactor|implement|rewrite|migrate|state machine|circuit breaker|rate limiter|middleware|endpoint|route handler|scheduler|websocket|(?:sse|websocket|grpc|http|token|response|event|data)\s+streaming|streaming\s+(?:api|response|endpoint|pipeline|parser|protocol|chunks?)|sdk|plugin|mcp server|api integration)\b/i,
    impact: 28,
    scope: "instruction",
  },
  {
    dimension: "coding",
    label: "language & framework engineering",
    regex:
      /(?:\b(typescript|javascript|node\.?js|python|fastapi|django|flask|pydantic|golang|\bgo\s+(?:func|goroutine|channel|struct|interface)|goroutine|java|spring boot|jvm|csharp|dotnet|asp\.net|swift|swiftui|kotlin|coroutine|ruby|rails|php|laravel|bash|zsh|shell script|powershell|terraform|hcl|kubernetes|k8s|helm|kubectl|docker|dockerfile|graphql|apollo|express|nextjs|react|vue|svelte|zod|validation|pagination|authentication|authorization|binary tree)\b|(?<![\w#])c#(?![\w#]))/i,
    impact: 20,
    scope: "full",
  },
  {
    dimension: "coding",
    label: "testing & verification",
    regex:
      /\b(unit tests?|integration tests?|e2e|vitest|pytest|jest|fuzz\w*|property[- ]based|mock\w*|test suite|typecheck|strict typescript)\b/i,
    impact: 20,
    scope: "instruction",
  },
  {
    dimension: "coding",
    label: "database & query engineering",
    regex:
      /\b(postgres|postgresql|sqlite|mysql|mariadb|mongodb|dynamodb|sql|query plan|explain analyze|transaction|isolation level|db migration|schema migration|migration|orm|prisma|drizzle|typeorm|redis|sharding|(?:db|database|sql|table|postgres|sqlite|mysql|b-?tree|composite|unique|gin|gist)\s+index(?:es|ing)?|(?:table|db|database|kafka|topic)\s+partition(?:s|ing)?)\b/i,
    impact: 22,
    scope: "full",
  },
  {
    dimension: "coding",
    label: "simple syntax / snippet",
    regex:
      /\b(hello world|say hello in|one[- ]liner|regex for|how do i print|syntax for|css center|flexbox center|git status|rename variable)\b/i,
    impact: -20,
    scope: "instruction",
  },

  // Context pressure signals
  {
    dimension: "context",
    label: "large context synthesis",
    regex:
      /\b(entire codebase|all files|whole repo|across the repository|long document|transcript|full log|synthesize all|every module)\b/i,
    impact: 22,
    scope: "instruction",
  },
  {
    dimension: "context",
    label: "long output / specification",
    regex:
      /\b(complete implementation|production[- ]ready|full source|comprehensive report|detailed spec|end[- ]to[- ]end guide)\b/i,
    impact: 12,
    scope: "instruction",
  },

  // Multilingual / CJK signals (cannot rely on ASCII \b boundaries)
  {
    dimension: "complexity",
    label: "multilingual simple lookup / translation",
    regex: /(翻译|是什么|你好|谢谢|总结一下|翻訳|とは|번역|무엇)/,
    impact: -20,
    scope: "instruction",
  },
  {
    dimension: "complexity",
    label: "multilingual system architecture",
    regex: /(分布式|微服务|架构|高并发|分散|アーキテクチャ|분산|아키텍처)/,
    impact: 24,
    scope: "instruction",
  },
  {
    dimension: "coding",
    label: "multilingual software engineering",
    regex: /(实现|重构|单元测试|数据库|索引|中间件|并发|内存泄漏|実装|リファクタ|単体テスト|구현|리팩토링)/,
    impact: 24,
    scope: "instruction",
  },
  {
    dimension: "reasoning",
    label: "multilingual concurrency & root-cause",
    regex: /(死锁|竞态|排查根因|原因|デッドロック|調査|데드락|레이스 컨디션|원인)/,
    impact: 48,
    scope: "instruction",
  },
  {
    dimension: "reasoning",
    label: "multilingual formal proof & security audit",
    regex:
      /(证明|定理|线性一致|安全审计|漏洞|零知识|脅威|証明|線形化|セキュリティ監査|脆弱性|증명|선형화|보안 감사|취약점|위협 모델)/,
    impact: 70,
    scope: "instruction",
  },
];

const STACK_TRACE_REGEX =
  /(Traceback \(most recent call last\)|at\s+\S+\s*\([^)\n]+:\d+(?::\d+)?\)|Exception in thread\s+["']?\S+|\bpanic:\s*\S+|Error:\s+\S[^\n]*\r?\n\s+at\s+\S+)/i;

const NEGATION_WINDOW_REGEX =
  /\b(do\s+not|don't|does\s+not|doesn't|did\s+not|didn't|no\s+need\s+to|not\s+needed|without|skip|avoid|not\s+a|never|ignore|instead\s+of|rather\s+than)\b/i;

const META_PREFIX_REGEX =
  /^\s*(translate|define|what does|how do you spell|format|rephrase)\b/i;

const EDITORIAL_TRIVIAL_REGEX =
  /\b(fix\s+(?:a\s+|the\s+)?typo|typos?\s+in|spelling\s+(?:error|mistake)|grammar\s+check|comment\s+above|update\s+readme|commit\s+message|make\s+(?:it|this|that)\s+sho(?:r)?ter|sho(?:r)?ter\s+version|more\s+concise|trim\s+(?:it|this)\s+down)\b/i;

const CONTINUATION_PROMPT_REGEX =
  /^\s*(?:continue|contniue|go\s+on|proceed|keep\s+going|carry\s+on|next(?:\s+step)?|resume)[!.,?\s]*$/i;

const DEICTIC_REFERENCE_REGEX =
  /\b(this|that|it|above|previous|these|those|what\s+about|same\s+thing|for\s+the\s+case\s+of\s+this|actual\s+improvements?)\b/i;

const FULL_TRANSCRIPT_SYNTHESIS_REGEX =
  /\b(entire\s+(?:codebase|conversation|chat|thread|transcript)|whole\s+(?:repo|conversation|chat|transcript)|all\s+files|across\s+the\s+repository|long\s+document|full\s+log|synthesize\s+all|every\s+module|summarize\s+the\s+(?:conversation|transcript|thread))\b/i;

const EXPLICIT_TRIVIAL_REGEX =
  /^\s*(hi|hello|hey|yo|sup|thanks|thank you|thx|ok|okay|cool|got it|sounds good|bye|goodbye|ping|test)[!.,?\s]*$/i;

const UNFENCED_CODE_STARTER_REGEX =
  /^\s*(?:export\s+)?(?:async\s+)?(?:def|class|function|const|let|var|import|from\s+\S+\s+import|package|func|fn|pub\s+fn|impl|struct|enum|interface|type|public\s+(?:static|class|interface|void|async)|private\s+|protected\s+|SELECT\s+|INSERT\s+INTO|UPDATE\s+\S+\s+SET|CREATE\s+TABLE|resource\s+"|apiVersion:|FROM\s+\S+\s+(?:AS\s+)?|RUN\s+|#!\/)/;

const UNFENCED_CODE_SYNTAX_REGEX =
  /(?:=>|::|:=|===|!==|\|\||&&|\breturn\s+[^;\n]+;|\w+\.\w+\([^)\n]*\);?\s*$|\{\s*$|^\s*\};?\s*$)/;

function clampScore(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

/**
 * Counts effective words across both whitespace-delimited scripts and dense
 * non-spaced scripts (CJK/Kana/Hangul/Thai) so CJK prompts don't look like 1-word trivial inputs.
 */
export function countEffectiveWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;

  const tokens = trimmed.split(/\s+/);
  let total = 0;

  for (const token of tokens) {
    if (!token) continue;
    let denseChars = 0;
    let hasNonDense = false;

    for (let i = 0; i < token.length; i++) {
      if (isDenseScriptCharCode(token.charCodeAt(i))) {
        denseChars++;
      } else {
        hasNonDense = true;
      }
    }

    if (denseChars > 0) {
      total += Math.ceil(denseChars / 1.8) + (hasNonDense ? 1 : 0);
    } else {
      total += 1;
    }
  }

  return total;
}

function stripQuotedLiterals(text: string): string {
  return text
    .replace(/"[^"\n]{1,240}"/g, " ")
    .replace(/(?<!\w)'[^'\n]{1,240}'(?!\w)/g, " ");
}

function isNegatedAt(text: string, matchIndex: number): boolean {
  const windowStart = Math.max(0, matchIndex - 36);
  const rawPrefix = text.slice(windowStart, matchIndex);
  const clausePrefix = rawPrefix.split(/[.!?;,\n]/).pop() ?? "";
  return NEGATION_WINDOW_REGEX.test(clausePrefix);
}

function hasUnnegatedMatch(text: string, regex: RegExp, allowNegationFilter: boolean): boolean {
  if (!allowNegationFilter) {
    return regex.test(text);
  }
  const flags = regex.flags.includes("g") ? regex.flags : `${regex.flags}g`;
  const globalRegex = new RegExp(regex.source, flags);
  let match: RegExpExecArray | null;
  let checks = 0;
  while ((match = globalRegex.exec(text)) !== null && checks < 12) {
    checks++;
    if (!isNegatedAt(text, match.index)) {
      return true;
    }
    if (match[0].length === 0) {
      globalRegex.lastIndex++;
    }
  }
  return false;
}

function detectUnfencedCode(proseText: string): {
  unfencedCodeLines: number;
  unfencedCodeText: string;
} {
  if (!proseText.trim()) {
    return { unfencedCodeLines: 0, unfencedCodeText: "" };
  }
  const lines = proseText.split(/\r?\n/);
  const matchedLines: string[] = [];

  for (const line of lines) {
    if (!line.trim()) continue;
    if (UNFENCED_CODE_STARTER_REGEX.test(line) || UNFENCED_CODE_SYNTAX_REGEX.test(line)) {
      matchedLines.push(line);
    }
  }

  const isCode =
    matchedLines.length >= 2 ||
    (matchedLines.length === 1 &&
      /(?:=>|::|:=|===|!==|\b(?:def|func|fn|async function|CREATE TABLE)\b)/.test(
        matchedLines[0] ?? ""
      ));

  return isCode
    ? { unfencedCodeLines: matchedLines.length, unfencedCodeText: matchedLines.join("\n") }
    : { unfencedCodeLines: 0, unfencedCodeText: "" };
}

/**
 * Classifies a prompt into a coarse route category for category-based routing rules.
 */
export function detectRouteCategory(
  proseText: string,
  codeText: string,
  totalContextTokens: number,
  longContextThreshold = 60_000
): RouteCategory {
  if (totalContextTokens >= longContextThreshold) {
    return "longContext";
  }

  const instructionProse = stripQuotedLiterals(proseText);

  if (
    /\b(search the web|web search|latest news|current price|today'?s|up[- ]to[- ]date|look up online|search online|browse)\b/i.test(
      instructionProse
    )
  ) {
    return "webSearch";
  }

  if (
    /\b(summarize|tl;?dr|extract|classify|batch|format|convert|translate|categorize|tag|boilerplate)\b/i.test(
      instructionProse
    ) &&
    !codeText.trim() &&
    !/\b(implement|refactor|debug|prove|architect\w*|design|security audit)\b/i.test(
      instructionProse
    )
  ) {
    return "background";
  }

  if (
    /\b(prove|proof|theorem|lemma|formal|linearizab\w*|deadlock|race condition|threat model|security audit|architect\w*|trade[- ]?offs?|first principles|root cause|consensus|paxos|raft)\b/i.test(
      instructionProse
    )
  ) {
    return "think";
  }

  if (
    codeText.trim().length > 0 ||
    /\b(implement|refactor|function|class|typescript|javascript|python|rust|golang|java|sql|api|endpoint|unit tests?|bug|stack trace|compile|middleware|regex|script)\b/i.test(
      instructionProse
    )
  ) {
    return "code";
  }

  return "default";
}

export function extractSignals(
  prompt: string,
  totalContextTokens: number,
  attachedFiles = 0,
  longContextThreshold = 60_000,
  options?: SignalExtractOptions
): SignalAnalysis {
  const trimmed = prompt.trim();
  const signals: SignalMatch[] = [];

  let complexity = 12;
  let reasoning = 10;
  let coding = 8;
  let context = 0;

  const { codeBlocks, codeText: fencedCodeText, proseText } = splitCodeAndProse(trimmed);
  const instructionProse = stripQuotedLiterals(proseText);

  const unfenced =
    codeBlocks.length === 0
      ? detectUnfencedCode(proseText)
      : { unfencedCodeLines: 0, unfencedCodeText: "" };

  const effectiveCodeText = fencedCodeText || unfenced.unfencedCodeText;
  const hasCodeContent = codeBlocks.length > 0 || unfenced.unfencedCodeLines > 0;

  const wordCount = countEffectiveWords(trimmed);
  const lineCount = trimmed ? trimmed.split(/\r?\n/).length : 0;
  const bulletCount = (proseText.match(/^\s*([-*+]|\d+\.)\s+/gm) ?? []).length;
  const questionMarks = (proseText.match(/\?/g) ?? []).length;
  const inlineCodeCount = (proseText.match(/`[^`\n]+`/g) ?? []).length;
  const hasStackTrace = STACK_TRACE_REGEX.test(trimmed);
  const expectsLongOutput =
    /\b(complete|full|production[- ]ready|detailed|comprehensive|thorough|step[- ]by[- ]step)\b/i.test(
      instructionProse
    );

  const isExplicitTrivial =
    EXPLICIT_TRIVIAL_REGEX.test(trimmed) && !hasCodeContent && !hasStackTrace;

  const isMetaQuery =
    !hasCodeContent &&
    !hasStackTrace &&
    (META_PREFIX_REGEX.test(instructionProse) ||
      /^\s*(what is|who is|when was|where is)\b/i.test(instructionProse));

  const isEditorialTrivial =
    !hasCodeContent &&
    !hasStackTrace &&
    EDITORIAL_TRIVIAL_REGEX.test(instructionProse) &&
    !/\b(implement|refactor|debug|architect\s+a|security\s+audit|prove)\b/i.test(
      instructionProse
    );

  // Structural complexity
  if (wordCount > 120) {
    complexity += 22;
    signals.push({
      dimension: "complexity",
      label: "detailed specification (>120 words)",
      impact: 22,
    });
  } else if (wordCount > 45) {
    complexity += 12;
    signals.push({
      dimension: "complexity",
      label: "multi-clause prompt",
      impact: 12,
    });
  } else if (wordCount <= 12 && bulletCount === 0 && !hasCodeContent) {
    complexity -= 6;
  }

  if (bulletCount >= 3) {
    const bonus = Math.min(24, bulletCount * 4);
    complexity += bonus;
    signals.push({
      dimension: "complexity",
      label: `${bulletCount} structured requirements`,
      impact: bonus,
    });
  }

  if (questionMarks >= 3) {
    complexity += 10;
    signals.push({
      dimension: "complexity",
      label: "multiple sub-questions",
      impact: 10,
    });
  }

  // Structural coding signals
  if (codeBlocks.length > 0) {
    const totalCodeLines = codeBlocks.reduce(
      (sum, b) => sum + (b ? b.split(/\r?\n/).length : 0),
      0
    );
    const codeBonus = Math.min(
      44,
      20 + codeBlocks.length * 6 + Math.floor(totalCodeLines / 6)
    );
    coding += codeBonus;
    signals.push({
      dimension: "coding",
      label: `${codeBlocks.length} code block(s) (${totalCodeLines} lines)`,
      impact: codeBonus,
    });
  } else if (unfenced.unfencedCodeLines > 0) {
    const codeBonus = Math.min(36, 20 + unfenced.unfencedCodeLines * 3);
    coding += codeBonus;
    signals.push({
      dimension: "coding",
      label: `unfenced code snippet (${unfenced.unfencedCodeLines} lines)`,
      impact: codeBonus,
    });
  } else if (inlineCodeCount >= 2 && !isMetaQuery) {
    coding += 10;
    signals.push({
      dimension: "coding",
      label: "inline technical identifiers",
      impact: 10,
    });
  }

  if (hasStackTrace) {
    coding += 24;
    reasoning += 20;
    signals.push({
      dimension: "coding",
      label: "stack trace / runtime error",
      impact: 24,
    });
  }

  if (lineCount >= 25) {
    context += 10;
  }

  const usesFullTranscriptContext = FULL_TRANSCRIPT_SYNTHESIS_REGEX.test(instructionProse);
  const dampenTranscriptContext =
    Boolean(options?.transcriptOnlyContext) && !usesFullTranscriptContext;

  // Token curve for context length (0 -> 100 across 0 -> 1M tokens)
  if (dampenTranscriptContext) {
    const passiveBonus = Math.min(
      24,
      Math.round(Math.log10(Math.max(10, totalContextTokens)) * 4.2)
    );
    context += passiveBonus;
    if (passiveBonus >= 14) {
      signals.push({
        dimension: "context",
        label: `passive conversation history (~${totalContextTokens.toLocaleString()} tokens, dampened)`,
        impact: passiveBonus,
      });
    }
  } else if (totalContextTokens >= 500_000) {
    context += 95;
    signals.push({
      dimension: "context",
      label: "massive context (500K+ tokens)",
      impact: 95,
    });
  } else if (totalContextTokens >= 150_000) {
    context += 82;
    signals.push({
      dimension: "context",
      label: "very large context (150K+ tokens)",
      impact: 82,
    });
  } else if (totalContextTokens >= 50_000) {
    context += 65;
    signals.push({
      dimension: "context",
      label: "large context (50K+ tokens)",
      impact: 65,
    });
  } else if (totalContextTokens >= 16_000) {
    context += 45;
    signals.push({
      dimension: "context",
      label: "medium-large context (16K+ tokens)",
      impact: 45,
    });
  } else if (totalContextTokens >= 4_000) {
    context += 26;
    signals.push({
      dimension: "context",
      label: "moderate context (4K+ tokens)",
      impact: 26,
    });
  } else if (totalContextTokens >= 1_000) {
    context += 14;
  } else {
    context += Math.min(10, Math.round(totalContextTokens / 120));
  }

  if (attachedFiles >= 3) {
    const fileBonus = Math.min(25, attachedFiles * 4);
    context += fileBonus;
    complexity += 10;
    signals.push({
      dimension: "context",
      label: `${attachedFiles} attached files`,
      impact: fileBonus,
    });
  }

  if (isMetaQuery) {
    complexity -= 16;
    reasoning -= 8;
    signals.push({
      dimension: "complexity",
      label: "meta / translation / definition query",
      impact: -16,
    });
  }

  if (isEditorialTrivial) {
    complexity -= 20;
    coding -= 8;
    reasoning -= 8;
    signals.push({
      dimension: "complexity",
      label: "editorial / typo / comment fix",
      impact: -20,
    });
  }

  // Pattern rules
  const dampenProseFactor = isEditorialTrivial ? 0.25 : isMetaQuery ? 0.35 : 1;

  for (const rule of PATTERN_RULES) {
    const targetText =
      rule.scope === "full"
        ? `${instructionProse}\n${fencedCodeText}`
        : rule.scope === "code"
          ? fencedCodeText
          : instructionProse;

    if (hasUnnegatedMatch(targetText, rule.regex, rule.impact > 0)) {
      let effectiveImpact = rule.impact;
      if (
        effectiveImpact > 0 &&
        dampenProseFactor < 1 &&
        (rule.dimension === "complexity" ||
          rule.dimension === "reasoning" ||
          (isMetaQuery && rule.dimension === "coding"))
      ) {
        effectiveImpact = Math.round(effectiveImpact * dampenProseFactor);
      }

      if (rule.dimension === "complexity") complexity += effectiveImpact;
      if (rule.dimension === "reasoning") reasoning += effectiveImpact;
      if (rule.dimension === "coding") coding += effectiveImpact;
      if (rule.dimension === "context") context += effectiveImpact;

      signals.push({
        dimension: rule.dimension,
        label: rule.label,
        impact: effectiveImpact,
      });
    }
  }

  // Cross-coupling: hard coding or complex multi-step design naturally demands reasoning
  if (coding >= 60 && reasoning < 45) {
    reasoning += 14;
  }
  if (complexity >= 65 && reasoning < 45) {
    reasoning += 12;
  }

  // Inherit damped topical signals from the most recent substantive turn for
  // deictic / continuation prompts that otherwise sit at baseline defaults.
  const allowInherit = options?._allowContextInheritance !== false;
  const recentText = options?.recentContextText?.trim();
  const isContinuation = CONTINUATION_PROMPT_REGEX.test(trimmed);
  const isDeictic = isContinuation || DEICTIC_REFERENCE_REGEX.test(instructionProse);
  const isNearBaseline = complexity <= 18 && reasoning <= 18 && coding <= 18;
  if (
    allowInherit &&
    recentText &&
    isDeictic &&
    isNearBaseline &&
    !isExplicitTrivial &&
    !isEditorialTrivial &&
    !isMetaQuery &&
    !hasCodeContent &&
    !hasStackTrace
  ) {
    const prior = extractSignals(recentText, 0, 0, longContextThreshold, {
      _allowContextInheritance: false,
    });
    const factor = isContinuation ? 0.6 : 0.5;
    const boostC = Math.min(
      32,
      Math.max(0, Math.round((prior.dimensions.complexity - 12) * factor))
    );
    const boostR = Math.min(
      34,
      Math.max(0, Math.round((prior.dimensions.reasoning - 10) * factor))
    );
    const boostCode = Math.min(
      34,
      Math.max(0, Math.round((prior.dimensions.coding - 8) * factor))
    );
    if (boostC > 0 || boostR > 0 || boostCode > 0) {
      complexity += boostC;
      reasoning += boostR;
      coding += boostCode;
      const maxBoost = Math.max(boostC, boostR, boostCode);
      const topDim =
        boostCode >= boostR && boostCode >= boostC
          ? "coding"
          : boostR >= boostC
            ? "reasoning"
            : "complexity";
      signals.push({
        dimension: topDim,
        label: isContinuation
          ? "inherited prior turn context (continuation)"
          : "inherited prior turn context (referential prompt)",
        impact: maxBoost,
      });
    }
  }

  const routeCategory = detectRouteCategory(
    proseText,
    effectiveCodeText,
    dampenTranscriptContext ? Math.min(totalContextTokens, 10_000) : totalContextTokens,
    longContextThreshold
  );

  return {
    dimensions: {
      complexity: clampScore(complexity),
      reasoning: clampScore(reasoning),
      coding: clampScore(coding),
      context: clampScore(context),
    },
    signals: signals
      .sort((a, b) => Math.abs(b.impact) - Math.abs(a.impact))
      .slice(0, 8),
    codeBlockCount: codeBlocks.length,
    hasStackTrace,
    expectsLongOutput,
    wordCount,
    isExplicitTrivial,
    isEditorialTrivial,
    usesFullTranscriptContext,
    routeCategory,
    proseText,
    codeText: effectiveCodeText,
  };
}
