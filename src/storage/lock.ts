import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { log } from "../utils/logger.js";

const SLEEP_BUFFER =
  typeof SharedArrayBuffer !== "undefined" ? new SharedArrayBuffer(4) : null;
const SLEEP_ARRAY = SLEEP_BUFFER ? new Int32Array(SLEEP_BUFFER) : null;

export const TRANSIENT_FS_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

export function syncSleepMs(ms: number): void {
  const clamped = Math.max(1, Math.min(500, Math.floor(ms)));
  if (SLEEP_ARRAY) {
    try {
      Atomics.wait(SLEEP_ARRAY, 0, 0, clamped);
      return;
    } catch {
      // Fallback below if Atomics.wait is disallowed in this context
    }
  }
  const deadline = Date.now() + clamped;
  while (Date.now() < deadline) {
    // Busy-wait fallback
  }
}

export function ensurePrivateDirSync(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
}

function isTransientFsError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === "string" && TRANSIENT_FS_CODES.has(code);
}

function isProcessAlive(pid: unknown): boolean {
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  if (pid === process.pid) {
    return true;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    // EPERM indicates the process exists but cannot be signaled by this user
    return code === "EPERM";
  }
}

function unlinkWithRetrySync(filePath: string, maxAttempts = 4): void {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      fs.unlinkSync(filePath);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ENOENT") {
        return;
      }
      if (isTransientFsError(err) && attempt < maxAttempts) {
        syncSleepMs(Math.min(40, 5 * attempt));
        continue;
      }
      return;
    }
  }
}

function tryReapStaleLock(lockPath: string, staleMs: number): void {
  try {
    const raw = fs.readFileSync(lockPath, "utf8");
    const parsed = JSON.parse(raw) as { pid?: unknown; ts?: unknown };
    const ts = typeof parsed.ts === "number" ? parsed.ts : Number(parsed.ts);
    const ageMs = Number.isFinite(ts) ? Date.now() - ts : Number.POSITIVE_INFINITY;
    const ownerAlive = isProcessAlive(parsed.pid);

    if (ageMs > staleMs || !ownerAlive) {
      // Re-verify lock payload immediately before unlinking to minimize reap race window
      const confirmRaw = fs.readFileSync(lockPath, "utf8");
      if (confirmRaw === raw) {
        unlinkWithRetrySync(lockPath, 2);
      }
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT") {
      return;
    }
    // Unparseable / partially written lockfile: reap only if older than grace window
    try {
      const stat = fs.statSync(lockPath);
      const graceMs = Math.min(staleMs, 1_000);
      if (Date.now() - stat.mtimeMs > graceMs) {
        const confirmStat = fs.statSync(lockPath);
        if (confirmStat.mtimeMs === stat.mtimeMs) {
          unlinkWithRetrySync(lockPath, 2);
        }
      }
    } catch {
      // Ignore concurrent deletion or transient lock read race
    }
  }
}

export function withFileLockSync<T>(
  targetPath: string,
  fn: () => T,
  options?: { timeoutMs?: number; staleMs?: number }
): T {
  const timeoutMs = options?.timeoutMs ?? 5_000;
  const staleMs = options?.staleMs ?? 10_000;
  const lockPath = `${targetPath}.lock`;
  const deadline = Date.now() + Math.max(50, timeoutMs);

  ensurePrivateDirSync(path.dirname(lockPath));

  let acquired = false;
  while (!acquired) {
    try {
      const fd = fs.openSync(lockPath, "wx", 0o600);
      try {
        const payload = JSON.stringify({ pid: process.pid, ts: Date.now() });
        fs.writeSync(fd, payload, null, "utf8");
      } finally {
        fs.closeSync(fd);
      }
      acquired = true;
      break;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === "EEXIST") {
        tryReapStaleLock(lockPath, staleMs);
      } else if (code === "ENOENT") {
        ensurePrivateDirSync(path.dirname(lockPath));
      } else if (!isTransientFsError(err)) {
        throw err;
      }

      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(
          `Timed out after ${timeoutMs}ms waiting for file lock on ${targetPath}`
        );
      }

      const jitterMs = 4 + Math.floor(Math.random() * 22);
      syncSleepMs(Math.min(remaining, jitterMs, 45));
    }
  }

  try {
    return fn();
  } finally {
    if (acquired) {
      unlinkWithRetrySync(lockPath, 4);
    }
  }
}

export function renameWithRetrySync(srcPath: string, destPath: string): void {
  const maxAttempts = 8;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      fs.renameSync(srcPath, destPath);
      return;
    } catch (err) {
      if (isTransientFsError(err) && attempt < maxAttempts) {
        const delayMs = Math.min(80, 10 * attempt);
        syncSleepMs(delayMs);
        continue;
      }
      throw err;
    }
  }
}

export function atomicWriteJsonSync(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  ensurePrivateDirSync(dir);
  const tempPath = `${filePath}.${process.pid}.${crypto
    .randomBytes(6)
    .toString("hex")}.tmp`;

  try {
    fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), {
      encoding: "utf8",
      mode: 0o600,
    });
    renameWithRetrySync(tempPath, filePath);
  } finally {
    try {
      fs.unlinkSync(tempPath);
    } catch {
      // Ignore ENOENT when rename succeeded or temp was never created
    }
  }
}

function quarantineCorruptFile(filePath: string): string | undefined {
  let backupPath = `${filePath}.corrupt.${Date.now()}`;
  if (fs.existsSync(backupPath)) {
    backupPath = `${backupPath}.${crypto.randomBytes(3).toString("hex")}`;
  }
  try {
    renameWithRetrySync(filePath, backupPath);
    return backupPath;
  } catch {
    try {
      fs.copyFileSync(filePath, backupPath);
      unlinkWithRetrySync(filePath, 4);
      return backupPath;
    } catch {
      return undefined;
    }
  }
}

export function safeReadJsonWithQuarantine<T>(
  filePath: string
):
  | { status: "ok"; data: T }
  | { status: "missing" }
  | { status: "corrupt"; backupPath?: string; error: string } {
  const maxAttempts = 5;
  let raw: string | undefined;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      raw = fs.readFileSync(filePath, "utf8");
      break;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ENOENT") {
        return { status: "missing" };
      }
      if (isTransientFsError(err) && attempt < maxAttempts) {
        syncSleepMs(Math.min(40, 10 * attempt));
        continue;
      }
      const message = err instanceof Error ? err.message : String(err);
      return { status: "corrupt", error: message };
    }
  }

  if (raw === undefined) {
    return { status: "missing" };
  }

  try {
    if (raw.trim().length === 0) {
      throw new SyntaxError("Unexpected end of JSON input (empty file)");
    }
    const parsed = JSON.parse(raw) as T;
    return { status: "ok", data: parsed };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const backupPath = quarantineCorruptFile(filePath);
    log("warn", "storage_corrupt_quarantined", {
      filePath,
      backupPath,
      error: message,
    });
    return {
      status: "corrupt",
      backupPath,
      error: message,
    };
  }
}
