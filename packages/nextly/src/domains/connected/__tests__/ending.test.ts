/**
 * Listing and ending what is connected, over sources that misbehave: one that
 * hangs, one that throws, one that answers another person's row or another
 * shape. Each shows as failed by its own name, and keeps no other from being
 * listed, counted or ended.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import * as observability from "../../../observability/logger";
import { listed, MOST_AT_ONCE, stood } from "../asked";
import { endAll, endOne, whatWouldEnd } from "../ending";
import type { AskedSource, SourceRow, StandingRow } from "../source";

const ADA = "ada";
const BEN = "ben";
const TIMES = { read: 40, end: 40 };
const never = () => new Promise<never>(() => {});

/** A source over rows held in memory, which it ends when told to. */
function source(
  name: string,
  rows: StandingRow[],
  over: Partial<AskedSource> = {}
): AskedSource & { rows: StandingRow[]; asked: string[][] } {
  const asked: string[][] = [];
  const held = { rows, asked };
  const of = (person: string | null) =>
    held.rows.filter(row => person === null || row.person === person);
  return Object.assign(held, {
    name,
    title: name,
    kinds: { app: { one: "app", many: "apps" } },
    mayEnd: true,
    endsWithAll: true,
    async list({ person }) {
      const found = of(person);
      return { rows: found.map(full), total: found.length };
    },
    async standing({ person, ids, limit }) {
      const found = of(person).filter(row => ids?.includes(row.id) ?? true);
      return { rows: found.slice(0, limit), total: found.length };
    },
    async end({ ids }) {
      asked.push([...ids]);
      const ended = held.rows.filter(row => ids.includes(row.id));
      held.rows = held.rows.filter(row => !ids.includes(row.id));
      return { ended: ended.map(row => row.id) };
    },
    ...over,
  } satisfies AskedSource);
}

const app = (id: string, person = ADA): StandingRow => ({
  id,
  person,
  kind: "app",
});
const full = (row: StandingRow): SourceRow => ({
  ...row,
  name: `App ${row.id}`,
  address: null,
  may: { level: "read", collections: null },
  madeAt: "2027-01-01T00:00:00.000Z",
  lastUsedAt: null,
  endsAt: null,
});

/** The names of the sources the log said failed, and why. */
function failures() {
  const said: Array<{ source: unknown; reason: string }> = [];
  const real = observability.getNextlyLogger();
  vi.spyOn(observability, "getNextlyLogger").mockReturnValue({
    ...real,
    warn: (entry: unknown) => {
      const { source, reason } = entry as { source: unknown; reason: string };
      said.push({ source, reason });
    },
  });
  return said;
}

afterEach(() => {
  vi.restoreAllMocks();
});

const page = { person: ADA, page: 1, limit: 20 };

/** Each way a source answers wrongly, and what the log says of it. */
const WRONG: Record<string, [Partial<AskedSource>, RegExp]> = {
  hangs: [{ list: never, standing: never }, /no answer within 40 ms/],
  "throws at once": [
    {
      list: () => {
        throw new Error("list broke");
      },
      standing: () => {
        throw new Error("standing broke");
      },
    },
    /broke/,
  ],
  rejects: [
    {
      list: () => Promise.reject(new Error("rejected")),
      standing: () => Promise.reject(new Error("rejected")),
    },
    /rejected/,
  ],
  "answers another shape": [
    {
      list: async () => ({ rows: [{ id: "a" }], total: 1 }) as never,
      standing: async () => ({ rows: [{ id: "a" }], total: 1 }) as never,
    },
    /wrong shape at rows\.0\./,
  ],
  "answers another person's row": [
    {
      list: async () => ({ rows: [full(app("b", BEN))], total: 1 }),
      standing: async () => ({ rows: [app("b", BEN)], total: 1 }),
    },
    /another person/,
  ],
  "answers a kind it never named": [
    {
      list: async () => ({
        rows: [{ ...full(app("a")), kind: "toString" }],
        total: 1,
      }),
      standing: async () => ({
        rows: [{ ...app("a"), kind: "toString" }],
        total: 1,
      }),
    },
    /unknown kind/,
  ],
  "answers one id twice": [
    {
      list: async () => ({ rows: [full(app("a")), full(app("a"))], total: 2 }),
      standing: async () => ({ rows: [app("a"), app("a")], total: 2 }),
    },
    /twice/,
  ],
};

describe("a source that answers wrongly", () => {
  it.each(Object.entries(WRONG))(
    "%s: its list and its count fail, and another's stand",
    async (_name, [wrong, why]) => {
      const said = failures();
      const bad = source("bad", [app("a")], wrong);
      const good = source("good", [app("g")]);

      expect(await listed(bad, page, TIMES)).toBeNull();
      expect((await listed(good, page, TIMES))?.rows).toHaveLength(1);

      const { ending, plan } = await whatWouldEnd(
        [bad, good],
        { of: "mine", caller: ADA },
        TIMES
      );
      expect(ending).toMatchObject({
        ends: [{ source: "good", kind: "app", count: 1 }],
        failed: ["bad"],
      });
      expect(await endAll(plan, { userId: ADA }, TIMES)).toEqual({
        ended: [{ source: "good", kind: "app", count: 1 }],
        notEnded: [],
      });
      expect(said.length).toBeGreaterThan(0);
      for (const each of said) {
        expect(each).toEqual({
          source: "bad",
          reason: expect.stringMatching(why),
        });
      }
    }
  );

  it("answers another person's row inside a row's own: it fails too", async () => {
    failures();
    const nested = source("nested", [], {
      list: async () => ({
        rows: [{ ...full(app("a")), through: [full(app("b", BEN))] }],
        total: 1,
      }),
    });
    expect(await listed(nested, page, TIMES)).toBeNull();
  });

  it("is told to stop once nobody waits for it", async () => {
    failures();
    let signal: AbortSignal | undefined;
    const slow = source("slow", [], {
      standing: ask => {
        signal = ask.signal;
        return never();
      },
    });
    expect(await stood(slow, { person: ADA }, TIMES)).toBeNull();
    expect(signal?.aborted).toBe(true);
  });

  it("is not told to stop when it answers in time", async () => {
    let signal: AbortSignal | undefined;
    const quick = source("quick", [], {
      standing: async ask => {
        signal = ask.signal;
        return { rows: [], total: 0 };
      },
    });
    expect(await stood(quick, { person: ADA }, TIMES)).not.toBeNull();
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(signal?.aborted).toBe(false);
  });
});

describe("what revoke all would end", () => {
  const asked = { of: "everybody", caller: ADA } as const;
  const versionOf = async (...sources: AskedSource[]) =>
    (await whatWouldEnd(sources, asked)).ending.version;

  it("counts each kind and the people, and whether the asker is one of them", async () => {
    const apps = source("apps", [app("1"), app("2", BEN), app("3", BEN)]);
    expect((await whatWouldEnd([apps], asked)).ending).toMatchObject({
      ends: [{ source: "apps", kind: "app", count: 3 }],
      people: 2,
      you: true,
    });
    expect(
      (await whatWouldEnd([source("apps", [app("2", BEN)])], asked)).ending
    ).toMatchObject({ people: 1, you: false });
  });

  it("has one version for the same connections in any order, and another for any other", async () => {
    const version = await versionOf(source("s", [app("1"), app("2")]));
    expect(await versionOf(source("s", [app("2"), app("1")]))).toBe(version);
    // The same number of them, and one of them replaced.
    expect(await versionOf(source("s", [app("1"), app("3")]))).not.toBe(
      version
    );
    expect(await versionOf(source("other", [app("1"), app("2")]))).not.toBe(
      version
    );
    expect(version).not.toContain("1 ");
  });

  it("names what it leaves and why, and ends none of it", async () => {
    const kept = source("kept", [app("k")], { endsWithAll: false });
    const barred = source("barred", [app("b")], { mayEnd: false });
    const { ending, plan } = await whatWouldEnd([kept, barred], asked);
    expect(ending).toMatchObject({
      ends: [],
      people: 0,
      leaves: [
        { source: "kept", count: 1, why: "stays" },
        { source: "barred", count: 1, why: "not-allowed" },
      ],
    });
    expect(await endAll(plan, { userId: ADA })).toEqual({
      ended: [],
      notEnded: [],
    });
    expect([kept.asked, barred.asked]).toEqual([[], []]);
  });

  it("says how many are over the most one call takes", async () => {
    const many = source(
      "many",
      Array.from({ length: MOST_AT_ONCE + 3 }, (_, i) => app(`n${i}`))
    );
    const { ending, plan } = await whatWouldEnd([many], asked);
    expect(ending).toMatchObject({
      ends: [{ count: MOST_AT_ONCE }],
      overLimit: [{ source: "many", count: 3 }],
    });
    const { ended } = await endAll(plan, { userId: ADA });
    expect(ended).toMatchObject([{ count: MOST_AT_ONCE }]);
    expect(many.rows).toHaveLength(3);
    expect(Math.max(...many.asked.map(ids => ids.length))).toBeLessThanOrEqual(
      50
    );
  });
});

describe("revoke all", () => {
  const planOf = async (...sources: AskedSource[]) =>
    (await whatWouldEnd(sources, { of: "everybody", caller: ADA }, TIMES)).plan;

  it("of two at once, counts each connection as ended by one of them", async () => {
    const apps = source("apps", [app("1"), app("2")]);
    const [first, second] = [await planOf(apps), await planOf(apps)];
    const [one, two] = [
      await endAll(first, { userId: ADA }, TIMES),
      await endAll(second, { userId: BEN }, TIMES),
    ];
    expect(one).toMatchObject({ ended: [{ count: 2 }], notEnded: [] });
    // Nothing left to end, and nothing that failed to.
    expect(two).toEqual({ ended: [], notEnded: [] });
  });

  it("names a source that does not end what it was told to, and one that does not answer", async () => {
    failures();
    const stubborn = source("stubborn", [app("1")], {
      end: async () => ({ ended: [] }),
    });
    const hung = source("hung", [app("2")], { end: never });
    const good = source("good", [app("3")]);
    expect(
      await endAll(await planOf(stubborn, hung, good), { userId: ADA }, TIMES)
    ).toEqual({
      ended: [{ source: "good", kind: "app", count: 1 }],
      notEnded: [
        { source: "stubborn", why: "still-stands" },
        { source: "hung", why: "not-known" },
      ],
    });
  });
});

describe("revoking one", () => {
  const by = { userId: ADA };

  it("ends the person's own, and tells another's, an unknown and an ended one alike", async () => {
    const apps = source("apps", [app("mine"), app("theirs", BEN)]);
    const mine = { id: "mine", person: ADA };
    expect(await endOne(apps, mine, by)).toBe("ended");
    expect(await endOne(apps, mine, by)).toBe("unknown");
    expect(await endOne(apps, { id: "theirs", person: ADA }, by)).toBe(
      "unknown"
    );
    expect(await endOne(apps, { id: "nobody", person: ADA }, by)).toBe(
      "unknown"
    );
    // The source was never told to end one that is not the person's.
    expect(apps.asked).toEqual([["mine"]]);
    expect(await endOne(apps, { id: "theirs", person: null }, by)).toBe(
      "ended"
    );
  });

  it("is not looked up past what the source was asked for", async () => {
    failures();
    // It answers all it holds, whichever id was asked for.
    const loose = source("loose", [app("1"), app("2")], {
      standing: async () => ({ rows: [app("1"), app("2")], total: 2 }),
    });
    expect(await endOne(loose, { id: "2", person: ADA }, by)).toBe("failed");
    expect(loose.asked).toEqual([]);
  });

  it("is failed, never ended, when the source does not say so", async () => {
    failures();
    const hung = source("hung", [app("1")], { end: never });
    expect(await endOne(hung, { id: "1", person: ADA }, by, TIMES)).toBe(
      "failed"
    );
  });
});
