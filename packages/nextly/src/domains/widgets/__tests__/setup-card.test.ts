/**
 * The setup card's server half, over a stand-in preferences store and a
 * stand-in step answer: who it shows to, the "You're all set" retirement, and
 * what a reader's change writes.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { superAdmin, stored, held, refused, reads, steps } = vi.hoisted(() => ({
  superAdmin: vi.fn(),
  // A write to one of these keys is refused, as a database that drops a connection does.
  refused: new Set<string>(),
  // The read numbered `failing` (from 1) rejects, as a database that drops a connection does.
  reads: { count: 0, failing: 0 },
  stored: new Map<string, string>(),
  // A write to one of these keys lands only once its promise settles: a slow write, to order
  // two writers' steps.
  held: new Map<string, Promise<void>>(),
  steps: vi.fn(),
}));
vi.mock("../../../services/lib/permissions", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../../services/lib/permissions")
  >()),
  isSuperAdminOrRefuse: superAdmin,
}));
// The repository over a map, keyed by reader and key, as the table is.
vi.mock("../../dashboard/dashboard-preferences", () => ({
  DashboardPreferences: class {
    get(userId: string, key: string): Promise<string | undefined> {
      return Promise.resolve(stored.get(`${userId}:${key}`));
    }
    // Every key the reader asks for, in one read, as the repository answers.
    getMany(
      userId: string,
      keys: readonly string[]
    ): Promise<Map<string, string>> {
      reads.count += 1;
      if (reads.count === reads.failing) {
        return Promise.reject(new Error("connection reset"));
      }
      const values = new Map<string, string>();
      for (const key of keys) {
        const value = stored.get(`${userId}:${key}`);
        if (value !== undefined) values.set(key, value);
      }
      return Promise.resolve(values);
    }
    set(userId: string, key: string, value: string): Promise<void> {
      const at = `${userId}:${key}`;
      const hold = held.get(at) ?? Promise.resolve();
      return hold.then(() => {
        if (refused.has(at)) throw new Error("connection reset");
        stored.set(at, value);
      });
    }
    // Every value or none, as the repository's one transaction writes them.
    async setMany(
      userId: string,
      values: ReadonlyMap<string, string>
    ): Promise<void> {
      const at = (key: string) => `${userId}:${key}`;
      await Promise.all(
        [...values.keys()].map(key => held.get(at(key)) ?? Promise.resolve())
      );
      if ([...values.keys()].some(key => refused.has(at(key)))) {
        throw new Error("connection reset");
      }
      for (const [key, value] of values) stored.set(at(key), value);
    }
  },
}));
vi.mock("../../../di/container", () => ({
  container: { get: () => ({}) },
}));
vi.mock("../condition-probe", () => ({
  conditionProbe: (caller: unknown) => ({ caller, setup: steps }),
}));
// The caller a card's read services were bound for: the services stand for it.
vi.mock("../declaration/read-services", () => ({
  boundCaller: (services: { caller: unknown }) => services.caller,
}));

import type { ReadCaller } from "../../../services/dashboard/readable-resources";
import { setupWidget } from "../core-widgets/setup";
import {
  changeSetupState,
  isSetupReader,
  registerSetupCard,
  setupCardData,
  setupShownTo,
} from "../setup-card";
import { readSetupState } from "../setup-reader";
import type { SetupAnswer } from "../setup-steps";

const person: ReadCaller = { user: { id: "ana" } };
const key: ReadCaller = {
  user: { id: "ana" },
  authenticatedScope: { actorType: "apiKey", permissions: [] },
};
const now = new Date("2026-10-30T09:00:00.000Z");

const open: SetupAnswer = {
  known: true,
  steps: [
    { kind: "collection", status: "done" },
    { kind: "invite", status: "open" },
  ],
  done: 1,
  total: 2,
  skipped: 0,
};
const finished: SetupAnswer = {
  known: true,
  steps: [
    { kind: "collection", status: "done" },
    { kind: "invite", status: "done" },
  ],
  done: 2,
  total: 2,
  skipped: 0,
};

beforeEach(() => {
  vi.clearAllMocks();
  stored.clear();
  held.clear();
  refused.clear();
  reads.count = 0;
  reads.failing = 0;
  superAdmin.mockResolvedValue(true);
  steps.mockResolvedValue(open);
});

describe("who may finish the site's setup", () => {
  it("is one decision: the route's guard is the steps' own, never a copy that could drift", async () => {
    const steps = await import("../setup");
    expect(isSetupReader).toBe(steps.isSetupReader);
  });
});

describe("who the card shows to", () => {
  it("shows to a person, and asks no role: who is a super-admin is the audience's to decide", async () => {
    superAdmin.mockResolvedValue(false);
    expect(await setupShownTo(person)).toBe(true);
    expect(superAdmin).not.toHaveBeenCalled();
  });

  it("never shows to an API key, whoever made it, and asks no role for one", async () => {
    expect(await setupShownTo(key)).toBe(false);
    expect(superAdmin).not.toHaveBeenCalled();
  });

  it("still shows to a reader whose stored state says they dismissed it: hiding is leaving the layout", async () => {
    await changeSetupState("ana", { dismissed: true });
    expect(await setupShownTo(person)).toBe(true);
  });

  it("is left out once its reader has been told they are all set", async () => {
    stored.set("ana:setup-retired", new Date(0).toISOString());
    expect(await setupShownTo(person)).toBe(false);
  });
});

describe("who may read and change the card's state", () => {
  it("is a super-admin person, and no one else", async () => {
    expect(await isSetupReader(person)).toBe(true);
    superAdmin.mockResolvedValue(false);
    expect(await isSetupReader(person)).toBe(false);
    expect(await isSetupReader(key)).toBe(false);
  });

  it("refuses rather than allows when the roles cannot be read", async () => {
    superAdmin.mockRejectedValue(new Error("roles unreadable"));
    await expect(isSetupReader(person)).rejects.toThrow();
  });
});

describe('"You\'re all set", once', () => {
  it("records the retirement on the load that finds every step done, and shows is false after it", async () => {
    steps.mockResolvedValue(finished);
    const first = await setupCardData(person, now);
    expect(first.allSet).toBe(true);
    expect(stored.get("ana:setup-retired")).toBe(now.toISOString());
    expect(await setupShownTo(person)).toBe(false);
  });

  it("records nothing while a step is open, or setup is not known", async () => {
    expect((await setupCardData(person, now)).allSet).toBe(false);
    steps.mockResolvedValue({ known: false });
    expect((await setupCardData(person, now)).allSet).toBe(false);
    expect(stored.has("ana:setup-retired")).toBe(false);
    expect(await setupShownTo(person)).toBe(true);
  });

  it("judges all set over the steps the card draws: a sample step the route refuses this reader holds nothing open", async () => {
    // Builder off, no collection, nothing to create in, no sample route, Invite skipped:
    // the card draws one tile, "1 of 1 done".
    steps.mockResolvedValue({
      known: true,
      steps: [
        { kind: "sample", status: "open" },
        { kind: "invite", status: "open" },
      ],
      done: 0,
      total: 2,
    });
    await changeSetupState("ana", { skip: { kind: "invite", skipped: true } });
    // The must-differ half: where the route was not asked, the open sample step holds it open.
    expect((await setupCardData(person, now)).allSet).toBe(false);
    expect(stored.has("ana:setup-retired")).toBe(false);
    const refused = await setupCardData(person, now, { sampleRefused: true });
    expect(refused.allSet).toBe(true);
    expect(stored.get("ana:setup-retired")).toBe(now.toISOString());
  });

  it("never passes over a sample step the route offers, nor one already answered", async () => {
    steps.mockResolvedValue({
      known: true,
      steps: [
        { kind: "sample", status: "open" },
        { kind: "invite", status: "done" },
      ],
      done: 1,
      total: 2,
    });
    expect(
      (await setupCardData(person, now, { sampleRefused: false })).allSet
    ).toBe(false);
    expect(stored.has("ana:setup-retired")).toBe(false);
  });

  it("never retires over a load nobody has seen through, though the route refuses this reader", async () => {
    // The route's refusal (a 503 or an outage as much as a 403) withholds the offer only: an
    // unfinished, failed or unrecorded load stays on the card and holds setup open.
    for (const run of [
      { state: "unfinished", startedAt: "2026-10-31T09:30:00.000Z" },
      {
        state: "failed",
        startedAt: "2026-10-31T09:30:00.000Z",
        failure: "boom",
      },
      {
        state: "unrecorded",
        startedAt: "2026-10-31T09:30:00.000Z",
        run: "r1",
      },
    ] as const) {
      steps.mockResolvedValue({
        known: true,
        steps: [
          { kind: "sample", status: "open", run },
          { kind: "invite", status: "done" },
        ],
        done: 1,
        total: 2,
      });
      expect(
        (await setupCardData(person, now, { sampleRefused: true })).allSet
      ).toBe(false);
    }
    expect(stored.has("ana:setup-retired")).toBe(false);
  });

  it("never retires over a sample step whose answer could not be read, though the route refuses this reader", async () => {
    steps.mockResolvedValue({
      known: true,
      steps: [
        { kind: "sample", status: "open", unreadable: true },
        { kind: "invite", status: "done" },
      ],
      done: 1,
      total: 2,
    });
    expect(
      (await setupCardData(person, now, { sampleRefused: true })).allSet
    ).toBe(false);
    expect(stored.has("ana:setup-retired")).toBe(false);
  });

  it("takes a skipped step out of the total, so a skip can finish setup without counting as done", async () => {
    await changeSetupState("ana", { skip: { kind: "invite", skipped: true } });
    const card = await setupCardData(person, now);
    expect(card.allSet).toBe(true);
    expect(
      card.setup.known && {
        done: card.setup.done,
        total: card.setup.total,
        skipped: card.setup.skipped,
      }
    ).toEqual({ done: 1, total: 1, skipped: 1 });
  });

  it('shows the card again once a step skipped is restored from "You\'re all set"', async () => {
    await changeSetupState("ana", { skip: { kind: "invite", skipped: true } });
    expect((await setupCardData(person, now)).allSet).toBe(true);
    expect(await setupShownTo(person)).toBe(false);
    await changeSetupState("ana", { skip: { kind: "invite", skipped: false } });
    // The restored step is open again, so the card is shown with it and not all set.
    expect(await setupShownTo(person)).toBe(true);
    expect((await setupCardData(person, now)).allSet).toBe(false);
  });

  it("does not stay retired over a step restored while the load was judging it", async () => {
    // The load reads the skip, a restore lands, then the load records "all set": the card must
    // still show the restored step.
    await changeSetupState("ana", { skip: { kind: "invite", skipped: true } });
    steps.mockImplementation(async () => {
      await new Promise(resolve => setTimeout(resolve, 5));
      await changeSetupState("ana", {
        skip: { kind: "invite", skipped: false },
      });
      return open;
    });
    const card = await setupCardData(person, now);
    expect(card.allSet).toBe(false);
    expect(await setupShownTo(person)).toBe(true);
  });

  it("does not stay retired when a load records it while a restore's skip is still being written", async () => {
    // The restore's skip write is slow. A load that records "all set" in the meantime reads the
    // skip still there; the restore's clear of the retirement must come after its skip lands,
    // so it undoes that record rather than racing ahead of it.
    await changeSetupState("ana", { skip: { kind: "invite", skipped: true } });
    let land: () => void = () => undefined;
    held.set(
      "ana:setup-skipped-invite",
      new Promise<void>(resolve => {
        land = resolve;
      })
    );
    const restore = changeSetupState("ana", {
      skip: { kind: "invite", skipped: false },
    });
    await new Promise(resolve => setTimeout(resolve, 5));
    expect((await setupCardData(person, now)).allSet).toBe(true);
    land();
    await restore;
    expect(await setupShownTo(person)).toBe(true);
    expect((await setupCardData(person, now)).allSet).toBe(false);
  });

  it("does not leave the card retired when the read after recording it fails", async () => {
    // Recorded, then the check over the reader's skips cannot be made: a restore may have landed
    // in between, so the record is undone and the next load records it again.
    await changeSetupState("ana", { skip: { kind: "invite", skipped: true } });
    reads.count = 0;
    // The load's own read is the first; the one after the record is the second.
    reads.failing = 2;
    await setupCardData(person, now);
    expect(stored.get("ana:setup-retired") ?? "").toBe("");
    expect(await setupShownTo(person)).toBe(true);
  });

  it("keeps the reader's state from before a restore that cannot clear the retirement", async () => {
    // Restored but still retired, the step would be open on a card nobody is shown: the skip and
    // the retirement's clear are written together or not at all, so a failed restore changes
    // nothing and can be tried again.
    await changeSetupState("ana", { skip: { kind: "invite", skipped: true } });
    expect((await setupCardData(person, now)).allSet).toBe(true);
    refused.add("ana:setup-retired");
    await expect(
      changeSetupState("ana", { skip: { kind: "invite", skipped: false } })
    ).rejects.toThrow("connection reset");
    expect(stored.get("ana:setup-skipped-invite")).toBe("true");
    refused.clear();
    expect((await setupCardData(person, now)).allSet).toBe(true);
    expect(await setupShownTo(person)).toBe(false);
  });

  it("keeps the card retired when a step is skipped rather than restored", async () => {
    steps.mockResolvedValue(finished);
    await setupCardData(person, now);
    await changeSetupState("ana", { skip: { kind: "email", skipped: true } });
    expect(await setupShownTo(person)).toBe(false);
  });
});

describe("what a reader's card remembers", () => {
  it("answers the collapse with the card's data", async () => {
    expect((await setupCardData(person, now)).collapsed).toBe(false);
    await changeSetupState("ana", { collapsed: true });
    expect((await setupCardData(person, now)).collapsed).toBe(true);
  });

  it("keeps each reader's own state apart", async () => {
    await changeSetupState("ana", { collapsed: true, dismissed: true });
    expect((await readSetupState("rui")).collapsed).toBe(false);
    expect((await readSetupState("rui")).dismissed).toBe(false);
  });

  it("keeps both of two skips written at once, and restores one", async () => {
    // From two devices at the same moment: neither write may undo the other.
    await Promise.all([
      changeSetupState("ana", { skip: { kind: "invite", skipped: true } }),
      changeSetupState("ana", { skip: { kind: "singles", skipped: true } }),
    ]);
    expect([...(await readSetupState("ana")).skipped].sort()).toEqual([
      "invite",
      "singles",
    ]);
    // One row per step.
    expect(stored.get("ana:setup-skipped-invite")).toBe("true");
    expect(stored.get("ana:setup-skipped-singles")).toBe("true");
    await changeSetupState("ana", {
      skip: { kind: "singles", skipped: false },
    });
    expect([...(await readSetupState("ana")).skipped]).toEqual(["invite"]);
  });
});

describe("the card's declaration", () => {
  type LoadInput = Parameters<typeof setupWidget.load>[0];
  /** What the frame hands `shows` and `load`: read services bound for `caller`, at `now`. */
  const asked = (caller: ReadCaller) =>
    ({ services: { caller }, now }) as unknown as LoadInput;

  it("answers shows and load from the reads registered at boot, as the caller its services were bound for", async () => {
    registerSetupCard();
    expect(await setupWidget.shows?.(asked(person))).toBe(true);
    expect(await setupWidget.shows?.(asked(key))).toBe(false);
    const data = await setupWidget.load(asked(person));
    expect(data).toEqual({ setup: open, collapsed: false, allSet: false });
  });
});
