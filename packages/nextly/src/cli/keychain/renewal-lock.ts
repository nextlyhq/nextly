/**
 * One renewal of a site's sign-in at a time on this machine.
 *
 * A refresh token is replaced each time it is used, and the site revokes the
 * whole sign-in when a replaced one is presented again, as a stolen token
 * would be. Two commands renewing at once (two terminals, an agent and a
 * person) would present the same token twice and sign the person out. So a
 * renewal runs under a lock: a file made with `wx` in the person's settings
 * folder, one per site, which only one process can create. The holder reads
 * the stored sign-in again inside the lock, since another may have renewed
 * it while it waited.
 *
 * A lock left by a process that stopped is taken over once it is older than
 * any renewal takes.
 *
 * @module cli/keychain/renewal-lock
 */
import { createHash } from "node:crypto";
import { mkdir, open, rm, stat } from "node:fs/promises";
import { join } from "node:path";

import { NextlyError } from "../../errors/nextly-error";

export interface RenewalLockOptions {
  /** How long to wait for another renewal before giving up. */
  waitMs?: number;
  /** How old a lock is before it is taken as left by a stopped process. */
  staleMs?: number;
}

const DEFAULT_WAIT_MS = 30_000;
const DEFAULT_STALE_MS = 60_000;

/** The lock file of one site's sign-in. */
export function renewalLockPath(
  settingsFolder: string,
  issuer: string
): string {
  const name = createHash("sha256").update(issuer).digest("hex").slice(0, 32);
  return join(settingsFolder, "locks", `sign-in-${name}.lock`);
}

/** Make the lock file, or false when another process holds it. */
async function tryTake(path: string): Promise<boolean> {
  try {
    const handle = await open(path, "wx", 0o600);
    await handle.writeFile(String(process.pid));
    await handle.close();
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

/** Whether the lock at `path` is older than `staleMs`, or gone. */
async function isStale(path: string, staleMs: number): Promise<boolean> {
  try {
    return Date.now() - (await stat(path)).mtimeMs > staleMs;
  } catch {
    return true;
  }
}

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Run `renew` holding the lock of this site's sign-in. */
export async function withRenewalLock<T>(
  settingsFolder: string,
  issuer: string,
  renew: () => Promise<T>,
  options: RenewalLockOptions = {}
): Promise<T> {
  const path = renewalLockPath(settingsFolder, issuer);
  await mkdir(join(settingsFolder, "locks"), { recursive: true, mode: 0o700 });
  const deadline = Date.now() + (options.waitMs ?? DEFAULT_WAIT_MS);
  while (!(await tryTake(path))) {
    if (await isStale(path, options.staleMs ?? DEFAULT_STALE_MS)) {
      await rm(path, { force: true });
      continue;
    }
    if (Date.now() > deadline) {
      throw NextlyError.internal({
        logContext: {
          reason: "sign-in-renewal-lock-busy",
          remedy: `Another command is renewing this sign-in. If none is running, remove ${path}.`,
        },
      });
    }
    await pause(25 + Math.floor(Math.random() * 50));
  }
  try {
    return await renew();
  } finally {
    await rm(path, { force: true });
  }
}
