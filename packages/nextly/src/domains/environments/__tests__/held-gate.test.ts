/**
 * The held gate's answer, from the environment service's: not held; held on
 * a copy, where what waits is the site's to hold; held on the stamped
 * database itself, where it is not; and held where either fingerprint is
 * unknown, which is held as a copy is. Decided once per adapter, and known
 * without asking only once decided. A site that is not held answers only once
 * a database a held copy marked is settled, and not at all if that fails; a
 * known copy is marked as it is found held, and no other database is.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const environment = vi.hoisted(() => ({
  state: { held: false, stamp: null } as {
    held: boolean;
    stamp: { databaseFingerprint: string | null } | null;
  },
  fingerprint: "sha256:same" as string | null,
  asked: 0,
}));

const adapter = vi.hoisted(() => ({ current: {} as object }));

const held = vi.hoisted(() => ({
  settles: 0,
  marks: 0,
  settle: (): Promise<void> => Promise.resolve(),
}));

vi.mock("../held/at-start", () => ({
  siteHeldWork: () => ({}),
  settleHeldCopy: () => {
    held.settles += 1;
    return held.settle();
  },
}));

vi.mock("../held/copy-mark", () => ({
  markHeldCopy: async () => {
    held.marks += 1;
  },
}));

vi.mock("../current", () => ({
  currentSiteEnvironment: async () => {
    environment.asked += 1;
    return environment.state;
  },
  thisDatabaseFingerprint: async () => environment.fingerprint,
}));

vi.mock("../../../di/service-access", () => ({
  getService: (name: string) => {
    if (name === "metaService") return {};
    if (name !== "adapter") throw new Error(`no ${name}`);
    return adapter.current;
  },
}));

import { siteHeldGate } from "../held/gate";

beforeEach(() => {
  // A new adapter is a new start: nothing decided for it yet.
  adapter.current = {};
  environment.asked = 0;
  environment.fingerprint = "sha256:same";
  held.settles = 0;
  held.marks = 0;
  held.settle = () => Promise.resolve();
});

describe("the held gate", () => {
  it("is not held where the environment service says so", async () => {
    environment.state = { held: false, stamp: null };
    expect(await siteHeldGate.now()).toEqual({
      held: false,
      holdsWaiting: false,
      knownCopy: false,
    });
  });

  it("holds what waits on a copy: the stamp names another database", async () => {
    environment.state = {
      held: true,
      stamp: { databaseFingerprint: "sha256:live" },
    };
    expect(await siteHeldGate.now()).toEqual({
      held: true,
      holdsWaiting: true,
      knownCopy: true,
    });
  });

  it("leaves what waits alone on the stamped database itself", async () => {
    environment.state = {
      held: true,
      stamp: { databaseFingerprint: "sha256:same" },
    };
    expect(await siteHeldGate.now()).toEqual({
      held: true,
      holdsWaiting: false,
      knownCopy: false,
    });
  });

  it.each([
    ["the stamp names no database", null, "sha256:same"],
    ["this database can't be told", "sha256:same", null],
  ])("holds what waits as on a copy where %s", async (_, stamped, current) => {
    environment.state = {
      held: true,
      stamp: { databaseFingerprint: stamped },
    };
    environment.fingerprint = current;
    // Held as a copy, but not known to be one.
    expect(await siteHeldGate.now()).toEqual({
      held: true,
      holdsWaiting: true,
      knownCopy: false,
    });
  });

  it("decides once per adapter, and is known without asking only once decided", async () => {
    environment.state = {
      held: true,
      stamp: { databaseFingerprint: "sha256:live" },
    };
    expect(siteHeldGate.known()).toBeUndefined();
    const first = await siteHeldGate.now();
    expect(siteHeldGate.known()).toBe(first);
    expect(await siteHeldGate.now()).toBe(first);
    expect(environment.asked).toBe(1);
    // Another adapter, another start: decided again.
    adapter.current = {};
    expect(siteHeldGate.known()).toBeUndefined();
    await siteHeldGate.now();
    expect(environment.asked).toBe(2);
  });

  it("answers not held only once a marked database is settled", async () => {
    environment.state = { held: false, stamp: null };
    let settled!: () => void;
    held.settle = () => new Promise(resolve => (settled = resolve));
    let answered = false;
    const answer = siteHeldGate.now().then(mode => {
      answered = true;
      return mode;
    });
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(held.settles).toBe(1);
    expect(answered).toBe(false);
    settled();
    expect(await answer).toMatchObject({ held: false });
  });

  it("fails its answer while settling fails, and settles again at the next ask", async () => {
    environment.state = { held: false, stamp: null };
    held.settle = () => Promise.reject(new Error("events left"));
    await expect(siteHeldGate.now()).rejects.toThrow("events left");
    expect(siteHeldGate.known()).toBeUndefined();
    held.settle = () => Promise.resolve();
    expect(await siteHeldGate.now()).toMatchObject({ held: false });
    expect(held.settles).toBe(2);
  });

  it("marks a known copy as it finds it held, and no other database", async () => {
    environment.state = {
      held: true,
      stamp: { databaseFingerprint: "sha256:live" },
    };
    await siteHeldGate.now();
    expect(held.marks).toBe(1);
    for (const stamped of ["sha256:same", null]) {
      adapter.current = {};
      environment.state = {
        held: true,
        stamp: { databaseFingerprint: stamped },
      };
      await siteHeldGate.now();
    }
    expect(held.marks).toBe(1);
    expect(held.settles).toBe(0);
  });
});
