/**
 * How many pages use each component on a page of the Components list.
 *
 * The properties a plausible implementation gets wrong: counting a component
 * the caller may not read (the count is the system's, so it would say how
 * widely an unreadable component is used), asking the caller's read after the
 * count rather than before it, one failed count taking the others down, a
 * floor said as a whole number, and an unbounded or malformed list of ids
 * reaching the reads.
 */
import { describe, expect, it, vi } from "vitest";

const finds = vi.hoisted(() => ({
  calls: [] as Record<string, unknown>[],
  items: [] as unknown[],
}));
vi.mock("nextly/runtime", () => ({
  requireNextly: () => ({
    find: async (args: Record<string, unknown>) => {
      finds.calls.push(args);
      return { items: finds.items };
    },
  }),
}));

import {
  readableBy,
  readComponentsUsedOn,
  usedOnIds,
} from "./component-used-on-route";
import { USED_ON_MAX_IDS } from "./library-lists-contract";
import type { UsageCount } from "./usage-count";

const COUNTS: Record<string, UsageCount> = {
  header: { documents: 11, complete: true },
  promo: { documents: 1, complete: true },
  card: { documents: 500, complete: false },
  secret: { documents: 7, complete: true },
};

function sources(readable: readonly string[], calls: string[] = []) {
  return {
    readable: async (ids: readonly string[]) => {
      calls.push(`read:${ids.join(",")}`);
      return new Set(ids.filter(id => readable.includes(id)));
    },
    countPages: async (id: string) => {
      calls.push(`count:${id}`);
      const counted = COUNTS[id];
      if (counted === undefined) throw new Error("no count");
      return counted;
    },
  };
}

describe("readComponentsUsedOn", () => {
  it("answers each readable component with its pages", async () => {
    expect(
      await readComponentsUsedOn(
        ["header", "promo"],
        sources(["header", "promo"])
      )
    ).toEqual({
      header: { pages: 11, floor: false },
      promo: { pages: 1, floor: false },
    });
  });

  it("says a count that stopped at a bound is a floor", async () => {
    expect(await readComponentsUsedOn(["card"], sources(["card"]))).toEqual({
      card: { pages: 500, floor: true },
    });
  });

  it("never counts a component the caller may not read, and leaves it out", async () => {
    const calls: string[] = [];
    const answer = await readComponentsUsedOn(
      ["header", "secret"],
      sources(["header"], calls)
    );
    expect(answer).toEqual({ header: { pages: 11, floor: false } });
    expect(calls).not.toContain("count:secret");
  });

  it("asks the caller's read before counting anything", async () => {
    const calls: string[] = [];
    await readComponentsUsedOn(["header", "promo"], sources(["header"], calls));
    expect(calls[0]).toBe("read:header,promo");
  });

  it("leaves out a component whose count failed, and answers the others", async () => {
    expect(
      await readComponentsUsedOn(
        ["missing", "promo"],
        sources(["missing", "promo"])
      )
    ).toEqual({ promo: { pages: 1, floor: false } });
  });
});

describe("usedOnIds", () => {
  const url = (ids: string) =>
    `https://site.test/api/plugins/x/components/used-on?ids=${encodeURIComponent(ids)}`;

  it("reads the ids, each once, in the order asked", () => {
    expect(usedOnIds(url("b, a ,b"))).toEqual(["b", "a"]);
  });

  it("refuses a read naming no component", () => {
    expect(() => usedOnIds(url(""))).toThrow();
    expect(() =>
      usedOnIds("https://site.test/api/plugins/x/components/used-on")
    ).toThrow();
  });

  it("refuses more ids than one list page holds", () => {
    const many = Array.from(
      { length: USED_ON_MAX_IDS + 1 },
      (_, i) => `c${String(i)}`
    );
    expect(() => usedOnIds(url(many.join(",")))).toThrow();
    expect(usedOnIds(url(many.slice(1).join(",")))).toHaveLength(
      USED_ON_MAX_IDS
    );
  });

  it("refuses an id longer than any component's", () => {
    expect(() => usedOnIds(url("x".repeat(257)))).toThrow();
  });
});

describe("readableBy", () => {
  it("asks as the caller, never as the system, and answers only the ids that read returned", async () => {
    finds.calls = [];
    finds.items = [{ id: "a" }, { id: "" }, { id: 7 }, null];
    const user = { id: "u1" };
    const readable = await readableBy(
      { caller: { identity: async () => ({ user }) } } as never,
      "components"
    )(["a", "b", "a"]);
    expect([...readable]).toEqual(["a"]);
    expect(finds.calls).toHaveLength(1);
    expect(finds.calls[0]).toMatchObject({
      collection: "components",
      where: { id: { in: ["a", "b"] } },
      overrideAccess: false,
      user,
      status: "all",
    });
  });
});
