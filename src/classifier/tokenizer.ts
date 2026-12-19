export interface TokenEstimate {
  promptTokens: number;
  transcriptTokens: number;
  attachmentTokens: number;
  activeContextTokens: number;
  isTranscriptOnlyContext: boolean;
  totalContextTokens: number;
}

export interface CodeProseSplit {
  codeBlocks: string[];
  codeText: string;
  proseText: string;
  hasUnclosedFence: boolean;
}

function countLeadingBackticks(trimmedLine: string): number {
  let count = 0;
  while (count < trimmedLine.length && trimmedLine[count] === "`") {
    count++;
  }
  return count;
}

/**
 * Linear-time line scanner that separates fenced code blocks (```...```)
 * from prose text, gracefully handling unclosed fences without ReDoS.
 */
export function splitCodeAndProse(text: string): CodeProseSplit {
  if (!text) {
    return {
      codeBlocks: [],
      codeText: "",
      proseText: "",
      hasUnclosedFence: false,
    };
  }

  const lines = text.split(/\r?\n/);
  const codeBlocks: string[] = [];
  const proseLines: string[] = [];
  let currentBlockLines: string[] = [];
  let fenceLen = 0;

  for (const line of lines) {
    const leadingTrimmed = line.replace(/^[ \t]+/, "");

    if (fenceLen === 0) {
      if (leadingTrimmed.startsWith("```")) {
        const runLen = countLeadingBackticks(leadingTrimmed);
        const info = leadingTrimmed.slice(runLen);
        // CommonMark rule: backtick fence info strings cannot contain backticks
        if (runLen >= 3 && !info.includes("`")) {
          fenceLen = runLen;
          currentBlockLines = [];
          continue;
        }
      }
      proseLines.push(line);
    } else {
      if (leadingTrimmed.startsWith("```")) {
        const runLen = countLeadingBackticks(leadingTrimmed);
        const tail = leadingTrimmed.slice(runLen);
        if (runLen >= fenceLen && /^[ \t]*$/.test(tail)) {
          codeBlocks.push(currentBlockLines.join("\n"));
          currentBlockLines = [];
          fenceLen = 0;
          continue;
        }
      }
      currentBlockLines.push(line);
    }
  }

  let hasUnclosedFence = false;
  if (fenceLen > 0) {
    hasUnclosedFence = true;
    codeBlocks.push(currentBlockLines.join("\n"));
  }

  return {
    codeBlocks,
    codeText: codeBlocks.join("\n"),
    proseText: proseLines.join("\n"),
    hasUnclosedFence,
  };
}

export function isDenseScriptCharCode(code: number): boolean {
  return (
    (code >= 0x0600 && code <= 0x06ff) || // Arabic
    (code >= 0x0750 && code <= 0x077f) || // Arabic Supplement
    (code >= 0x08a0 && code <= 0x08ff) || // Arabic Extended-A
    (code >= 0x0900 && code <= 0x097f) || // Devanagari
    (code >= 0x0e00 && code <= 0x0e7f) || // Thai
    (code >= 0x1100 && code <= 0x11ff) || // Hangul Jamo
    (code >= 0x3000 && code <= 0x30ff) || // CJK Symbols, Hiragana, Katakana
    (code >= 0x3130 && code <= 0x318f) || // Hangul Compatibility Jamo
    (code >= 0x31f0 && code <= 0x31ff) || // Katakana Phonetic Extensions
    (code >= 0x3400 && code <= 0x4dbf) || // CJK Unified Ideographs Ext A
    (code >= 0x4e00 && code <= 0x9fff) || // CJK Unified Ideographs
    (code >= 0xac00 && code <= 0xd7af) || // Hangul Syllables
    (code >= 0xf900 && code <= 0xfaff) || // CJK Compatibility Ideographs
    (code >= 0xff00 && code <= 0xffef) // Halfwidth and Fullwidth Forms
  );
}

const SYMBOL_CHAR_REGEX = /[{}()[\];:,.<>+=/*|&^%$#@!~?\\]/g;

function estimateSegmentTokens(segment: string, latinCharsPerToken: number): number {
  if (!segment) return 0;
  let denseChars = 0;
  let standardChars = 0;

  for (let i = 0; i < segment.length; i++) {
    const code = segment.charCodeAt(i);
    if (isDenseScriptCharCode(code)) {
      denseChars++;
    } else {
      standardChars++;
    }
  }

  return denseChars / 1.6 + standardChars / latinCharsPerToken;
}

/**
 * Estimates tokens for a prompt string, distinguishing dense scripts (~1.6 chars/tok),
 * fenced code (~3.2 chars/tok), and Latin prose (~4.0 chars/tok).
 */
export function estimateTextTokens(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;

  const { codeText, proseText } = splitCodeAndProse(trimmed);

  const codeTokens = estimateSegmentTokens(codeText, 3.2);
  const proseTokens = estimateSegmentTokens(proseText, 4.0);

  const symbolCount = (trimmed.match(SYMBOL_CHAR_REGEX) ?? []).length;
  const symbolBonus = Math.floor(symbolCount * 0.15);

  return Math.max(1, Math.ceil(codeTokens + proseTokens) + symbolBonus);
}

/**
 * Estimates tokens from JSONL/tool-envelope transcript byte length (~8.5 bytes/token)
 * to avoid envelope metadata inflating context pressure.
 */
export function estimateTranscriptTokens(bytes?: number): number {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) {
    return 0;
  }
  return Math.round(bytes / 8.5);
}

export function estimateContextTokens(options: {
  prompt: string;
  contextTokens?: number;
  transcriptBytes?: number;
  transcriptContextTokens?: number;
  attachedFiles?: number;
}): TokenEstimate {
  const promptTokens = estimateTextTokens(options.prompt);
  const transcriptTokens =
    options.transcriptContextTokens &&
    Number.isFinite(options.transcriptContextTokens) &&
    options.transcriptContextTokens > 0
      ? Math.round(options.transcriptContextTokens)
      : estimateTranscriptTokens(options.transcriptBytes);
  const attachmentTokens =
    options.attachedFiles && options.attachedFiles > 0
      ? options.attachedFiles * 1_800
      : 0;
  const explicitContext =
    options.contextTokens && options.contextTokens > 0
      ? options.contextTokens
      : 0;

  const activeContextTokens =
    explicitContext > 0
      ? Math.max(explicitContext, promptTokens)
      : promptTokens + attachmentTokens;

  const isTranscriptOnlyContext =
    explicitContext === 0 &&
    attachmentTokens === 0 &&
    promptTokens < 1_000 &&
    transcriptTokens > 0;

  const totalContextTokens =
    explicitContext > 0
      ? Math.max(explicitContext, promptTokens)
      : promptTokens + transcriptTokens + attachmentTokens;

  return {
    promptTokens,
    transcriptTokens,
    attachmentTokens,
    activeContextTokens,
    isTranscriptOnlyContext,
    totalContextTokens,
  };
}
