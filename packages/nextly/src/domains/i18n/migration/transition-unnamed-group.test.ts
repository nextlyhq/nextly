/**
 * A translated field inside a group with no name is moved into the translations table when its
 * entity is made translated, as the entity's own translated fields are. A group with no name is
 * layout only: the fields it holds are stored on the row. The plausible broken planner reads the
 * top-level fields alone, so the child keeps its value on the row while reads look for it in the
 * translations table.
 */
import { describe, expect, it } from "vitest";

import { buildCompanionTransitionStatements } from "./reconcile-companion";

// The group has no name, which the planner's field type does not describe: a stored schema holds it.
const fields = [
  { name: "heading", type: "text" },
  { type: "group", fields: [{ name: "subtitle", type: "text" }] },
] as unknown as Parameters<
  typeof buildCompanionTransitionStatements
>[0]["newFields"];

describe("making an entity with a group with no name translated", () => {
  it("moves the group's translated field into the translations table", () => {
    const { statements } = buildCompanionTransitionStatements({
      builtBy: "collection",
      slug: "posts",
      kind: "collection",
      tableName: "dc_posts",
      dialect: "sqlite",
      defaultLocale: "en",
      status: false,
      wasStatus: false,
      wasLocalized: false,
      isLocalized: true,
      oldFields: fields,
      newFields: fields,
      companionExists: false,
    });
    const sql = statements.join("\n");

    // The companion holds a column for it, and its value on the row is copied there.
    const created = statements.find(
      s => s.startsWith("CREATE TABLE") && s.includes(`"dc_posts_locales"`)
    );
    expect(created).toContain(`"subtitle"`);
    expect(sql).toMatch(/INSERT INTO "dc_posts_locales"[^;]*"subtitle"/);
  });
});
