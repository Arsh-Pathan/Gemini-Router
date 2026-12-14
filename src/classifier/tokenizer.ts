export interface TokenEstimate {
  promptTokens: number;
  transcriptTokens: number;
  attachmentTokens: number;
  totalContextTokens: number;
}

/**
 * Estimates tokens for a prompt string, distinguishing dense code/JSON from prose.
 */
export function estimateTextTokens(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;

  // Code blocks and structured data pack roughly ~3.2 chars/token; prose ~4.0 chars/token
  const codeMatches = trimmed.match(/```[\s\S]*?```/g) ?? [];
  const codeChars = codeMatches.reduce((sum, block) => sum + block.length, 0);
  const proseChars = Math.max(0, trimmed.length - codeChars);

  const codeTokens = Math.ceil(codeChars / 3.2);
  const proseTokens = Math.ceil(proseChars / 4.0);

  // Add slight overhead for punctuation/symbols in compact snippets
  const symbolCount = (trimmed.match(/[{}()[\];:,.<>+=/*|&^%$#@!~?\\]/g) ?? [])
    .length;
  const symbolBonus = Math.floor(symbolCount * 0.15);

  return Math.max(1, codeTokens + proseTokens + symbolBonus);
}

export function estimateContextTokens(options: {
  prompt: string;
  contextTokens?: number;
  transcriptBytes?: number;
  attachedFiles?: number;
}): TokenEstimate {
  const promptTokens = estimateTextTokens(options.prompt);
  const transcriptTokens =
    options.transcriptBytes && options.transcriptBytes > 0
      ? Math.ceil(options.transcriptBytes / 4.2)
      : 0;
  const attachmentTokens =
    options.attachedFiles && options.attachedFiles > 0
      ? options.attachedFiles * 1_800
      : 0;
  const explicitContext =
    options.contextTokens && options.contextTokens > 0
      ? options.contextTokens
      : 0;

  const totalContextTokens =
    explicitContext > 0
      ? Math.max(explicitContext, promptTokens)
      : promptTokens + transcriptTokens + attachmentTokens;

  return {
    promptTokens,
    transcriptTokens,
    attachmentTokens,
    totalContextTokens,
  };
}
