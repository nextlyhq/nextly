/**
 * A version that records no language holds a group or a repeater without the texts translated
 * inside it. "Restore…" lists such a field with the reason and doesn't offer it, on a site with one
 * language and with several, and offers every field whose texts the version holds: the same values
 * the restore on the server leaves out and restores.
 */
import type { FieldConfig } from "nextly/config";
import { describe, expect, it } from "vitest";

import {
  TEXTS_RECORDED_FIELDS,
  WITH_TEXTS,
  WITHOUT_TEXTS,
} from "../../../../../../nextly/src/domains/versions/__tests__/helpers/texts-recorded-cases";
import { restorePlan } from "../restore-plan";

const text = (name: string) => ({ name, type: "text" });
const fields = [
  ...TEXTS_RECORDED_FIELDS,
  {
    name: "zone",
    type: "group",
    fields: [
      { name: "size", type: "number" },
      {
        name: "part",
        type: "component",
        components: ["quote", "note"],
        componentSchemas: {
          quote: { fields: [text("words")] },
          note: { fields: [text("other")] },
        },
      },
    ],
  },
  {
    name: "hero",
    type: "component",
    component: "quote",
    componentFields: [text("words")],
  },
  // The one component inside holds no text.
  {
    name: "scale",
    type: "group",
    fields: [
      { name: "size", type: "number" },
      {
        name: "part",
        type: "component",
        components: ["weight"],
        componentSchemas: {
          weight: { fields: [{ name: "size", type: "number" }] },
        },
      },
    ],
  },
] as unknown as FieldConfig[];
const quote = { _componentType: "quote", id: "q" };
const unknown = { _componentType: "removed", id: "r" };

/** Today's values: each differs from every value a case holds. */
const today = Object.fromEntries(fields.map(field => [field.name, "today"]));

describe.each([
  { site: "one language", translatable: undefined, editorLocale: undefined },
  {
    site: "several languages",
    translatable: new Set<string>(),
    editorLocale: "en",
  },
])("on a site with $site", ({ translatable, editorLocale }) => {
  const row = (
    name: string,
    value: unknown,
    versionLocale: string | null = null
  ) =>
    restorePlan({
      fields,
      snapshot: { [name]: value },
      current: today,
      dirty: new Set(),
      withheld: [],
      canEdit: () => true,
      ...(translatable ? { translatable } : {}),
      ...(editorLocale ? { editorLocale } : {}),
      versionLocale,
    }).find(each => each.name === name);

  it.each([
    ...WITHOUT_TEXTS,
    { name: "zone", value: { size: 1, part: quote } },
    // A text of another kind than its own is none of its texts.
    { name: "zone", value: { size: 1, part: { ...quote, other: "then" } } },
    { name: "zone", value: { size: 1, part: unknown } },
    { name: "zone", value: { size: 1, part: null } },
    { name: "zone", value: { size: 1 } },
  ])("lists $name held as $value, and doesn't offer it", ({ name, value }) => {
    const listed = row(name, value);

    expect(listed).toMatchObject({
      chosen: false,
      reason: "This version doesn't hold this field's texts",
    });
    expect(listed).not.toHaveProperty("value");
  });

  it.each([
    ...WITH_TEXTS,
    { name: "zone", value: { size: 1, part: { ...quote, words: "then" } } },
    { name: "zone", value: { size: 1, part: { ...unknown, other: "then" } } },
    { name: "zone", value: { size: 1, part: [] } },
    { name: "scale", value: { size: 1 } },
    { name: "scale", value: { size: 1, part: null } },
    // The field itself is empty in the version: it is offered as empty.
    { name: "box", value: null },
    { name: "lines", value: null },
    { name: "hero", value: null },
  ])("offers $name held as $value", ({ name, value }) => {
    expect(row(name, value)).toMatchObject({ chosen: true });
  });

  it("offers a group without its texts from a version that names its language", () => {
    expect(row("box", { size: 1 }, "en")).toMatchObject({ chosen: true });
  });
});
