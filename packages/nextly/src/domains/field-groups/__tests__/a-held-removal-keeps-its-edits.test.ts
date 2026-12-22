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
});
