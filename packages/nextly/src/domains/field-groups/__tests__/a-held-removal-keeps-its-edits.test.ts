/**
 * A held change that removes an instance holding a value the writer may not change keeps the
 * instance (`keepDeniedFieldGroupsInDraft`). The removal is judged on the live instance, which the
 * publish removes; the instance kept is the one the held change holds, under the live id, so what
 * the change already edited in it stays.
 */
import { afterEach, describe, expect, it } from "vitest";

import type { FieldConfig } from "../../../collections/fields/types";
import {
  clearFieldFunctions,
  registerFieldFunctions,
} from "../../../shared/lib/field-level-registry";
import { keepDeniedFieldGroupsInDraft } from "../field-group-write-access";

afterEach(() => {
  clearFieldFunctions();
});

const fields = [
  { name: "lead", type: "component", components: ["quote"] },
] as unknown as FieldConfig[];
const quoteFields = [
  { name: "words", type: "text" },
  { name: "shut", type: "text" },
] as unknown as FieldConfig[];
const quote = (more: Record<string, unknown>) => ({
  id: "q1",
  _componentType: "quote",
  ...more,
});

describe("a held removal its guarded value refuses", () => {
  it("keeps the instance as the held change holds it", async () => {
    // `shut` may not be changed by this writer.
    registerFieldFunctions("fieldGroup", "quote", [
      { name: "shut", access: { update: () => false } },
    ] as never);
    const draft: Record<string, unknown> = { lead: null };
    await keepDeniedFieldGroupsInDraft({
      draft,
      replaces: { lead: quote({ words: "edited", shut: "kept" }) },
      live: { lead: quote({ words: "published", shut: "kept" }) },
      names: ["lead"],
      fields,
      fieldGroupFields: new Map([["quote", quoteFields]]),
      access: {
        overrideAccess: false,
        user: { id: "u1" },
        grants: () => Promise.resolve({ permissions: [], roles: [] }),
      } as never,
    });
    expect(draft.lead).toEqual(quote({ words: "edited", shut: "kept" }));
  });

  // A nested field group is kept the same way, inside the instance the change holds.
  it("keeps a nested instance as the held change holds it", async () => {
    registerFieldFunctions("fieldGroup", "badge", [
      { name: "shut", access: { update: () => false } },
    ] as never);
    const cardFields = [
      { name: "title", type: "text" },
      { name: "badge", type: "component", component: "badge" },
    ] as unknown as FieldConfig[];
    const badge = (words: string) => ({ id: "b1", words, shut: "kept" });
    const draft: Record<string, unknown> = {
      lead: { id: "c1", title: "t", badge: null },
    };
    await keepDeniedFieldGroupsInDraft({
      draft,
      replaces: { lead: { id: "c1", title: "t", badge: badge("edited") } },
      live: { lead: { id: "c1", title: "t", badge: badge("published") } },
      names: ["lead"],
      fields: [
        { name: "lead", type: "component", component: "card" },
      ] as unknown as FieldConfig[],
      fieldGroupFields: new Map([
        ["card", cardFields],
        ["badge", quoteFields],
      ]),
      access: {
        overrideAccess: false,
        user: { id: "u1" },
        grants: () => Promise.resolve({ permissions: [], roles: [] }),
      } as never,
    });
    expect((draft.lead as Record<string, unknown>).badge).toEqual(
      badge("edited")
    );
  });

  // In a list, a row held without an id is a new row, never a stored one: each stored row a
  // removal keeps is put back as itself.
  it("puts back each stored row of a list as itself, not a new row held without an id", async () => {
    registerFieldFunctions("fieldGroup", "quote", [
      { name: "shut", access: { update: () => false } },
    ] as never);
    const listFields = [
      { name: "rows", type: "component", component: "quote", repeatable: true },
    ] as unknown as FieldConfig[];
    const a = { id: "a", words: "first a", shut: "kept a" };
    const b = { id: "b", words: "first b", shut: "kept b" };
    const draft: Record<string, unknown> = { rows: null };
    await keepDeniedFieldGroupsInDraft({
      draft,
      // Somebody allowed held the list as one new row, sent without an id.
      replaces: { rows: [{ words: "new", shut: "theirs" }] },
      live: { rows: [a, b] },
      names: ["rows"],
      fields: listFields,
      fieldGroupFields: new Map([["quote", quoteFields]]),
      access: {
        overrideAccess: false,
        user: { id: "u1" },
        grants: () => Promise.resolve({ permissions: [], roles: [] }),
      } as never,
    });
    // Two rows, each the stored one with its own content, not the held new row twice.
    const rows = draft.rows as Record<string, unknown>[];
    expect(rows.map(({ id, words }) => ({ id, words }))).toEqual([
      { id: "a", words: "first a" },
      { id: "b", words: "first b" },
    ]);
  });

  // In a list, a stored row the update's own pass put back is held as the held change holds it
  // where the change holds that row by its id; a row the change holds without an id is a new row,
  // so the stored one stays as live.
  it.each([
    [
      "holds it by its id",
      { id: "a", words: "edited a", shut: "kept a" },
      "edited a",
    ],
    ["holds a row without an id", { words: "new", shut: "theirs" }, "first a"],
  ])(
    "puts back a list's stored row where the change %s",
    async (_how, heldRow, words) => {
      registerFieldFunctions("fieldGroup", "quote", [
        { name: "shut", access: { update: () => false } },
      ] as never);
      const listFields = [
        {
          name: "rows",
          type: "component",
          component: "quote",
          repeatable: true,
        },
      ] as unknown as FieldConfig[];
      const a = { id: "a", words: "first a", shut: "kept a" };
      // The update's pass put the live row back where the writer dropped it.
      const draft: Record<string, unknown> = { rows: [a] };
      await keepDeniedFieldGroupsInDraft({
        draft,
        replaces: { rows: [heldRow] },
        live: { rows: [a] },
        putBack: { ids: new Set(["a"]), inline: new Map() },
        names: ["rows"],
        fields: listFields,
        fieldGroupFields: new Map([["quote", quoteFields]]),
        access: {
          overrideAccess: false,
          user: { id: "u1" },
          grants: () => Promise.resolve({ permissions: [], roles: [] }),
        } as never,
      });
      const rows = draft.rows as Record<string, unknown>[];
      expect(rows.map(row => ({ id: row.id, words: row.words }))).toEqual([
        { id: "a", words },
      ]);
    }
  );
});
