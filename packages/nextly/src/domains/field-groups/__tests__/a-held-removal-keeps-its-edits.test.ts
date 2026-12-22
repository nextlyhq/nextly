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
});
