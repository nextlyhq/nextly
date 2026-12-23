/**
 * Finding and naming the Single columns an earlier release stored with a leading underscore.
 *
 * These pin which columns are compared (a capital-first top-level field whose column today's
 * builder puts on the Single's main table), which live tables are read (the declared Singles'
 * own, in one read, and none when nothing is compared), the two findings, the warning's words, and
 * the hint the drift refusal and the development start's confirmation share. Every case that
 * expects a column to be left alone carries a column that IS found beside it, so an empty result
 * from a check that never ran cannot pass for a column correctly ignored.
 */
import { describe, expect, it, vi } from "vitest";

import { perLanguageStorageSuite } from "../../__tests__/storage-layout";
import {
  type DeclaredSingle,
  findUnderscoredSingleColumns,
  formatUnderscoredSingleColumnsWarning,
  type LiveColumnNames,
  strandedDropReason,
  underscoredColumnHint,
  type UnderscoredSingleColumn,
} from "../underscored-single-columns";

// Written for per-language storage as every installation runs it (`storage-layout`): a translated
// field's column is on the translations table, which is what the translated cases below rely on.
perLanguageStorageSuite();

/** The live columns of each table, keyed and spelled as `liveColumnNames` gives them. */
function liveTables(tables: Record<string, string[]>): LiveColumnNames {
  return new Map(
    Object.entries(tables).map(([table, columns]) => [table, new Set(columns)])
  );
}

/** A live read answering from `tables`, recording what it was asked. */
function reader(tables: Record<string, string[]>) {
  return vi.fn((_names: string[]) => Promise.resolve(liveTables(tables)));
}

// A number field always stores on the main table: no number is translated unless marked so.
const VISIT_COUNT = { name: "VisitCount", type: "number" };
const VISIT_COUNT_FOUND: UnderscoredSingleColumn = {
  table: "single_site_settings",
  field: "VisitCount",
  column: "visit_count",
  underscored: "_visit_count",
  kind: "fixable",
};

function siteSettings(fields: readonly unknown[]): DeclaredSingle {
  return { slug: "site-settings", fields };
}

describe("findUnderscoredSingleColumns", () => {
  it("finds a column stored with a leading underscore whose unprefixed name is absent", async () => {
    const read = reader({
      single_site_settings: ["id", "updated_at", "_site_title"],
    });

    const found = await findUnderscoredSingleColumns(
      // A text field kept out of translation, so its column is on the main table.
      [siteSettings([{ name: "SiteTitle", type: "text", localized: false }])],
      "sqlite",
      read
    );

    expect(found).toEqual([
      {
        table: "single_site_settings",
        field: "SiteTitle",
        column: "site_title",
        underscored: "_site_title",
        kind: "fixable",
      },
    ]);
    // The table is the one the Single is stored in, its slug folded as every reader folds it.
    expect(read).toHaveBeenCalledWith(["single_site_settings"]);
  });

  it("names both columns as a conflict where the two names stand together", async () => {
    const found = await findUnderscoredSingleColumns(
      [siteSettings([VISIT_COUNT])],
      "postgresql",
      reader({
        single_site_settings: ["id", "visit_count", "_visit_count"],
      })
    );

    expect(found).toEqual([{ ...VISIT_COUNT_FOUND, kind: "conflict" }]);
  });

  it("reads every compared Single's table in one call", async () => {
    const read = reader({
      single_site_settings: ["id", "_visit_count"],
      single_brand: ["id", "brand_name", "_brand_name"],
    });

    const found = await findUnderscoredSingleColumns(
      [
        siteSettings([VISIT_COUNT]),
        {
          slug: "brand",
          fields: [{ name: "BrandName", type: "text", localized: false }],
        },
      ],
      "mysql",
      read
    );

    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(["single_site_settings", "single_brand"]);
    expect(found).toEqual([
      VISIT_COUNT_FOUND,
      {
        table: "single_brand",
        field: "BrandName",
        column: "brand_name",
        underscored: "_brand_name",
        kind: "conflict",
      },
    ]);
  });

  it("names the table a Single stores under its dbName", async () => {
    const read = reader({ single_brand_settings: ["id", "_visit_count"] });

    const found = await findUnderscoredSingleColumns(
      [
        {
          slug: "site-settings",
          dbName: "brand_settings",
          fields: [VISIT_COUNT],
        },
      ],
      "sqlite",
      read
    );

    expect(read).toHaveBeenCalledWith(["single_brand_settings"]);
    expect(found).toEqual([
      { ...VISIT_COUNT_FOUND, table: "single_brand_settings" },
    ]);
  });

  it("leaves a field whose name starts in lower case alone", async () => {
    // The earlier conversion gave a leading underscore only to a name starting with a capital, so
    // `_tagline` beside a field `tagline` is not one it made.
    const found = await findUnderscoredSingleColumns(
      [siteSettings([{ name: "tagline", type: "number" }, VISIT_COUNT])],
      "sqlite",
      reader({ single_site_settings: ["id", "_tagline", "_visit_count"] })
    );

    expect(found).toEqual([VISIT_COUNT_FOUND]);
  });

  it("finds a translated field's values stranded in an underscored column on the main table", async () => {
    const read = reader({
      single_site_settings: ["id", "_hero_text", "_price", "_visit_count"],
    });

    const found = await findUnderscoredSingleColumns(
      [
        siteSettings([
          // Text is translated unless marked otherwise; a number is when marked so.
          { name: "HeroText", type: "text" },
          { name: "Price", type: "number", localized: true },
          VISIT_COUNT,
        ]),
      ],
      "sqlite",
      read
    );

    // Read from the translations table, so stranded rather than one to rename on the main table.
    expect(found).toEqual([
      {
        table: "single_site_settings",
        field: "HeroText",
        column: "hero_text",
        underscored: "_hero_text",
        kind: "stranded",
        translationsTable: "single_site_settings_locales",
      },
      {
        table: "single_site_settings",
        field: "Price",
        column: "price",
        underscored: "_price",
        kind: "stranded",
        translationsTable: "single_site_settings_locales",
      },
      VISIT_COUNT_FOUND,
    ]);
    // Only the main table is read: the stranded column is there.
    expect(read).toHaveBeenCalledWith(["single_site_settings"]);
  });

  it("reports nothing stranded where the main table holds no underscored column", async () => {
    const found = await findUnderscoredSingleColumns(
      [siteSettings([{ name: "HeroText", type: "text" }, VISIT_COUNT])],
      "sqlite",
      reader({ single_site_settings: ["id", "_visit_count"] })
    );

    expect(found).toEqual([VISIT_COUNT_FOUND]);
  });

  it("leaves a translated field whose name starts in lower case alone", async () => {
    const found = await findUnderscoredSingleColumns(
      [siteSettings([{ name: "heroText", type: "text" }, VISIT_COUNT])],
      "sqlite",
      reader({ single_site_settings: ["id", "_hero_text", "_visit_count"] })
    );

    expect(found).toEqual([VISIT_COUNT_FOUND]);
  });

  it("leaves a field that keeps no column on the row alone", async () => {
    const found = await findUnderscoredSingleColumns(
      [
        siteSettings([
          { name: "Shown", type: "number", virtual: true },
          VISIT_COUNT,
        ]),
      ],
      "sqlite",
      reader({ single_site_settings: ["id", "_shown", "_visit_count"] })
    );

    expect(found).toEqual([VISIT_COUNT_FOUND]);
  });

  it("leaves a field alone whose underscored name is a column today's table declares itself", async () => {
    // Every Single's table carries the system column `_revision`, so a field `Revision` stands
    // beside it by design, on a table no earlier release touched.
    const found = await findUnderscoredSingleColumns(
      [siteSettings([{ name: "Revision", type: "number" }, VISIT_COUNT])],
      "sqlite",
      reader({
        single_site_settings: ["id", "revision", "_revision", "_visit_count"],
      })
    );

    expect(found).toEqual([VISIT_COUNT_FOUND]);
  });

  it("compares only the declared Singles' tables, so a Schema Builder Single's is never named", async () => {
    // A Single made in the Schema Builder is not in the configuration. Its table is in what the
    // database returns here, holding the same pattern, and is still not reported.
    const read = reader({
      single_site_settings: ["id", "_visit_count"],
      single_builder_page: ["id", "_visit_count"],
    });

    const found = await findUnderscoredSingleColumns(
      [siteSettings([VISIT_COUNT])],
      "sqlite",
      read
    );

    expect(read).toHaveBeenCalledWith(["single_site_settings"]);
    expect(found).toEqual([VISIT_COUNT_FOUND]);
  });

  it("reads nothing when no declared Single has a capital-first field", async () => {
    const read = reader({ single_home: ["id", "_headline"] });

    const found = await findUnderscoredSingleColumns(
      [{ slug: "home", fields: [{ name: "headline", type: "number" }] }],
      "sqlite",
      read
    );

    expect(found).toEqual([]);
    expect(read).not.toHaveBeenCalled();
  });

  it("reads nothing when no capital-first field keeps a column on either table", async () => {
    const read = reader({ single_home: ["id", "_shown"] });

    const found = await findUnderscoredSingleColumns(
      [
        {
          slug: "home",
          fields: [{ name: "Shown", type: "number", virtual: true }],
        },
      ],
      "sqlite",
      read
    );

    expect(found).toEqual([]);
    expect(read).not.toHaveBeenCalled();
  });

  it("reports nothing for a table the database does not have", async () => {
    const found = await findUnderscoredSingleColumns(
      [siteSettings([VISIT_COUNT])],
      "sqlite",
      reader({})
    );

    expect(found).toEqual([]);
  });
});

describe("formatUnderscoredSingleColumnsWarning", () => {
  const fixable: UnderscoredSingleColumn = {
    table: "single_site_settings",
    field: "SiteTitle",
    column: "site_title",
    underscored: "_site_title",
    kind: "fixable",
  };
  const conflict: UnderscoredSingleColumn = {
    table: "single_brand",
    field: "BrandName",
    column: "brand_name",
    underscored: "_brand_name",
    kind: "conflict",
  };

  it("names each column, its field, and the name it must be renamed to", () => {
    const warning = formatUnderscoredSingleColumnsWarning([fixable]);

    expect(warning).toMatch(/^\[nextly\] /);
    expect(warning).toContain("leading underscore");
    expect(warning).toContain(
      '  single_site_settings._site_title  (field "SiteTitle"; read as site_title)'
    );
    expect(warning).toContain("renamed");
    expect(warning).toContain("under the migration lock");
    // A table with nothing in conflict gets no conflict section.
    expect(warning).not.toContain("both exist");
  });

  it("names both columns of a conflict and says to keep the one holding the values", () => {
    const warning = formatUnderscoredSingleColumnsWarning([conflict]);

    expect(warning).toContain(
      '  single_brand.brand_name and single_brand._brand_name both exist  (field "BrandName"; read as brand_name)'
    );
    expect(warning).toContain("holds your values");
    // Nothing here is one a rename could fix.
    expect(warning).not.toContain("under the migration lock");
  });

  it("names a translated field's column made under the wrong name, and what to check before a drop", () => {
    const warning = formatUnderscoredSingleColumnsWarning([
      {
        table: "single_site_settings",
        field: "HeroText",
        column: "hero_text",
        underscored: "_hero_text",
        kind: "stranded",
        translationsTable: "single_site_settings_locales",
      },
    ]);

    expect(warning).toContain(
      '  single_site_settings._hero_text  (field "HeroText"; read from single_site_settings_locales.hero_text)'
    );
    expect(warning).toContain("under the wrong name");
    expect(warning).toContain("never wrote to");
    expect(warning).toContain("before agreeing to drop");
    expect(warning).toContain("under the migration lock");
    // Nextly never wrote to the column, so the warning claims no values in it.
    expect(warning).not.toContain("only copy");
    // Nothing here is one to rename or to choose between.
    expect(warning).not.toContain("both exist");
    expect(warning).not.toContain('"read as"');
  });

  it("says it changed nothing and names no command to run", () => {
    const warning = formatUnderscoredSingleColumnsWarning([fixable, conflict]);

    expect(warning).toContain("single_site_settings._site_title");
    expect(warning).toContain("single_brand._brand_name");
    expect(warning).toContain("Nothing was changed.");
    expect(warning).not.toMatch(/`nextly [a-z]/);
  });
});

describe("strandedDropReason", () => {
  const reasonOf = strandedDropReason(
    [
      siteSettings([
        { name: "HeroText", type: "text" },
        { name: "heroBlurb", type: "text" },
        VISIT_COUNT,
      ]),
    ],
    "sqlite"
  );

  it("names a dropped column as one an earlier release made under the wrong name for a translated field", () => {
    const reason = reasonOf("single_site_settings", "_hero_text");

    expect(reason).toContain('"HeroText"');
    expect(reason).toContain("single_site_settings_locales.hero_text");
    expect(reason).toContain("under the wrong name");
    expect(reason).toContain("check it for values");
  });

  it.each([
    // The field's column is on the main table: that pair is a rename, not values never moved.
    [
      "a main-table field's underscored column",
      "single_site_settings",
      "_visit_count",
    ],
    ["the translated field's own name", "single_site_settings", "hero_text"],
    [
      "a lower-case-first field's underscored name",
      "single_site_settings",
      "_hero_blurb",
    ],
    [
      "the same name on a table no declared Single has",
      "single_builder_page",
      "_hero_text",
    ],
  ])("says nothing of %s", (_what, table, column) => {
    expect(reasonOf(table, column)).toBe(undefined);
  });
});

describe("underscoredColumnHint", () => {
  it("names a Single's column standing with the leading underscore an earlier release gave it", () => {
    const hint = underscoredColumnHint({
      table: "single_site_settings",
      expected: "site_title",
      standing: "_site_title",
    });

    expect(hint).toContain("single_site_settings._site_title");
    expect(hint).toContain("site_title");
    expect(hint).toContain("leading underscore");
  });

  it.each([
    ["a pair on a collection's table", "dc_posts", "body", "_body"],
    ["a pair the other way round", "single_home", "_headline", "headline"],
    ["two unrelated names", "single_home", "headline", "_title"],
  ])("says nothing of %s", (_what, table, expected, standing) => {
    expect(underscoredColumnHint({ table, expected, standing })).toBe(
      undefined
    );
  });
});
