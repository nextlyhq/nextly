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
 * The lock names its holder: its process id and a token of its own. It is
 * taken over only from a holder that has stopped, never from one still
 * running, however long its renewal takes, since two renewals at once are
 * exactly what it prevents. A holder keeps a lease on its lock by touching
 * it while it works, so a lock is taken as stopped when its holder's
 * process is gone, or when it has gone untouched past the lease even
 * though its process id runs (the id given to another process since). A
 * lock with no holder written (its maker stopped between making and writing
 * it) is taken over once it is older than any renewal takes. A holder gives
 * back only its own lock: the file is removed only while it still holds
 * the holder's own token.
 *
 * The file sign-ins are kept in, where there is no keychain, is changed
 * under the same kind of lock, one for the whole file: each change reads
 * the file, changes one site and writes it all back, and two at once would
 * each write back a copy without the other's change. Any other file changed
 * that way takes a lock of its own through `withFileLock`.
 *
 * @module cli/keychain/renewal-lock
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rm, stat, utimes } from "node:fs/promises";
import { dirname, join } from "node:path";

import { NextlyError } from "../../errors/nextly-error";

export interface RenewalLockOptions {
  /** How long to wait for another renewal before giving up. */
  waitMs?: number;
  /** How old a lock is before it is taken as left by a stopped process. */
  staleMs?: number;
  /** How long a lock may go untouched while its holder's process runs. */
  leaseMs?: number;
  /**
   * How a lock file is removed: the file system's own by default. A test
   * passes its own to hold one command at the moment of removal, where two
   * commands taking over one abandoned lock would interleave.
   */
  removeLock?: (path: string) => Promise<void>;
}

const DEFAULT_WAIT_MS = 30_000;
const DEFAULT_STALE_MS = 60_000;

/**
 * How long a lock may go untouched before it is taken as abandoned even
 * though its holder's process id names a running process: that id may have
 * been given to another process since its holder stopped (after a reboot).
 * A holder touches its lock several times within this while it works, so a
 * long renewal is never taken for an abandoned one.
 */
const DEFAULT_LEASE_MS = 10 * 60_000;

/** The ages that make a lock abandoned. */
interface LockAges {
  /** A lock with no holder written: older than this. */
  staleMs: number;
  /** A lock whose holder's process runs: untouched for longer than this. */
  leaseMs: number;
}

/** The lock file of one site's sign-in. */
export function renewalLockPath(
  settingsFolder: string,
  issuer: string
): string {
  const name = createHash("sha256").update(issuer).digest("hex").slice(0, 32);
  return join(settingsFolder, "locks", `sign-in-${name}.lock`);
}

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** What Windows answers for a file another process is just removing or has open. */
const HELD_ON_WINDOWS: ReadonlySet<string | undefined> = new Set([
  "EPERM",
  "EACCES",
  "EBUSY",
]);

/** How long a file may be held so before its answer is taken as one about rights. */
const HELD_FOR_MS = 2_000;

/**
 * `use` of a lock's file, tried again while Windows says another process holds
 * it: commands waiting for one lock meet it as its holder removes it. Where the
 * answer stays, and on any other system, it is about rights, and is thrown.
 */
async function onceLetGo<T>(use: () => Promise<T>): Promise<T> {
  const until = Date.now() + HELD_FOR_MS;
  for (;;) {
    try {
      return await use();
    } catch (error) {
      const isHeld =
        process.platform === "win32" &&
        HELD_ON_WINDOWS.has((error as NodeJS.ErrnoException).code);
      if (!isHeld || Date.now() > until) throw error;
      await pause(5 + Math.floor(Math.random() * 20));
    }
  }
}

/** Make the lock file holding `holder`, or false when another holds it. */
async function tryTake(path: string, holder: string): Promise<boolean> {
  try {
    const handle = await onceLetGo(() => open(path, "wx", 0o600));
    await handle.writeFile(holder);
    await handle.close();
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

/** One look at what the lock at `path` holds, or null when it is gone. */
async function lookAt(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** What the lock at `path` holds, or null when it is gone. */
const holderOf = (path: string): Promise<string | null> =>
  onceLetGo(() => lookAt(path));

/** Whether the process `pid` is running: one this user may not signal is. */
function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Whether the lock holding `holder` was left by a holder that stopped: its
 * process is gone, or it has gone untouched past the lease, or, with no
 * holder written, it is older than `staleMs`. A lock gone since `holder` was
 * read was given back: what stands at its path now, if anything, is another
 * command's, so it is never taken over.
 */
async function isAbandoned(
  path: string,
  holder: string,
  ages: LockAges
): Promise<boolean> {
  let untouchedMs: number;
  try {
    untouchedMs = Date.now() - (await stat(path)).mtimeMs;
  } catch {
    return false;
  }
  const pid = /^(\d+) [0-9a-f-]{36}$/.exec(holder)?.[1];
  if (pid === undefined) return untouchedMs > ages.staleMs;
  return !isRunning(Number(pid)) || untouchedMs > ages.leaseMs;
}

/**
 * Remove the lock at `path` only while it still holds `holder`: how a holder
 * gives back its own lock, which no other command removes while its process
 * runs, and how a stopped one's is cleared. Looked at again before every try:
 * a removal refused because another command removes the file just then finds
 * the next command's lock there a moment later. Whether it was removed.
 */
function removeIfHeldBy(
  path: string,
  holder: string,
  remove: (path: string) => Promise<void>
): Promise<boolean> {
  return onceLetGo(async () => {
    if ((await lookAt(path)) !== holder) return false;
    await remove(path);
    return true;
  });
}

/**
 * Remove an abandoned lock, holding a guard lock of its own while it looks
 * again and removes. Two commands that both found the lock abandoned could
 * otherwise interleave: one removes it and takes a new one, and the other,
 * still acting on what it saw before, removes that new lock. While the guard
 * is held, no other command removes the lock, and none can make a new one
 * while it stands, so the lock looked at here is the lock removed. One that
 * cannot take the guard leaves the lock alone and tries again; a guard left
 * by a stopped process is cleared the same way as any abandoned lock. That
 * clearing is itself a read and then a removal, so three commands meeting a
 * guard whose holder died inside it could still interleave: accepted, as it
 * needs a process to die in the few milliseconds the guard is held.
 * Whether the lock was removed, so the caller tries for it again at once.
 */
async function takeOverAbandoned(
  path: string,
  ages: LockAges,
  remove: (path: string) => Promise<void>
): Promise<boolean> {
  const guard = `${path}.takeover`;
  const own = `${process.pid} ${randomUUID()}`;
  if (!(await tryTake(guard, own))) {
    const guardHolder = await holderOf(guard);
    if (guardHolder !== null && (await isAbandoned(guard, guardHolder, ages))) {
      await removeIfHeldBy(guard, guardHolder, remove);
    }
    return false;
  }
  try {
    const holder = await holderOf(path);
    return (
      holder !== null &&
      (await isAbandoned(path, holder, ages)) &&
      (await removeIfHeldBy(path, holder, remove))
    );
  } finally {
    await removeIfHeldBy(guard, own, remove);
  }
}

/** Run `renew` holding the lock of this site's sign-in. */
export function withRenewalLock<T>(
  settingsFolder: string,
  issuer: string,
  renew: () => Promise<T>,
  options: RenewalLockOptions = {}
): Promise<T> {
  return withFileLock(
    renewalLockPath(settingsFolder, issuer),
    {
      reason: "sign-in-renewal-lock-busy",
      busy: "Another command is renewing this sign-in.",
    },
    renew,
    options
  );
}

/** Run `change` holding the lock of the sign-in file in `settingsFolder`. */
export function withSignInFileLock<T>(
  settingsFolder: string,
  change: () => Promise<T>,
  options: RenewalLockOptions = {}
): Promise<T> {
  return withFileLock(
    join(settingsFolder, "locks", "sign-in-file.lock"),
    {
      reason: "sign-in-file-lock-busy",
      busy: "Another command is changing the sign-in file.",
    },
    change,
    options
  );
}

/**
 * Run `work` holding the lock at `path`, made in its own locks folder: for a
 * file whose every change reads it, changes it and writes it all back. Past
 * the wait, refused with `refusal`: its `reason` for the log, and `busy`
 * saying what holds it, followed by how to clear a lock left behind.
 */
export async function withFileLock<T>(
  path: string,
  refusal: { reason: string; busy: string },
  work: () => Promise<T>,
  options: RenewalLockOptions
): Promise<T> {
  const remove =
    options.removeLock ?? ((lock: string) => rm(lock, { force: true }));
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const own = `${process.pid} ${randomUUID()}`;
  const ages: LockAges = {
    staleMs: options.staleMs ?? DEFAULT_STALE_MS,
    leaseMs: options.leaseMs ?? DEFAULT_LEASE_MS,
  };
  await takeLock(path, own, {
    ages,
    remove,
    deadline: Date.now() + (options.waitMs ?? DEFAULT_WAIT_MS),
    refusal,
  });
  const stopLease = keepLease(path, own, ages.leaseMs);
  try {
    return await work();
  } finally {
    stopLease();
    await removeIfHeldBy(path, own, remove);
  }
}

/**
 * Take the lock at `path` for `own`, waiting while another holds it and
 * taking over one left abandoned; refused, with its remedy, at the deadline.
 */
async function takeLock(
  path: string,
  own: string,
  how: {
    ages: LockAges;
    remove: (path: string) => Promise<void>;
    deadline: number;
    refusal: { reason: string; busy: string };
  }
): Promise<void> {
  while (!(await tryTake(path, own))) {
    const holder = await holderOf(path);
    // A lock gone since the try is tried again at once.
    if (holder === null) continue;
    if (
      (await isAbandoned(path, holder, how.ages)) &&
      (await takeOverAbandoned(path, how.ages, how.remove))
    ) {
      continue;
    }
    // Every other turn waits, and ends at the deadline: a takeover can be
    // held up by another command's guard, whose holder may be stopped.
    if (Date.now() > how.deadline) {
      throw NextlyError.internal({
        logContext: {
          reason: how.refusal.reason,
          remedy: `${how.refusal.busy} If none is running, remove ${path}, and ${path}.takeover if it is there.`,
        },
      });
    }
    await pause(25 + Math.floor(Math.random() * 50));
  }
}

/**
 * Keep the lease on a lock while its holder works: touch it four times
 * within the lease, and only while it is still this holder's. Returns what
 * stops it.
 */
function keepLease(path: string, own: string, leaseMs: number): () => void {
  const lease = setInterval(
    () => {
      void holderOf(path)
        .then(holder =>
          holder === own ? utimes(path, new Date(), new Date()) : undefined
        )
        .catch(() => undefined);
    },
    Math.max(leaseMs / 4, 25)
  );
  lease.unref();
  return () => clearInterval(lease);
}
