/**
 * An inline instance whose standing against the stored document is unknown, held in a container
 * given as JSON text (as a hook may give it, and as the walk opens it), is judged by its field
 * group's create rules and its update rules both: neither is skipped. One in a container given as
 * an object is told against the stored document, and the stored one is judged by its update rules.
 */
import { afterEach, describe, expect, it } from "vitest";

import type { FieldConfig } from "../../../collections/fields/types";
import {
  clearFieldFunctions,
  registerFieldFunctions,
} from "../../../shared/lib/field-level-registry";
import { applyInlineFieldGroupWriteAccess } from "../field-group-write-access";

afterEach(() => {
  clearFieldFunctions();
});

const fields = [
  {
    name: "box",
    type: "group",
    fields: [{ name: "lead", type: "component", components: ["quote"] }],
  },
] as unknown as FieldConfig[];
const quoteFields = [
  { name: "words", type: "text" },
  { name: "shut", type: "text" },
  { name: "seal", type: "text" },
] as unknown as FieldConfig[];
const source = {
  getComponentFields: (slug: string) =>
    Promise.resolve(slug === "quote" ? [...quoteFields] : null),
};
const access = {
  overrideAccess: false,
  user: { id: "u1" },
  grants: () => Promise.resolve({ permissions: [], roles: [] }),
} as never;
const quote = (more: Record<string, unknown>) => ({
  id: "q1",
  _componentType: "quote",
  words: "w",
  ...more,
});

describe("an inline instance in a container given as JSON text", () => {
  // `shut` may not be changed by this writer, and `seal` not set on a new quote.
  const rules = () =>
    registerFieldFunctions("fieldGroup", "quote", [
      { name: "shut", access: { update: () => false } },
      { name: "seal", access: { create: () => false } },
    ] as never);
  const stored = { box: { lead: [quote({ shut: "kept", seal: "s" })] } };

  it.each([
    ["as JSON text", (box: unknown) => JSON.stringify(box)],
    ["as an object", (box: unknown) => box],
  ] as const)(
    "judges the stored quote's update rules on a container given %s",
    async (_how, give) => {
      rules();
      const data: Record<string, unknown> = {
        box: give({ lead: [quote({ shut: "changed", seal: "s" })] }),
      };
      await applyInlineFieldGroupWriteAccess({
        data,
        fields,
        source,
        operation: "update",
        access,
        stored,
      });
      const box = (
        typeof data.box === "string" ? JSON.parse(data.box) : data.box
      ) as { lead: Record<string, unknown>[] };
      // The changed value its update rule keeps from the writer is not written.
      expect(box.lead[0].shut).toBeUndefined();
      expect(box.lead[0].words).toBe("w");
    }
  );
});
