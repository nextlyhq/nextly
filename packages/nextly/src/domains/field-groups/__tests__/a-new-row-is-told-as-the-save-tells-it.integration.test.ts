/**
 * One rule tells a new field-group row from a stored one (`rowStanding`), and the save that writes
 * them tells them apart in its own code. A publish's check fills a new row's defaults by the rule,
 * the save fills them by its own telling, so the two must agree: this table sends each kind of
 * instance in a save and compares what the save made of it with what the rule says.
 *
 * Each instance leaves `mark` unset, whose default is "new"; every stored instance holds "stored".
 * The save's telling is what `mark` reads after it; the rule's is whether `withNewRowDefaults`
 * fills it, against the document as it stood.
 */
// Set before the harness boots: signing API keys reads it once.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import type { FieldConfig } from "../../../collections/fields/types";
import {
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  text,
} from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { withNewRowDefaults } from "../field-group-write-access";

import { documentRequests, type Doc } from "./helpers/document-requests";

const MAKER = "rows-maker";
const marked = () => text({ name: "mark", defaultValue: "new" });
const tile = defineFieldGroup({
  slug: "tile",
  fields: [
    text({ name: "words" }),
    marked(),
    // Stored in a table of its own, under the tile's row.
    fieldGroup({ name: "nested", component: "dot" }),
  ],
});
const slab = defineFieldGroup({
  slug: "slab",
  fields: [text({ name: "words" }), marked()],
});
const dot = defineFieldGroup({
  slug: "dot",
  fields: [text({ name: "words" }), marked()],
});
const documentFields = [
  text({ name: "title" }),
  fieldGroup({ name: "one", component: "tile" }),
  fieldGroup({ name: "several", components: ["tile", "slab"] }),
  fieldGroup({ name: "list", component: "tile", repeatable: true }),
  // A list of rows of several kinds.
  fieldGroup({
    name: "blocks",
    components: ["tile", "slab"],
    repeatable: true,
  }),
];

type Path = readonly (string | number)[];
const at = (value: unknown, path: Path): unknown =>
  path.reduce<unknown>((here, step) => {
    const level =
      Array.isArray(here) && typeof step === "string" ? here[0] : here;
    return level === null || typeof level !== "object"
      ? undefined
      : (level as Record<string | number, unknown>)[step];
  }, value);

/** What each case sends over the stored document, and where its instance's `mark` is read. */
const cases: {
  name: string;
  sends: (stored: Doc) => Doc;
  mark: Path;
  is: "new" | "stored";
}[] = [
  {
    name: "a list row under its stored id",
    sends: s => ({ list: [{ id: at(s, ["list", 0, "id"]), words: "w" }] }),
    mark: ["list", 0, "mark"],
    is: "stored",
  },
  {
    name: "a list row under a fresh id",
    sends: s => ({
      list: [at(s, ["list", 0]), { id: randomUUID(), words: "w" }],
    }),
    mark: ["list", 1, "mark"],
    is: "new",
  },
  {
    name: "a list row without an id",
    sends: s => ({ list: [at(s, ["list", 0]), { words: "w" }] }),
    mark: ["list", 1, "mark"],
    is: "new",
  },
  {
    name: "one field group's instance under its stored id",
    sends: s => ({ one: { id: at(s, ["one", "id"]), words: "w" } }),
    mark: ["one", "mark"],
    is: "stored",
  },
  {
    name: "one field group's instance under another id",
    sends: () => ({ one: { id: randomUUID(), words: "w" } }),
    mark: ["one", "mark"],
    is: "stored",
  },
  {
    name: "one field group's instance without an id",
    sends: () => ({ one: { words: "w" } }),
    mark: ["one", "mark"],
    is: "stored",
  },
  {
    name: "the stored kind without an id",
    sends: () => ({ several: { _componentType: "tile", words: "w" } }),
    mark: ["several", "mark"],
    is: "stored",
  },
  {
    name: "the stored kind under a new id",
    sends: () => ({
      several: { id: randomUUID(), _componentType: "tile", words: "w" },
    }),
    mark: ["several", "mark"],
    is: "new",
  },
  {
    name: "another kind under the stored id",
    sends: s => ({
      several: {
        id: at(s, ["several", "id"]),
        _componentType: "slab",
        words: "w",
      },
    }),
    mark: ["several", "mark"],
    is: "new",
  },
  {
    name: "another kind without an id",
    sends: () => ({ several: { _componentType: "slab", words: "w" } }),
    mark: ["several", "mark"],
    is: "new",
  },
  {
    name: "a block under its stored id",
    sends: s => ({
      blocks: [
        { id: at(s, ["blocks", 0, "id"]), _componentType: "tile", words: "w" },
      ],
    }),
    mark: ["blocks", 0, "mark"],
    is: "stored",
  },
  {
    name: "a block of another kind beside a stored one",
    sends: s => ({
      blocks: [
        at(s, ["blocks", 0]),
        { id: randomUUID(), _componentType: "slab", words: "w" },
      ],
    }),
    mark: ["blocks", 1, "mark"],
    is: "new",
  },
  {
    name: "a block without an id beside a stored one",
    sends: s => ({
      blocks: [at(s, ["blocks", 0]), { _componentType: "tile", words: "w" }],
    }),
    mark: ["blocks", 1, "mark"],
    is: "new",
  },
  {
    name: "a block of another kind under the stored id",
    sends: s => ({
      blocks: [
        { id: at(s, ["blocks", 0, "id"]), _componentType: "slab", words: "w" },
      ],
    }),
    mark: ["blocks", 0, "mark"],
    is: "new",
  },
  {
    name: "a nested instance under a stored one, without an id",
    sends: s => ({
      one: { id: at(s, ["one", "id"]), nested: { words: "w" } },
    }),
    mark: ["one", "nested", "mark"],
    is: "stored",
  },
  {
    name: "a nested instance under a new one",
    sends: () => ({
      several: {
        id: randomUUID(),
        _componentType: "tile",
        words: "w",
        nested: { words: "w" },
      },
    }),
    mark: ["several", "nested", "mark"],
    is: "new",
  },
];

describeEachDialect("a new row is told as the save tells it", dialect => {
  let t: TestNextly;
  let by: Awaited<ReturnType<typeof documentRequests>>;

  beforeAll(async () => {
    t = await createTestNextly({
      dialect,
      fieldGroups: [tile, slab, dot],
      collections: [
        defineCollection({ slug: "rows_pages", fields: documentFields }),
      ],
    });
    await superAdminUser(t, MAKER);
  }, 120_000);

  beforeEach(async () => {
    by = await documentRequests(t, MAKER);
  });

  afterAll(async () => {
    await t?.destroy();
  });

  it.each(cases)("$name", async ({ sends, mark, is }) => {
    const storedOne = { words: "s", mark: "stored" };
    const created = await by.ok(
      by.send("POST", "collections/rows_pages/entries?depth=0", {
        title: "one",
        one: { ...storedOne, nested: storedOne },
        several: { _componentType: "tile", ...storedOne },
        list: [storedOne],
        blocks: [{ _componentType: "tile", ...storedOne }],
      })
    );
    const path = `collections/rows_pages/entries/${String(created.id)}`;
    const stored = await by.ok(by.send("GET", `${path}?depth=0`));
    const sent = sends(stored);

    // The rule's telling, against the document as it stood.
    const filled = await withNewRowDefaults({
      document: sent,
      stored: () => Promise.resolve(stored),
      fields: documentFields as unknown as FieldConfig[],
      fieldGroupFields: new Map(
        [tile, slab, dot].map(group => [
          group.slug,
          group.fields as unknown as FieldConfig[],
        ])
      ),
    });
    // The rule fills `mark` on a new row alone.
    const ruleSaysNew = at(filled, mark) === "new";

    // The save's telling: what it left in `mark`.
    await by.ok(
      by.send("PATCH", `${path}?depth=0`, { ...sent, _overwrite: true })
    );
    const saved = await by.ok(by.send("GET", `${path}?depth=0`));

    // Read as it is: a stored row keeps "stored", a new one takes "new"; a row the save dropped,
    // or any other value, is neither.
    expect({ ruleSaysNew, saved: at(saved, mark) }).toEqual({
      ruleSaysNew: is === "new",
      saved: is,
    });
  });
});
