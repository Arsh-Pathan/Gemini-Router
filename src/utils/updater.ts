import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { PluginUpdateStatus } from "../types.js";
import { log, redactSecrets } from "./logger.js";
import type { ExecFileFn } from "../catalog/sync.js";

const execFileAsync = promisify(execFile);

export const DEFAULT_GITHUB_REPO = "Arsh-Pathan/gemini-router";
export const DEFAULT_UPDATE_CHECK_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

export function compareSemver(a: string, b: string): number {
  const parseParts = (ver: string) =>
    ver
      .replace(/^v/i, "")
      .split("-")[0]!
      .split(".")
      .map((n) => Number.parseInt(n, 10) || 0);

  const pa = parseParts(a);
  const pb = parseParts(b);
  const len = Math.max(pa.length, pb.length, 3);

  for (let i = 0; i < len; i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

export async function checkForPluginUpdate(options?: {
  currentVersion?: string;
  repo?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}): Promise<PluginUpdateStatus> {
  const currentVersion = options?.currentVersion ?? "2.2.1";
  const repo = options?.repo ?? DEFAULT_GITHUB_REPO;
  const fetchImpl = options?.fetchFn ?? globalThis.fetch;
  const timeoutMs = options?.timeoutMs ?? 5_000;
  const releaseUrl = `https://github.com/${repo}`;
  const checkedAt = new Date().toISOString();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const manifestUrl = `https://raw.githubusercontent.com/${repo}/main/plugin.json`;
    const res = await fetchImpl(manifestUrl, {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        currentVersion,
        updateAvailable: false,
        checkedAt,
        releaseUrl,
        error: `HTTP ${res.status}`,
      };
    }

    const raw = (await res.json()) as { version?: unknown };
    const latestVersion =
      typeof raw.version === "string" && raw.version.trim()
        ? raw.version.trim()
        : undefined;

    if (!latestVersion) {
      return {
        currentVersion,
        updateAvailable: false,
        checkedAt,
        releaseUrl,
        error: "Remote plugin.json missing version field",
      };
    }

    return {
      currentVersion,
      latestVersion,
      updateAvailable: compareSemver(latestVersion, currentVersion) > 0,
      checkedAt,
      releaseUrl,
    };
  } catch (err) {
    const message = redactSecrets(err instanceof Error ? err.message : String(err));
    log("debug", "plugin_update_check_failed", { error: message });
    return {
      currentVersion,
      updateAvailable: false,
      checkedAt,
      releaseUrl,
      error: message,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function applyPluginUpdate(options?: {
  repo?: string;
  execFileFn?: ExecFileFn;
}): Promise<{ ok: boolean; output: string }> {
  const repo = options?.repo ?? DEFAULT_GITHUB_REPO;
  const repoUrl = `https://github.com/${repo}`;
  const exec =
    options?.execFileFn ??
    ((file: string, args: string[], opts: { timeout?: number; windowsHide?: boolean }) =>
      execFileAsync(file, args, opts));

  try {
    const { stdout, stderr } = await exec("agy", ["plugin", "install", repoUrl], {
      timeout: 60_000,
      windowsHide: true,
    });
    return {
      ok: true,
      output: redactSecrets(`${stdout}\n${stderr}`.trim() || "Plugin updated successfully."),
    };
  } catch (err) {
    return {
      ok: false,
      output: redactSecrets(err instanceof Error ? err.message : String(err)),
    };
  }
}
