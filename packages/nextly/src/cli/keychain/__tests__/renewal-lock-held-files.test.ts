/**
 * The lock's files as the system answers for them while others use them.
 *
 * On Windows a file another process is just removing, or a scanner has open,
 * answers `EPERM`, `EACCES` or `EBUSY` for a moment to whoever opens, reads or
 * removes it. That is a lock in use, so it is tried again and no command ends
 * on it. Where it stays so, and on any other system, it is about rights, and is
 * thrown as it is.
 *
 * And a lock that goes between two looks at it is nobody's to take over: the
 * file at its path may be another command's by then.
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type * as FsPromises from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** What the next calls answer instead of the file system, one each, in order. */
const answers = vi.hoisted(() => ({
  open: [] as (() => void)[],
  readFile: [] as (() => void)[],
  stat: [] as (() => void)[],
}));
vi.mock("node:fs/promises", async importOriginal => {
  const actual = await importOriginal<typeof FsPromises>();
  const first =
    <Args extends unknown[], Answer>(
      queue: (() => void)[],
      real: (...args: Args) => Promise<Answer>
    ) =>
    async (...args: Args) => {
      queue.shift()?.();
      return real(...args);
    };
  return {
    ...actual,
    open: first(answers.open, actual.open as never),
    readFile: first(answers.readFile, actual.readFile as never),
    stat: first(answers.stat, actual.stat as never),
  };
});

const { renewalLockPath, withRenewalLock } = await import("../renewal-lock");

const SITE = "https://site.example";
const refuse = (code: string) => () => {
  throw Object.assign(new Error(`${code}: operation not permitted`), { code });
};
const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const runAs = (value: NodeJS.Platform) =>
  Object.defineProperty(process, "platform", { ...platform, value });

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "nextly-lock-held-"));
});
afterEach(() => {
  Object.defineProperty(process, "platform", platform);
  vi.useRealTimers();
  for (const queue of Object.values(answers)) queue.length = 0;
  rmSync(folder, { recursive: true, force: true });
});

describe("a lock file another process holds for a moment, on Windows", () => {
  beforeEach(() => runAs("win32"));

  it.each(["EPERM", "EACCES", "EBUSY"])(
    "is waited for where making it answers %s",
    async code => {
      answers.open.push(refuse(code), refuse(code));
      expect(await withRenewalLock(folder, SITE, async () => "renewed")).toBe(
        "renewed"
      );
    }
  );

  it("is waited for where reading it answers so", async () => {
    // Read once to give the lock back.
    answers.readFile.push(refuse("EPERM"), refuse("EBUSY"));
    expect(await withRenewalLock(folder, SITE, async () => "renewed")).toBe(
      "renewed"
    );
    expect(existsSync(renewalLockPath(folder, SITE))).toBe(false);
  });

  it("is waited for where removing it answers so, and the renewal's answer kept", async () => {
    let refused = 0;
    const renewed = withRenewalLock(folder, SITE, async () => "renewed", {
      removeLock: async path => {
        if (refused < 2) {
          refused += 1;
          refuse("EPERM")();
        }
        rmSync(path);
      },
    });
    expect(await renewed).toBe("renewed");
    expect(existsSync(renewalLockPath(folder, SITE))).toBe(false);
  });

  it("ends on the system's own error where it stays so", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const later = () => {
      vi.setSystemTime(Date.now() + 1_500);
      refuse("EPERM")();
    };
    answers.open.push(later, later, later);
    await expect(
      withRenewalLock(folder, SITE, async () => "never")
    ).rejects.toMatchObject({ code: "EPERM" });
  });
});

describe("a removal refused on Windows because another command removes the file just then", () => {
  beforeEach(() => runAs("win32"));

  const lockOf = (pid: number, token: string) =>
    `${pid} ${token}-4b5a-4968-8776-655443322110`;
  /** Another command's lock, whose process runs. */
  const theirs = lockOf(process.pid, "0000000b");
  /** The id of a process that has run and stopped. */
  const stopped = () => spawnSync(process.execPath, ["-e", ""]).pid;

  /** Plants `holder` as the lock at `path`. */
  const plant = (path: string, holder: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, holder);
  };

  /** Refuses the first removal of `path`; by the next try another command's lock stands there. */
  const replacedMeanwhile = (path: string) => {
    let refused = false;
    return async (lock: string) => {
      if (lock === path && !refused) {
        refused = true;
        writeFileSync(path, theirs);
        refuse("EPERM")();
      }
      rmSync(lock, { force: true });
    };
  };

  it("leaves the lock made since, in a takeover", async () => {
    const path = renewalLockPath(folder, SITE);
    plant(path, lockOf(stopped(), "0000000a"));
    await expect(
      withRenewalLock(folder, SITE, async () => "never", {
        waitMs: 150,
        removeLock: replacedMeanwhile(path),
      })
    ).rejects.toMatchObject({
      logContext: { reason: "sign-in-renewal-lock-busy" },
    });
    expect(readFileSync(path, "utf8")).toBe(theirs);
  });

  it("leaves the guard made since, where a stopped command's is cleared", async () => {
    const path = renewalLockPath(folder, SITE);
    const guard = `${path}.takeover`;
    const left = lockOf(stopped(), "0000000a");
    plant(path, left);
    plant(guard, lockOf(stopped(), "0000000c"));
    await expect(
      withRenewalLock(folder, SITE, async () => "never", {
        waitMs: 150,
        removeLock: replacedMeanwhile(guard),
      })
    ).rejects.toMatchObject({
      logContext: { reason: "sign-in-renewal-lock-busy" },
    });
    expect(readFileSync(guard, "utf8")).toBe(theirs);
    // The lock is the guard's holder's to clear.
    expect(readFileSync(path, "utf8")).toBe(left);
  });

  it("leaves the lock made since, where a command gives its own back", async () => {
    const path = renewalLockPath(folder, SITE);
    expect(
      await withRenewalLock(folder, SITE, async () => "renewed", {
        removeLock: replacedMeanwhile(path),
      })
    ).toBe("renewed");
    expect(readFileSync(path, "utf8")).toBe(theirs);
  });
});

it("ends at once on such an answer on any other system", async () => {
  runAs("linux");
  answers.open.push(refuse("EACCES"));
  await expect(
    withRenewalLock(folder, SITE, async () => "never")
  ).rejects.toMatchObject({ code: "EACCES" });
});

it("never removes the lock another command made after the one it looked at was given back", async () => {
  const path = renewalLockPath(folder, SITE);
  mkdirSync(dirname(path), { recursive: true });
  const lock = (token: string) =>
    `${process.pid} ${token}-4b5a-4968-8776-655443322110`;
  const first = lock("00000001");
  const second = lock("00000002");
  writeFileSync(path, first);
  // Each look at the lock's age finds it gone: its holder gave it back since it was read. By then
  // another command has made its own.
  const givenBack = () => {
    writeFileSync(path, second);
    refuse("ENOENT")();
  };
  answers.stat.push(givenBack, givenBack);
  await expect(
    withRenewalLock(folder, SITE, async () => "never", { waitMs: 150 })
  ).rejects.toMatchObject({
    logContext: { reason: "sign-in-renewal-lock-busy" },
  });
  expect(readFileSync(path, "utf8")).toBe(second);
});
