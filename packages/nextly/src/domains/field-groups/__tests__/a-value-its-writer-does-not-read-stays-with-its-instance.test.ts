/**
 * What a save keeps of the values its writer does not read (`unreadBy`, `keepDeniedAtStoredOnUpdate`),
 * for an instance inside another held in a plain group, where the field groups declare read rules
 * alone: a value stays with the instance that holds it, told by the kinds its field offers and,
 * for a kind the field does not offer, by the kind and id the instance names. The field groups are
 * read once for the whole save.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { FieldConfig } from "../../../collections/fields/types";
import {
  clearFieldFunctions,
  registerFieldFunctions,
} from "../../../shared/lib/field-level-registry";
import {
  keepDeniedAtStoredOnUpdate,
  unreadBy,
} from "../field-group-write-access";

type Doc = Record<string, unknown>;

const fields = [
  {
    name: "box",
    type: "group",
    fields: [{ name: "card", type: "component", component: "card" }],
  },
] as unknown as FieldConfig[];
const access = {
  overrideAccess: false,
  user: { id: "u1" },
  grants: () => Promise.resolve({ permissions: [], roles: [] }),
} as never;
const entity = { kind: "collection", slug: "pages" } as const;

beforeEach(() => {
  registerFieldFunctions("fieldGroup", "quote", [
    { name: "note", access: { read: () => false } },
  ] as never);
});
afterEach(() => {
  clearFieldFunctions();
});

const inBox = (poly: unknown): Doc => ({ box: { card: { poly } } });
const quote = { _componentType: "quote", id: "a1", words: "q" };
const plain = { _componentType: "plain", id: "a1", words: "x" };

/** A save of `sent` over a stored quote holding a note, where the card offers `offered`. */
async function saved(offered: string[], sent: unknown) {
  const reads: string[] = [];
  const groups: Record<string, unknown[]> = {
    card: [{ name: "poly", type: "component", components: offered }],
    quote: [
      { name: "words", type: "text" },
      { name: "note", type: "text" },
    ],
    plain: [
      { name: "words", type: "text" },
      { name: "note", type: "text" },
    ],
  };
  const source = {
    getComponentFields: (slug: string) => {
      reads.push(slug);
      return Promise.resolve((groups[slug] ?? null) as FieldConfig[] | null);
    },
  };
  const stored = inBox({ ...quote, note: "kept" });
  const data = inBox(sent);
  const shared = { fields, source, access };
  await keepDeniedAtStoredOnUpdate({
    ...shared,
    data,
    stored,
    ownRules: () => Promise.resolve(),
    unread: await unreadBy({
      ...shared,
      entity,
      id: "e1",
      stored: () => Promise.resolve(stored),
    }),
  });
  const { poly } = (data.box as { card: Doc }).card;
  return { poly, reads: reads.sort() };
}

describe("a value its writer does not read", () => {
  it.each([
    ["the stored quote, by itself", quote],
    ["the stored quote, in a list of one", [quote]],
    ["the stored quote without its id, by itself", { ...quote, id: undefined }],
  ])("is kept in %s", async (_what, sent) => {
    const { poly } = await saved(["quote", "plain"], sent);
    expect([poly].flat()[0]).toMatchObject({ words: "q", note: "kept" });
  });

  it.each([
    ["under the stored id", plain],
    ["without an id", { ...plain, id: undefined }],
    ["in a list of one", [plain]],
  ])(
    "is left out of an instance of another kind, sent %s",
    async (_how, sent) => {
      const { poly } = await saved(["quote", "plain"], sent);
      expect(poly).toEqual(sent);
    }
  );

  it("is left out of an instance of another kind where the field no longer offers the stored one's", async () => {
    expect((await saved(["plain"], plain)).poly).toEqual(plain);
  });

  it.each([
    ["as a read gives it", {}],
    ["as it was read before", quote],
  ])(
    "stays in an instance of a kind the field no longer offers, sent %s",
    async (_how, sent) => {
      expect((await saved(["plain"], sent)).poly).toEqual({
        ...quote,
        note: "kept",
      });
    }
  );

  it.each([
    ["by itself", quote],
    ["in a list of one without its id", [{ ...quote, id: undefined }]],
  ])(
    "asks for each field group once, the instance sent %s",
    async (_how, sent) => {
      const { reads } = await saved(["quote", "plain"], sent);
      expect(reads).toEqual(["card", "plain", "quote"]);
    }
  );
});
