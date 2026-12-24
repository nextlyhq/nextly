/**
 * What a field write rule reads as `data`: the entry as the write leaves it, the stored entry with
 * what the write sets laid over it. A rule reading a sibling field the write does not send reads
 * that sibling's stored value, and one the write sends reads the value sent.
 *
 * The plausible broken builder hands the rule the write alone, so a rule reading a sibling the
 * write leaves out reads nothing there. Every case is two-sided: the stored sibling decides, so
 * the same write is refused under one stored value and allowed under the other.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Grants come from these; no rule here reads them, so nothing is granted.
vi.mock("../../../services/lib/permissions", () => ({
  listEffectiveGrants: async () => [],
  listRoleSlugsForUser: async () => [],
  isSuperAdminOrRefuse: async () => false,
  listEveryGrant: async () => [],
  listPublicGrants: async () => [],
}));

import {
  applyFieldWriteAccess,
  clearFieldFunctions,
  registerFieldFunctions,
} from "../field-level-registry";
import { ruleEntryAfterWrite } from "../rule-documents";

type Doc = Record<string, unknown>;

/** What each ask of `label`'s rule was handed as `data`, as it was handed it. */
const seen: Doc[] = [];

/** `label` may change only while the entry's tier is not "fixed". */
function registerLabelRule(options: { mutates?: boolean } = {}): void {
  registerFieldFunctions("collection", "pages", [
    { name: "title" },
    { name: "tier" },
    {
      name: "label",
      access: {
        update: ({ data }: { data?: Doc }) => {
          seen.push(structuredClone(data ?? {}));
          if (options.mutates && data) {
            data.planted = "planted";
            const lines = data.lines as Doc[] | undefined;
            if (lines?.[0]) lines[0].caption = "mutated";
          }
          return data?.tier !== "fixed";
        },
        create: ({ data }: { data?: Doc }) => data?.tier !== "fixed",
      },
    },
    {
      name: "lines",
      fields: [{ name: "caption" }],
    },
  ]);
}

const update = (data: Doc, entry?: Doc) =>
  applyFieldWriteAccess({
    kind: "collection",
    slug: "pages",
    data,
    operation: "update",
    user: { id: "editor" },
    id: "entry-1",
    ...(entry === undefined ? {} : { entry }),
  });

afterEach(() => clearFieldFunctions());
beforeEach(() => {
  seen.length = 0;
});

describe("a field write rule reads the entry as the write leaves it", () => {
  it.each([
    { tier: "fixed", kept: false },
    { tier: "open", kept: true },
  ])(
    "reads a sibling the write leaves out at its stored value ($tier)",
    async ({ tier, kept }) => {
      registerLabelRule();
      const data: Doc = { label: "changed", status: "published" };
      await update(data, { title: "One", tier, label: "first" });
      expect(Object.hasOwn(data, "label")).toBe(kept);
      // Handed the whole entry, the write laid over it, on every ask.
      expect(seen[0]).toEqual({
        id: "entry-1",
        title: "One",
        tier,
        label: "changed",
        status: "published",
      });
      for (const ask of seen) expect(ask.tier).toBe(tier);
    }
  );

  it.each([
    { stored: "open", sent: "fixed", kept: false },
    { stored: "fixed", sent: "open", kept: true },
  ])(
    "reads a sibling the write sends at the value sent (stored $stored, sent $sent)",
    async ({ stored, sent, kept }) => {
      registerLabelRule();
      const data: Doc = { tier: sent, label: "changed" };
      await update(data, { tier: stored, label: "first" });
      expect(Object.hasOwn(data, "label")).toBe(kept);
      expect(seen[0]?.tier).toBe(sent);
    }
  );

  it("judges a write with no stored entry on what it sets alone", async () => {
    registerLabelRule();
    const data: Doc = { label: "changed" };
    await update(data);
    expect(data).toEqual({ label: "changed" });
    expect(seen).toEqual([{ id: "entry-1", label: "changed" }]);
  });

  it("judges only the fields the write sets: a stored value it leaves alone is not removed", async () => {
    registerLabelRule();
    const entry: Doc = { tier: "fixed", label: "first" };
    const data: Doc = { title: "Two" };
    await update(data, entry);
    expect(data).toEqual({ title: "Two" });
    expect(seen).toEqual([]);
    expect(entry).toEqual({ tier: "fixed", label: "first" });
  });

  it("hands the rule a copy: what it changes reaches neither the entry nor the write", async () => {
    registerLabelRule({ mutates: true });
    const entry: Doc = {
      tier: "open",
      label: "first",
      lines: [{ caption: "stored" }],
    };
    const data: Doc = { label: "changed" };
    await update(data, entry);
    expect(data).toEqual({ label: "changed" });
    expect(entry).toEqual({
      tier: "open",
      label: "first",
      lines: [{ caption: "stored" }],
    });
    // The rule was handed the stored row, and asked once.
    expect(seen).toHaveLength(1);
    expect(seen[0]?.lines).toEqual([{ caption: "stored" }]);
    expect(seen[0]?.planted).toBeUndefined();
  });
});

describe("a refused value never lets another field through", () => {
  /**
   * The writer may not change `tier`; `label` may change only while the tier is not "fixed"
   * (`refusing`), or only while it is "open" (`allowing`).
   */
  function registerLockedTier(labelRule: "refusing" | "allowing"): void {
    registerFieldFunctions("collection", "pages", [
      { name: "tier", access: { update: () => false } },
      {
        name: "label",
        access: {
          update: ({ data }: { data?: Doc }) =>
            labelRule === "refusing"
              ? data?.tier !== "fixed"
              : data?.tier === "open",
        },
      },
    ]);
  }

  it.each(["refusing", "allowing"] as const)(
    "reads a refused tier at its stored value, for a rule %s by it",
    async labelRule => {
      registerLockedTier(labelRule);
      // Stored "fixed", sent "open": the sent tier would let the label through.
      const data: Doc = { tier: "open", label: "changed" };
      await update(data, { tier: "fixed", label: "first" });
      expect(data).toEqual({});
    }
  );

  it.each(["refusing", "allowing"] as const)(
    "keeps the label beside a tier sent as it is stored, for a rule %s by it",
    async labelRule => {
      registerLockedTier(labelRule);
      const data: Doc = { tier: "open", label: "changed" };
      await update(data, { tier: "open", label: "first" });
      expect(data).toEqual({ label: "changed" });
    }
  );

  it("errs on refusing where the sent tier refuses the label and the stored one would not", async () => {
    // The label is refused on the document the write sends, and a refusal is never taken back:
    // the stricter answer.
    registerLockedTier("refusing");
    const data: Doc = { tier: "fixed", label: "changed" };
    await update(data, { tier: "open", label: "first" });
    expect(data).toEqual({});
  });

  it("ends on a rule that reads its own field", async () => {
    // `tier` may become "fixed" only for a caller who may manage it, and nobody here may; the
    // label reads the tier. Asked again and again, neither rule changes its answer back.
    registerFieldFunctions("collection", "pages", [
      {
        name: "tier",
        access: {
          update: ({ data }: { data?: Doc }) => data?.tier !== "fixed",
        },
      },
      {
        name: "label",
        access: {
          update: ({ data }: { data?: Doc }) => data?.tier === "open",
        },
      },
    ]);
    const data: Doc = { tier: "fixed", label: "changed" };
    await update(data, { tier: "open", label: "first" });
    expect(data).toEqual({});
  });

  it("refuses both of two rules that each turn on the other's value", async () => {
    // `a` may change only while `b` is not "first", and `b` only while `a` is "first".
    registerFieldFunctions("collection", "pages", [
      {
        name: "a",
        access: { update: ({ data }: { data?: Doc }) => data?.b !== "first" },
      },
      {
        name: "b",
        access: { update: ({ data }: { data?: Doc }) => data?.a === "first" },
      },
    ]);
    const data: Doc = { a: "changed", b: "changed" };
    await update(data, { a: "first", b: "first" });
    expect(data).toEqual({});
  });

  it("keeps no field whose rule refuses the document the write leaves, around a cycle", async () => {
    // Three controls each allowed by another, and a label allowed by any of them: once the
    // controls are refused and stay as stored, the label's rule refuses that document too.
    registerFieldFunctions("collection", "pages", [
      {
        name: "a",
        access: { update: ({ data }: { data?: Doc }) => data?.c === true },
      },
      {
        name: "b",
        access: { update: ({ data }: { data?: Doc }) => data?.a === false },
      },
      {
        name: "c",
        access: { update: ({ data }: { data?: Doc }) => data?.b === true },
      },
      {
        name: "label",
        access: {
          update: ({ data }: { data?: Doc }) =>
            data?.a === true || data?.b === true || data?.c !== true,
        },
      },
    ]);
    const data: Doc = { a: true, b: true, c: false, label: "new" };
    await update(data, { a: false, b: false, c: true, label: "old" });
    expect(data).toEqual({});
  });
});

describe("a rule reads its nested rows as the write leaves them", () => {
  /**
   * The writer may not change a row's `tier`; a row's `label` may change only while the row's tier
   * is not "fixed"; and the top-level `token` only while `meta`'s label is "new".
   */
  function registerRowRules(): void {
    const rowFields = [
      { name: "tier", access: { update: () => false } },
      {
        name: "label",
        access: {
          update: ({ data }: { data?: Doc }) => data?.tier !== "fixed",
        },
      },
    ];
    registerFieldFunctions("collection", "pages", [
      { name: "meta", fields: rowFields },
      { name: "lines", fields: rowFields },
      {
        name: "token",
        access: {
          update: ({ data }: { data?: Doc }) =>
            (data?.meta as Doc | undefined)?.label === "new",
        },
      },
    ]);
  }

  it.each([
    ["fixed", {}],
    ["open", { token: "new" }],
  ] as const)(
    "judges a top-level rule on a group row whose stored %s tier decides its label",
    async (tier, kept) => {
      registerRowRules();
      const data: Doc = {
        meta: { tier: "open", label: "new" },
        token: "new",
      };
      await update(data, { meta: { tier, label: "old" }, token: "old" });
      // The row's label is refused where its stored tier is "fixed", so it stays "old" and the
      // token's rule refuses the entry the write leaves.
      expect(data).toEqual({
        meta: tier === "fixed" ? {} : { label: "new" },
        ...kept,
      });
    }
  );

  it.each(["fixed", "open"] as const)(
    "pairs a row sent with an id with the stored row at its place where no stored row has one, stored %s",
    async tier => {
      registerRowRules();
      // Rows stored before rows were given ids: the row sent at a place is the row stored there.
      const data: Doc = {
        lines: [{ id: "client-id", tier: "open", label: "new" }],
      };
      await update(data, { lines: [{ tier, label: "old" }] });
      expect(data).toEqual({
        lines: [
          tier === "fixed"
            ? { id: "client-id" }
            : { id: "client-id", label: "new" },
        ],
      });
    }
  );

  it.each(["fixed", "open"] as const)(
    "pairs a stored list without ids by place with every entry counted, the second row stored %s",
    async tier => {
      registerRowRules();
      // An entry that is no row sits first in the list sent: the row after it is the stored row
      // at the same place, the second, as the save restores it, not the first stored row.
      const data: Doc = {
        lines: ["not a row", { tier: "open", label: "new" }],
      };
      await update(data, {
        lines: [
          { tier: "open", label: "a" },
          { tier, label: "old" },
        ],
      });
      expect(data).toEqual({
        lines: ["not a row", tier === "fixed" ? {} : { label: "new" }],
      });
    }
  );
});

describe("ruleEntryAfterWrite", () => {
  it("lays the write over the stored entry, field by field", () => {
    expect(
      ruleEntryAfterWrite({
        stored: { a: 1, b: { x: 1 }, c: 3 },
        change: { b: { y: 2 }, d: 4 },
      })
    ).toEqual({ a: 1, b: { y: 2 }, c: 3, d: 4 });
  });

  it("is the write alone where there is no stored entry", () => {
    expect(ruleEntryAfterWrite({ change: { a: 1 } })).toEqual({ a: 1 });
  });

  it("is a detached copy of both", () => {
    const stored = { group: { x: 1 } };
    const change = { list: [{ y: 2 }] };
    const after = ruleEntryAfterWrite({ stored, change });
    (after.group as Doc).x = 9;
    (after.list as Doc[])[0].y = 9;
    expect(stored).toEqual({ group: { x: 1 } });
    expect(change).toEqual({ list: [{ y: 2 }] });
  });
});
