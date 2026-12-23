/**
 * A collection's `db` options are checked where they are written.
 *
 * The write path reads them leniently: an `idType` it does not know generates
 * UUIDv4 ids, and an `allowIdOnCreate` that is not `true` discards the id a
 * caller supplies. So a value outside the offered set has to be refused when
 * the config is defined, or it is ignored in silence. `serial`, which a config
 * carried over from Payload holds, is refused with the alternative named.
 */
import { describe, expect, it } from "vitest";

import { text } from "../fields/helpers";

import { defineCollection, type CollectionConfig } from "./define-collection";
import { validateCollectionConfig } from "./validate-config";
import { configurationProblems } from "../../shared/lib/config-problems";

/** Every problem the configuration's load reports for these entities, as one text. */
const problemText = (entities: Parameters<typeof configurationProblems>[0]) =>
  configurationProblems(entities)
    .map(problem => `[${problem.code}] ${problem.path}: ${problem.message}`)
    .join("\n");

function errorsFor(db: unknown) {
  return validateCollectionConfig({
    slug: "orders",
    fields: [text({ name: "reference" })],
    db,
  } as CollectionConfig).errors;
}

describe("validateCollectionConfig: the address rule's options", () => {
  it("accepts every script's letters, Latin-only, and a fallback that is an address", () => {
    expect(errorsFor({ slugLetters: "any" })).toEqual([]);
    expect(errorsFor({ slugLetters: "latin", slugFallback: "page" })).toEqual(
      []
    );
    expect(errorsFor({ slugFallback: "صفحہ" })).toEqual([]);
  });

  it("refuses a misspelt letters value, which the write path would read as every script", () => {
    expect(errorsFor({ slugLetters: "ascii" })).toEqual([
      expect.objectContaining({
        path: "db.slugLetters",
        code: "DB_SLUG_LETTERS_INVALID",
        message: 'db.slugLetters must be "any" or "latin".',
      }),
    ]);
  });

  it("refuses a fallback the collection's rule would store differently, naming the one it would", () => {
    expect(errorsFor({ slugFallback: "My Page" })).toEqual([
      expect.objectContaining({
        path: "db.slugFallback",
        code: "DB_SLUG_FALLBACK_INVALID",
        message: expect.stringContaining('use "my-page"'),
      }),
    ]);
    expect(errorsFor({ slugLetters: "latin", slugFallback: "صفحہ" })).toEqual([
      expect.objectContaining({ code: "DB_SLUG_FALLBACK_INVALID" }),
    ]);
    expect(errorsFor({ slugFallback: "" })).toEqual([
      expect.objectContaining({ code: "DB_SLUG_FALLBACK_INVALID" }),
    ]);
    // One the write would refuse: a path the site keeps, or past the column.
    expect(errorsFor({ slugPaths: true, slugFallback: "admin" })).toEqual([
      expect.objectContaining({
        code: "DB_SLUG_FALLBACK_INVALID",
        message: expect.stringContaining("reserved"),
      }),
    ]);
    expect(
      errorsFor({ slugLetters: "latin", slugFallback: "a".repeat(256) })
    ).toEqual([
      expect.objectContaining({
        code: "DB_SLUG_FALLBACK_INVALID",
        message: expect.stringContaining("255"),
      }),
    ]);
  });
});

describe("validateCollectionConfig: db options", () => {
  it("accepts each offered id type, the id option, and no db options at all", () => {
    expect(errorsFor(undefined)).toEqual([]);
    expect(errorsFor({ idType: "uuid" })).toEqual([]);
    expect(errorsFor({ idType: "uuidv7", allowIdOnCreate: true })).toEqual([]);
    expect(errorsFor({ allowIdOnCreate: false })).toEqual([]);
  });

  it("refuses serial, naming the table keyed by col.serial() as the way to a sequential number", () => {
    const errors = errorsFor({ idType: "serial" });
    expect(errors).toEqual([
      expect.objectContaining({
        path: "db.idType",
        code: "DB_ID_TYPE_INVALID",
      }),
    ]);
    expect(errors[0]?.message).toContain('"serial" is not offered');
    expect(errors[0]?.message).toContain("col.serial()");
  });

  it("refuses any other id type, naming the value and the choices", () => {
    const errors = errorsFor({ idType: "uuid7" });
    expect(errors).toEqual([
      expect.objectContaining({
        path: "db.idType",
        code: "DB_ID_TYPE_INVALID",
      }),
    ]);
    expect(errors[0]?.message).toContain('"uuid7"');
    expect(errors[0]?.message).toContain('"uuid" or "uuidv7"');
    // A value that is not a string is named by its kind, a bigint included.
    expect(errorsFor({ idType: 7n })[0]?.message).toContain("got a bigint");
  });

  it("refuses an allowIdOnCreate that is not a boolean", () => {
    expect(errorsFor({ allowIdOnCreate: "true" })).toEqual([
      expect.objectContaining({
        path: "db.allowIdOnCreate",
        code: "DB_ALLOW_ID_ON_CREATE_INVALID",
      }),
    ]);
  });

  it("refuses a name that is not an option, a misspelling included", () => {
    // The write path reads `idType` and `allowIdOnCreate` alone, so either
    // name misspelt would leave the option at its default in silence.
    expect(errorsFor({ idTyp: "uuidv7", allowIDOnCreate: true })).toEqual([
      expect.objectContaining({
        path: "db.idTyp",
        code: "DB_OPTION_UNKNOWN",
        message: expect.stringContaining('"idType", "allowIdOnCreate"'),
      }),
      expect.objectContaining({
        path: "db.allowIDOnCreate",
        code: "DB_OPTION_UNKNOWN",
      }),
    ]);
  });

  it("refuses db options that are not an object", () => {
    expect(errorsFor("uuidv7")).toEqual([
      expect.objectContaining({ path: "db", code: "DB_OPTIONS_INVALID_TYPE" }),
    ]);
  });

  it("is reported for a collection declared through defineCollection, the entry every code-first collection goes through", () => {
    expect(
      problemText({
        collections: [
          defineCollection({
            slug: "orders",
            fields: [text({ name: "reference" })],
            db: { idType: "serial" } as unknown as CollectionConfig["db"],
          }),
        ],
      })
    ).toMatch(/DB_ID_TYPE_INVALID/);
  });
});
