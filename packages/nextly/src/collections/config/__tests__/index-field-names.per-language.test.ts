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
