/**
 * What a save's rules are read over. A field group's update rule on an instance held inline reads
 * the stored instance it is, with a refused field at its stored value, in whichever shape either
 * holds it; an instance put in place of another is read as it is sent, with nothing of the other.
 * The guard of rows sent without ids asks the entity's own rules over the entry the save builds
 * on, as the save itself does.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { FieldConfig } from "../../../collections/fields/types";
import {
  clearFieldFunctions,
  registerFieldFunctions,
} from "../../../shared/lib/field-level-registry";
import {
  applyInlineFieldGroupWriteAccess,
  keepDeniedAtStoredOnUpdate,
} from "../field-group-write-access";

type Doc = Record<string, unknown>;

const access = {
  overrideAccess: false,
  user: { id: "u1" },
  grants: () => Promise.resolve({ permissions: [], roles: [] }),
} as never;
const own = [
  { name: "mark", type: "text" },
  { name: "words", type: "text" },
] as unknown as FieldConfig[];
const source = {
  getComponentFields: () => Promise.resolve([...own]),
};

afterEach(() => {
  clearFieldFunctions();
});

describe("an instance held inline, judged by its update rules", () => {
  const fields = [
    {
      name: "box",
      type: "group",
      fields: [{ name: "lead", type: "component", components: ["a", "b"] }],
    },
  ] as unknown as FieldConfig[];
  const shut = (kind: string, id: string) => ({
    _componentType: kind,
    id,
    mark: "shut",
    words: "stored",
  });

  // This writer changes no mark, and sets the words of a `b` whose mark is not shut.
  beforeEach(() => {
    registerFieldFunctions("fieldGroup", "b", [
      { name: "mark", access: { update: () => false } },
      {
        name: "words",
        access: {
          update: ({ data }: { data?: Doc }) => data?.mark !== "shut",
        },
      },
    ] as never);
  });

  it.each([
    ["the stored one, both by itself", shut("b", "1"), false, "1", undefined],
    [
      "the stored one, stored in a list of one",
      [shut("b", "1")],
      false,
      "1",
      undefined,
    ],
    [
      "the stored one, sent in a list of one",
      shut("b", "1"),
      true,
      "1",
      undefined,
    ],
    ["put in place of another kind", shut("a", "1"), false, "1", "sent"],
    ["put in place of another of its kind", shut("b", "1"), false, "2", "sent"],
  ])(
    "is read over the stored instance only where it is that one: %s",
    async (_what, stored, inList, id, words) => {
      const sent = { _componentType: "b", id, words: "sent" };
      const data: Doc = { box: { lead: inList ? [sent] : sent } };
      await applyInlineFieldGroupWriteAccess({
        data,
        fields,
        source,
        operation: "update",
        access,
        stored: { box: { lead: stored } },
      });
      const { lead } = data.box as { lead: Doc | Doc[] };
      expect([lead].flat()[0].words).toBe(words);
    }
  );
});

describe("rows sent without ids, guarded by a field group's create rules", () => {
  const fields = [
    { name: "lock", type: "text" },
    { name: "parts", type: "component", component: "part", repeatable: true },
  ] as unknown as FieldConfig[];

  it.each([
    ["fixed", "leaves out a field the entity's rules refuse", undefined],
    ["open", "asks for the rows' ids", "VALIDATION_ERROR"],
  ])(
    "are judged over the entry the save builds on, its lock %s: %s",
    async (lock, _what, code) => {
      registerFieldFunctions("fieldGroup", "part", [
        { name: "mark", access: { create: () => false } },
      ] as never);
      const data: Doc = { parts: [{ mark: "m", words: "w" }] };
      const save = keepDeniedAtStoredOnUpdate({
        data,
        // The live lock is the other one, so only the entry's decides.
        stored: {
          lock: lock === "fixed" ? "open" : "fixed",
          parts: [{ id: "p1", mark: "m", words: "w" }],
        },
        entry: { lock, parts: [{ id: "p1", mark: "m", words: "w" }] },
        fields,
        source,
        access,
        // The entity's own rule: its parts are not changed while its lock is fixed.
        ownRules: (document, entry) => {
          if (entry.lock === "fixed") delete document.parts;
          return Promise.resolve();
        },
      });
      if (code === undefined) {
        await save;
        expect(data).toEqual({});
      } else {
        await expect(save).rejects.toMatchObject({ code });
      }
    }
  );
});
