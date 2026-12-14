import type { DimensionBreakdown, SignalMatch } from "../types.js";

export interface SignalAnalysis {
  dimensions: DimensionBreakdown;
  signals: SignalMatch[];
  codeBlockCount: number;
  hasStackTrace: boolean;
  expectsLongOutput: boolean;
}

interface PatternRule {
  dimension: keyof DimensionBreakdown;
  label: string;
  regex: RegExp;
  impact: number;
}

const PATTERN_RULES: PatternRule[] = [
  // Complexity (multi-step, constraints, architecture, cross-domain)
  {
    dimension: "complexity",
    label: "multi-step orchestration",
    regex: /\b(step[- ]by[- ]step|end[- ]to[- ]end|full[- ]stack|pipeline|workflow|orchestrat|multi[- ]stage|roadmap|migration plan|phases?)\b/i,
    impact: 18,
  },
  {
    dimension: "complexity",
    label: "strict constraints & requirements",
    regex: /\b(constraints?|requirements?|acceptance criteria|trade[- ]?offs?|edge cases?|invariants?|backward[- ]compatible|idempoten|sla|slo)\b/i,
    impact: 15,
  },
  {
    dimension: "complexity",
    label: "system-level scope",
    regex: /\b(architect(ure)?|microservice|distributed|multi[- ]tenant|schema design|event[- ]driven|observability|deployment|high availability|failover)\b/i,
    impact: 20,
  },
  {
    dimension: "complexity",
    label: "comparative synthesis",
    regex: /\b(compare|contrast|evaluate|benchmark|pros and cons|matrix|deep dive|comprehensive|thorough|exhaustive)\b/i,
    impact: 12,
  },
  {
    dimension: "complexity",
    label: "simple lookup / quick task",
    regex: /^(hi|hello|hey|thanks|thank you|what is|who is|when was|define |translate |convert |format |summarize briefly|tl;?dr)\b/i,
    impact: -22,
  },

  // Reasoning (math, proofs, root-cause, security, formal logic)
  {
    dimension: "reasoning",
    label: "formal proof / mathematics",
    regex: /\b(prove|proof|theorem|lemma|induction|bijection|eigen|differential|bayesian|markov|convex|nash equilibrium|np[- ]hard|big[- ]o|o\([^)]+\)|amortized|asymptotic)\b/i,
    impact: 48,
  },
  {
    dimension: "reasoning",
    label: "concurrency & race diagnosis",
    regex: /\b(race condition|deadlock|livelock|memory barrier|atomic|lock[- ]free|consensus|raft|paxos|byzantine|linearizability|serializability|happens[- ]before)\b/i,
    impact: 34,
  },
  {
    dimension: "reasoning",
    label: "security & threat analysis",
    regex: /\b(security audit|threat model|vulnerabilit|exploit|xss|csrf|ssrf|sql injection|privilege escalation|cryptograph|zero[- ]knowledge|oauth|jwt signature|side[- ]channel)\b/i,
    impact: 34,
  },
  {
    dimension: "reasoning",
    label: "root-cause debugging",
    regex: /\b(root cause|why does|why is .* failing|intermittent|flaky|heisenbug|memory leak|corrupt|regress|diagnose|investigate|subtle bug)\b/i,
    impact: 26,
  },
  {
    dimension: "reasoning",
    label: "analytical & causal thinking",
    regex: /\b(analyze|reason|deduce|infer|optimize|bottleneck|trade[- ]?off|design decision|first principles|counterexample)\b/i,
    impact: 18,
  },

  // Coding difficulty
  {
    dimension: "coding",
    label: "systems / compiler / kernel / GPU",
    regex: /\b(rust|c\+\+|llvm|webassembly|wasm|cuda|shader|kernel|allocator|simd|ast|parser|compiler|bytecode|virtual machine|ebpf|grpc)\b/i,
    impact: 28,
  },
  {
    dimension: "coding",
    label: "refactoring & codebase engineering",
    regex: /\b(refactor|implement|rewrite|migrate|state machine|circuit breaker|rate limiter|middleware|endpoint|route handler|scheduler|websocket|streaming|sdk|plugin|mcp server|api integration)\b/i,
    impact: 26,
  },
  {
    dimension: "coding",
    label: "language & framework engineering",
    regex: /\b(typescript|javascript|python|golang|express|nextjs|react|zod|validation|pagination|authentication|authorization|binary tree)\b/i,
    impact: 16,
  },
  {
    dimension: "coding",
    label: "testing & verification",
    regex: /\b(unit tests?|integration tests?|e2e|vitest|pytest|jest|fuzz|property[- ]based|mock|test suite|typecheck|strict typescript)\b/i,
    impact: 16,
  },
  {
    dimension: "coding",
    label: "database & query engineering",
    regex: /\b(postgres|sqlite|sql|index|query plan|transaction|isolation level|migration|orm|redis|sharding|partition)\b/i,
    impact: 22,
  },
  {
    dimension: "coding",
    label: "simple syntax / snippet",
    regex: /\b(hello world|one[- ]liner|regex for|how do i print|syntax for|css center|flexbox center|git status|rename variable)\b/i,
    impact: -20,
  },

  // Context pressure signals
  {
    dimension: "context",
    label: "large context synthesis",
    regex: /\b(entire codebase|all files|whole repo|across the repository|long document|transcript|full log|synthesize all|every module)\b/i,
    impact: 22,
  },
  {
    dimension: "context",
    label: "long output / specification",
    regex: /\b(complete implementation|production[- ]ready|full source|comprehensive report|detailed spec|end[- ]to[- ]end guide)\b/i,
    impact: 12,
  },
];

function clampScore(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function extractSignals(
  prompt: string,
  totalContextTokens: number,
  attachedFiles = 0
): SignalAnalysis {
  const trimmed = prompt.trim();
  const signals: SignalMatch[] = [];

  let complexity = 12;
  let reasoning = 10;
  let coding = 8;
  let context = 0;

  // Baseline structural signals
  const wordCount = trimmed ? trimmed.split(/\s+/).length : 0;
  const lineCount = trimmed ? trimmed.split(/\r?\n/).length : 0;
  const bulletCount = (trimmed.match(/^\s*([-*+]|\d+\.)\s+/gm) ?? []).length;
  const questionMarks = (trimmed.match(/\?/g) ?? []).length;
  const codeBlocks = trimmed.match(/```[\s\S]*?```/g) ?? [];
  const inlineCodeCount = (trimmed.match(/`[^`]+`/g) ?? []).length;
  const hasStackTrace =
    /(Traceback \(most recent call last\)|at\s+[\w.$<>]+\s+\([^)]+:\d+:\d+\)|Error:\s+|Exception in thread|panic:)/i.test(
      trimmed
    );
  const expectsLongOutput =
    /\b(complete|full|production[- ]ready|detailed|comprehensive|thorough|step[- ]by[- ]step)\b/i.test(
      trimmed
    );

  // Structural complexity
  if (wordCount > 120) {
    complexity += 22;
    signals.push({ dimension: "complexity", label: "detailed specification (>120 words)", impact: 22 });
  } else if (wordCount > 45) {
    complexity += 12;
    signals.push({ dimension: "complexity", label: "multi-clause prompt", impact: 12 });
  } else if (wordCount <= 12 && bulletCount === 0 && codeBlocks.length === 0) {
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
    signals.push({ dimension: "complexity", label: "multiple sub-questions", impact: 10 });
  }

  // Structural coding signals
  if (codeBlocks.length > 0) {
    const totalCodeLines = codeBlocks.reduce(
      (sum, b) => sum + b.split(/\r?\n/).length,
      0
    );
    const codeBonus = Math.min(42, 18 + codeBlocks.length * 6 + Math.floor(totalCodeLines / 8));
    coding += codeBonus;
    signals.push({
      dimension: "coding",
      label: `${codeBlocks.length} code block(s) (${totalCodeLines} lines)`,
      impact: codeBonus,
    });
  } else if (inlineCodeCount >= 2) {
    coding += 10;
    signals.push({ dimension: "coding", label: "inline technical identifiers", impact: 10 });
  }

  if (hasStackTrace) {
    coding += 24;
    reasoning += 18;
    signals.push({ dimension: "coding", label: "stack trace / runtime error", impact: 24 });
  }

  if (lineCount >= 25) {
    context += 10;
  }

  // Token curve for context length (0 -> 100 across 0 -> 1M tokens)
  if (totalContextTokens >= 500_000) {
    context += 95;
    signals.push({ dimension: "context", label: "massive context (500K+ tokens)", impact: 95 });
  } else if (totalContextTokens >= 150_000) {
    context += 82;
    signals.push({ dimension: "context", label: "very large context (150K+ tokens)", impact: 82 });
  } else if (totalContextTokens >= 50_000) {
    context += 65;
    signals.push({ dimension: "context", label: "large context (50K+ tokens)", impact: 65 });
  } else if (totalContextTokens >= 16_000) {
    context += 45;
    signals.push({ dimension: "context", label: "medium-large context (16K+ tokens)", impact: 45 });
  } else if (totalContextTokens >= 4_000) {
    context += 26;
    signals.push({ dimension: "context", label: "moderate context (4K+ tokens)", impact: 26 });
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

  // Pattern rules
  for (const rule of PATTERN_RULES) {
    if (rule.regex.test(trimmed)) {
      if (rule.dimension === "complexity") complexity += rule.impact;
      if (rule.dimension === "reasoning") reasoning += rule.impact;
      if (rule.dimension === "coding") coding += rule.impact;
      if (rule.dimension === "context") context += rule.impact;

      signals.push({
        dimension: rule.dimension,
        label: rule.label,
        impact: rule.impact,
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
  };
}
