import fs from "node:fs";

const TAIL_BYTES = 64 * 1024;
const MAX_FALLBACK_BYTES = 512 * 1024;
const MAX_PRIOR_USER_CHARS = 500;
const MAX_PRIOR_MODEL_CHARS = 700;
const MAX_RECENT_CONTEXT_CHARS = 1_200;

const TRIVIAL_PRIOR_USER_REGEX =
  /^(?:continue|contniue|ok|okay|sure|yes|no|go\s+on|proceed|done|thanks|thx)[!.,?\s]*$/i;

export interface TranscriptTailContext {
  liveContextTokens?: number;
  fallbackTranscriptBytes: number;
  recentContextText?: string;
}

interface TranscriptEntry {
  type?: unknown;
  content?: unknown;
  input_tokens?: unknown;
  cache_read_tokens?: unknown;
}

function extractUserRequestText(raw: string): string {
  const match = raw.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  if (match && typeof match[1] === "string") {
    return match[1].trim();
  }
  return raw
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, " ")
    .replace(/<CONTEXT_SUMMARY>[\s\S]*?<\/CONTEXT_SUMMARY>/gi, " ")
    .trim();
}

function isIgnoredModelContent(text: string): boolean {
  const trimmed = text.trim();
  return (
    trimmed.length === 0 ||
    trimmed.startsWith("[Gemini Router]") ||
    trimmed.startsWith("<SYSTEM_MESSAGE>")
  );
}

/**
 * Reads at most the last 64 KB of `transcriptPath` to extract real live token
 * usage (`input_tokens + cache_read_tokens`) and a bounded snippet of the most
 * recent substantive prior turn without loading multi-MB transcripts into memory.
 */
export function readTranscriptTailContext(
  transcriptPath?: string,
  currentPrompt?: string
): TranscriptTailContext {
  if (!transcriptPath) {
    return { fallbackTranscriptBytes: 0 };
  }

  let fileSize = 0;
  try {
    const stat = fs.statSync(transcriptPath);
    if (!stat.isFile() || stat.size <= 0) {
      return { fallbackTranscriptBytes: 0 };
    }
    fileSize = stat.size;
  } catch {
    return { fallbackTranscriptBytes: 0 };
  }

  let tailText = "";
  const readSize = Math.min(fileSize, TAIL_BYTES);
  const startOffset = Math.max(0, fileSize - readSize);
  let fd: number | undefined;
  try {
    fd = fs.openSync(transcriptPath, "r");
    const buffer = Buffer.allocUnsafe(readSize);
    const bytesRead = fs.readSync(fd, buffer, 0, readSize, startOffset);
    tailText = buffer.subarray(0, bytesRead).toString("utf8");
  } catch {
    return { fallbackTranscriptBytes: 0 };
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close errors
      }
    }
  }

  const rawLines = tailText.split(/\r?\n/);
  const lines = fileSize > TAIL_BYTES ? rawLines.slice(1) : rawLines;
  const normalizedCurrent = (currentPrompt ?? "").trim().toLowerCase();

  let liveContextTokens: number | undefined;
  let priorUserText: string | undefined;
  let priorModelText: string | undefined;

  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]?.trim();
    if (!line) continue;

    let entry: TranscriptEntry;
    try {
      entry = JSON.parse(line) as TranscriptEntry;
    } catch {
      continue;
    }

    if (
      liveContextTokens === undefined &&
      entry.type === "PLANNER_RESPONSE" &&
      typeof entry.input_tokens === "number" &&
      Number.isFinite(entry.input_tokens) &&
      entry.input_tokens >= 0
    ) {
      const cacheRead =
        typeof entry.cache_read_tokens === "number" &&
        Number.isFinite(entry.cache_read_tokens) &&
        entry.cache_read_tokens > 0
          ? entry.cache_read_tokens
          : 0;
      liveContextTokens = Math.round(entry.input_tokens + cacheRead);
    }

    if (!priorUserText && entry.type === "USER_INPUT" && typeof entry.content === "string") {
      const extracted = extractUserRequestText(entry.content);
      if (
        extracted.length > 0 &&
        extracted.toLowerCase() !== normalizedCurrent &&
        !TRIVIAL_PRIOR_USER_REGEX.test(extracted)
      ) {
        priorUserText = extracted.slice(0, MAX_PRIOR_USER_CHARS);
      }
    }

    if (
      !priorModelText &&
      entry.type === "PLANNER_RESPONSE" &&
      typeof entry.content === "string" &&
      !isIgnoredModelContent(entry.content)
    ) {
      priorModelText = entry.content.trim().slice(0, MAX_PRIOR_MODEL_CHARS);
    }

    if (liveContextTokens !== undefined && priorUserText && priorModelText) {
      break;
    }
  }

  let recentContextText: string | undefined;
  const combinedParts = [priorUserText, priorModelText].filter(
    (part): part is string => Boolean(part && part.length > 0)
  );
  if (combinedParts.length > 0) {
    recentContextText = combinedParts.join("\n\n").slice(0, MAX_RECENT_CONTEXT_CHARS);
  }

  let fallbackTranscriptBytes = 0;
  if (liveContextTokens === undefined) {
    const marker = "<CONTEXT_SUMMARY>";
    const lastMarkerIdx = tailText.lastIndexOf(marker);
    if (lastMarkerIdx !== -1) {
      fallbackTranscriptBytes = Buffer.byteLength(tailText.slice(lastMarkerIdx), "utf8");
    } else {
      fallbackTranscriptBytes = Math.min(fileSize, MAX_FALLBACK_BYTES);
    }
  }

  return {
    liveContextTokens,
    fallbackTranscriptBytes,
    recentContextText,
  };
}
