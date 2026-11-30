/**
 * Renewals of one site's sign-in run one at a time, so a refresh token is
 * never presented twice; a lock left by a stopped process is taken over.
 */
import {
  mkdirSync,
  mkdtempSync,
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

  it("takes over a lock a stopped process left", async () => {
    const path = renewalLockPath(folder, site);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "12345");
    const old = new Date(Date.now() - 120_000);
    utimesSync(path, old, old);
    expect(await withRenewalLock(folder, site, async () => "renewed")).toBe(
      "renewed"
    );
  });

  it("waits no longer than it is told for a lock another holds", async () => {
    const path = renewalLockPath(folder, site);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "12345");
    await expect(
      withRenewalLock(folder, site, async () => "never", { waitMs: 100 })
    ).rejects.toMatchObject({
      logContext: { reason: "sign-in-renewal-lock-busy" },
    });
  });
});
