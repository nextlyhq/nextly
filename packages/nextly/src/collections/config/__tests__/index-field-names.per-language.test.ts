/**
 * A declared index on a text field, on the storage layout every installation runs: text fields
 * kept per language, in the entity's `_locales` table, whether or not the collection is
 * translated (`perLanguageStorageSuite`).
 *
 * The schema build leaves such a field's column off the main table, so it refuses an index on it.
 * Collection validation must refuse it with the same rule, where the collection is defined, rather
 * than accept it and leave every `migrate:create`, `db:sync` and start after it to fail. The
 * refusal says why a collection that is not translated has the field per language, and how to keep
 * a key on the main table.
 */
import { describe, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { buildDesiredTableFromFields } from "../../../domains/schema/pipeline/diff/build-from-fields";
import type { CollectionConfig } from "../define-collection";
import { validateCollectionConfig } from "../validate-config";

perLanguageStorageSuite();

/** The reason a schema build refused, read from the validation error. */
function refusal(build: () => unknown): string {
  try {
    build();
  } catch (error) {
    const data = (error as { publicData?: { errors?: { message: string }[] } })
      .publicData;
    return data?.errors?.map(e => e.message).join("\n") ?? String(error);
  }
  return "";
}

const accountField = (localized?: boolean) =>
  localized === undefined
    ? { name: "account", type: "text" }
    : { name: "account", type: "text", localized };

function indexErrors(config: {
  localized?: boolean;
  fieldLocalized?: boolean;
}) {
  return validateCollectionConfig({
    slug: "watches",
    ...(config.localized === undefined ? {} : { localized: config.localized }),
    fields: [
      accountField(config.fieldLocalized),
      { name: "n", type: "number" },
    ],
    indexes: [{ fields: ["account", "n"] }],
  } as unknown as CollectionConfig).errors.filter(error =>
    error.path.startsWith("indexes[0].fields")
  );
}

function build(fieldLocalized?: boolean) {
  return buildDesiredTableFromFields(
    "dc_watches",
    [accountField(fieldLocalized), { name: "n", type: "number" }],
    "postgresql",
    {
      builtBy: "codeFirst",
      localized: true,
      indexes: [{ fields: ["account", "n"] }],
    }
  );
}

describe("an index on a text field of a collection that is not translated", () => {
  it("is refused where the collection is defined, as the build refuses it", () => {
    for (const localized of [undefined, false]) {
      const errors = indexErrors({ localized });
      expect(errors, String(localized)).toHaveLength(1);
      expect(errors[0]).toMatchObject({
        path: "indexes[0].fields[0]",
        code: "INDEX_FIELD_UNKNOWN",
      });
    }
    expect(refusal(() => build())).toBe(indexErrors({})[0].message);
  });

  it("says every site keeps text fields per language and how to keep a key on the table", () => {
    const [error] = indexErrors({});
    expect(error.message).toContain('"account"');
    expect(error.message).toContain("_locales");
    expect(error.message).toContain(
      "Every site keeps its text fields (text, textarea, rich text, email, code) per language, a collection that is not translated included."
    );
    expect(error.message).toContain('add localized: false to "account"');
  });

  it("is accepted, and built on the main table, once the key says localized: false", () => {
    expect(indexErrors({ fieldLocalized: false })).toEqual([]);
    const table = build(false);
    expect(
      table.indexes
        ?.filter(index => index.columns.length > 1)
        .map(index => index.columns)
    ).toEqual([["account", "n"]]);
  });
});

describe("an index on a text field of a translated collection", () => {
  it("is refused with the same message", () => {
    const [error] = indexErrors({ localized: true });
    expect(error.message).toBe(indexErrors({})[0].message);
  });
});

/** The index refusal for `field`, indexed alone in a collection that is not translated. */
function refusalFor(field: Record<string, unknown>): string | undefined {
  return validateCollectionConfig({
    slug: "watches",
    fields: [field],
    indexes: [{ fields: [field.name] }],
  } as unknown as CollectionConfig).errors.find(error =>
    error.path.startsWith("indexes[0].fields")
  )?.message;
}

describe("the fix the refusal names", () => {
  it("says a textarea, rich text or code key cannot be indexed even on the main table", () => {
    // `localized: false` keeps such a column on the main table, where the
    // build refuses it for its unbounded width: the advice says so rather
    // than promise an index the next step refuses.
    const message = refusalFor({ name: "notes", type: "textarea" });
    expect(message).toContain('add localized: false to "notes"');
    expect(message).toContain(
      "a textarea, rich text or code field has no bounded width, so no index can name it"
    );
    expect(
      refusal(() =>
        buildDesiredTableFromFields(
          "dc_watches",
          [{ name: "notes", type: "textarea", localized: false }],
          "mysql",
          { builtBy: "codeFirst", indexes: [{ fields: ["notes"] }] }
        )
      )
    ).toMatch(/cannot key/);
  });

  it("names the field's own localized: true rather than the text-field default", () => {
    const message = refusalFor({
      name: "price",
      type: "number",
      localized: true,
    });
    expect(message).toContain('"price", which says localized: true');
    expect(message).toContain(
      'change localized: true to localized: false on "price"'
    );
    expect(message).not.toContain("Every site keeps its text fields");
  });

  it("tells a text key that says localized: true to say localized: false, which the index then accepts", () => {
    // Removing the flag would leave a text field per language by default, so
    // the fix named is the value that keeps the column on the table.
    const message = refusalFor({
      name: "sku",
      type: "text",
      localized: true,
    });
    expect(message).toContain(
      'change localized: true to localized: false on "sku"'
    );
    expect(message).not.toContain("remove localized: true");
    expect(refusalFor({ name: "sku", type: "text" })).toBeDefined();
    expect(
      refusalFor({ name: "sku", type: "text", localized: false })
    ).toBeUndefined();
  });

  it("names a many-to-many marked localized: true as having no column at all", () => {
    // Its links are in a junction table in every language, so neither the
    // per-language reason nor its fix would be true of it.
    expect(
      refusalFor({
        name: "tags",
        type: "relationship",
        relationTo: "tags",
        localized: true,
        options: { relationType: "manyToMany" },
      })
    ).toBe(
      'Index names the field "tags", which materialises no column on this table.'
    );
  });
});
