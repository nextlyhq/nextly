/**
 * Renewals of one site's sign-in run one at a time, so a refresh token is
 * never presented twice. A lock is taken over only from a holder that has
 * stopped, never from one still running however long it takes, and a holder
 * gives back only its own lock.
 */
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { renewalLockPath, withRenewalLock } from "../renewal-lock";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "nextly-renewal-lock-"));
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

const site = "https://site.example";

/** The id of a process that has run and stopped. */
function stoppedPid(): number {
  const pid = spawnSync(process.execPath, ["-e", ""]).pid;
  if (pid === undefined) throw new Error("no process was started");
  return pid;
}

/** A lock as a holder writes it: its process and a token of its own. */
function lockOf(pid: number): string {
  return `${pid} 0f1e2d3c-4b5a-4968-8776-655443322110`;
}

/** Write a lock at the site's path, as old as `ageMs`. */
function plantLock(content: string, ageMs: number): string {
  const path = renewalLockPath(folder, site);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  const when = new Date(Date.now() - ageMs);
  utimesSync(path, when, when);
  return path;
}

describe("renewing a sign-in", () => {
  it("runs one renewal at a time for a site", async () => {
    let inside = 0;
    let most = 0;
    const renew = async () => {
      inside++;
      most = Math.max(most, inside);
      await new Promise(resolve => setTimeout(resolve, 20));
      inside--;
    };
    await Promise.all(
      Array.from({ length: 5 }, () => withRenewalLock(folder, site, renew))
    );
    expect(most).toBe(1);
  });

  it("lets two sites renew at once", async () => {
    let inside = 0;
    let most = 0;
    const renew = async () => {
      inside++;
      most = Math.max(most, inside);
      await new Promise(resolve => setTimeout(resolve, 20));
      inside--;
    };
    await Promise.all([
      withRenewalLock(folder, site, renew),
      withRenewalLock(folder, "https://other.example", renew),
    ]);
    expect(most).toBe(2);
  });

  it("gives the lock back when the renewal fails", async () => {
    await expect(
      withRenewalLock(folder, site, async () => {
        throw new Error("the site refused");
      })
    ).rejects.toThrow("the site refused");
    expect(await withRenewalLock(folder, site, async () => "next")).toBe(
      "next"
    );
  });

  it("takes over a lock a stopped process left, however new", async () => {
    plantLock(lockOf(stoppedPid()), 0);
    expect(await withRenewalLock(folder, site, async () => "renewed")).toBe(
      "renewed"
    );
  });

  it("lets one renewal in when many commands find the same abandoned lock at once", async () => {
    // Each finds the lock abandoned; only one may remove it and take its
    // place, never one removing a lock another has just taken.
    plantLock(lockOf(stoppedPid()), 0);
    let inside = 0;
    let most = 0;
    const renew = async () => {
      inside++;
      most = Math.max(most, inside);
      await new Promise(resolve => setTimeout(resolve, 5));
      inside--;
    };
    await Promise.all(
      Array.from({ length: 16 }, () => withRenewalLock(folder, site, renew))
    );
    expect(most).toBe(1);
  });

  it("never lets a command that found a lock abandoned remove the lock another has taken since", async () => {
    // The race two commands taking over one abandoned lock could run: one
    // looks, finds it abandoned, and is held up just before removing it;
    // the other removes it, takes its own and starts renewing; the first then
    // removes that new lock and starts renewing too. The slow command is
    // held at that moment until the other is inside, or a moment passes.
    const path = plantLock(lockOf(stoppedPid()), 0);
    let inside = 0;
    let most = 0;
    const signal = {
      atRemoval: () => {},
      quickInside: () => {},
      slowInside: () => {},
    };
    const atRemoval = new Promise<void>(resolve => {
      signal.atRemoval = resolve;
    });
    const quickInside = new Promise<void>(resolve => {
      signal.quickInside = resolve;
    });
    const slowInside = new Promise<void>(resolve => {
      signal.slowInside = resolve;
    });
    const moment = () => new Promise(resolve => setTimeout(resolve, 300));
    const slow = withRenewalLock(
      folder,
      site,
      async () => {
        inside++;
        most = Math.max(most, inside);
        signal.slowInside();
        inside--;
      },
      {
        removeLock: async lock => {
          if (lock === path) {
            signal.atRemoval();
            await Promise.race([quickInside, moment()]);
          }
          rmSync(lock, { force: true });
        },
      }
    );
    await atRemoval;
    const quick = withRenewalLock(folder, site, async () => {
      inside++;
      most = Math.max(most, inside);
      signal.quickInside();
      await Promise.race([slowInside, moment()]);
      inside--;
    });
    await Promise.all([slow, quick]);
    expect(most).toBe(1);
  });

  it("gives up at its deadline, waiting between tries, while a stopped command holds the takeover guard", async () => {
    // The lock is abandoned, but another command took the guard to take it
    // over and was stopped there (Ctrl-Z): its process still runs, so the
    // guard is not abandoned. Waiting must still end, with its remedy.
    const path = plantLock(lockOf(stoppedPid()), 0);
    writeFileSync(`${path}.takeover`, lockOf(process.pid));
    const started = Date.now();
    await expect(
      withRenewalLock(folder, site, async () => "never", { waitMs: 200 })
    ).rejects.toMatchObject({
      logContext: { reason: "sign-in-renewal-lock-busy" },
    });
    expect(Date.now() - started).toBeLessThan(3_000);
  }, 10_000);

  it("never takes over a lock its holder is still running under while its lease holds", async () => {
    // This test's own process stands for another command still renewing:
    // the lock's token is not the one this call would write. Five minutes
    // untouched is inside the ten-minute lease.
    plantLock(lockOf(process.pid), 5 * 60_000);
    let renewed = false;
    await expect(
      withRenewalLock(
        folder,
        site,
        async () => {
          renewed = true;
        },
        { waitMs: 150 }
      )
    ).rejects.toMatchObject({
      logContext: { reason: "sign-in-renewal-lock-busy" },
    });
    expect(renewed).toBe(false);
  });

  it("takes over a lock whose holder's process id now names another process, once its lease has lapsed", async () => {
    // The holder stopped long ago; its id was given to an unrelated process
    // (after a reboot, say), so the id alone says it runs. The lock has not
    // been touched for longer than any holder leaves it.
    plantLock(lockOf(process.pid), 11 * 60_000);
    expect(await withRenewalLock(folder, site, async () => "renewed")).toBe(
      "renewed"
    );
  });

  it("keeps its lease while it works, so a renewal longer than the lease is never taken over", async () => {
    let inside = 0;
    let most = 0;
    const renew = (ms: number) => async () => {
      inside++;
      most = Math.max(most, inside);
      await new Promise(resolve => setTimeout(resolve, ms));
      inside--;
    };
    const long = withRenewalLock(folder, site, renew(1_200), {
      leaseMs: 300,
    });
    await new Promise(resolve => setTimeout(resolve, 500));
    const next = withRenewalLock(folder, site, renew(10), {
      leaseMs: 300,
      waitMs: 5_000,
    });
    await Promise.all([long, next]);
    expect(most).toBe(1);
  });

  it("takes over a lock with no holder written only once it is old", async () => {
    // A lock made but never written: its maker stopped between the two.
    plantLock("", 0);
    await expect(
      withRenewalLock(folder, site, async () => "never", { waitMs: 150 })
    ).rejects.toMatchObject({
      logContext: { reason: "sign-in-renewal-lock-busy" },
    });
    plantLock("", 120_000);
    expect(await withRenewalLock(folder, site, async () => "renewed")).toBe(
      "renewed"
    );
  });

  it("gives back only its own lock, never one another holder made since", async () => {
    const path = renewalLockPath(folder, site);
    const other = lockOf(process.pid);
    await withRenewalLock(folder, site, async () => {
      // Another holder's lock now stands where this one's was.
      writeFileSync(path, other);
    });
    expect(readFileSync(path, "utf8")).toBe(other);
  });
});
