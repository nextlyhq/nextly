/**
 * A translated child of a group with no name removed from a localized Single.
 *
 * The child's column lives on the translations table, which the Single's main-table ALTER must
 * never name: the ALTER plans from the fields whose columns sit on the row, with the translatable
 * ones left out, so a removed child is dropped from the companion and reaches no statement about
 * the main table. The plausible broken normalizer classifies which fields are translatable from
 * the declared list alone — the group with no name hides its child there — so the removed child
 * stays in the ALTER input and the save plans `DROP COLUMN` against a main table that has no
 * such column, which the database refuses.
 *
 * The group reaches the stored fields as the Builder's history holds it: the Single APIs take
 * named fields at the top level, so the save that removes the child names the fields beside the
 * group, and the group sits in what is stored.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { dispatchSingles } from "../../../dispatcher/handlers/single-dispatcher";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";

/** A field every language shares: its column stays on the main table. */
const HEADING = { name: "heading", type: "text", localized: false };
/** The Single's stored history: the translated child inside the group with no name. */
const STORED = [
  HEADING,
  { type: "group", fields: [{ name: "subtitle", type: "text" }] },
];
/**
 * Fails with what the handler answered where it refused: every Single handler answers with a
 * `Response`, its status the outcome.
 */
async function expectAnswered(answer: unknown): Promise<void> {
  const response = answer as Response;
  expect(response.status, await response.clone().text()).toBeLessThan(400);
}

/** The save that removes the child, naming the fields beside the group. */
const WITHOUT_CHILD = [HEADING];

describeEachDialect(
  "a translated child of a group with no name removed from a localized Single",
  (dialect: TestDialect) => {
    let current: TestNextly;
    const q = (name: string) =>
      dialect === "mysql" ? `\`${name}\`` : `"${name}"`;

    beforeEach(async () => {
      // The Builder's saves run their migrations in development only.
      vi.stubEnv("NODE_ENV", "development");
      current = await createTestNextly({
        dialect,
        collections: [],
        localization: { locales: ["en", "es"], defaultLocale: "en" },
      });
    });

    afterEach(async () => {
      await current.destroy();
      vi.unstubAllEnvs();
    });

    async function query<T>(sql: string): Promise<T[]> {
      return (
        current.adapter as unknown as {
          executeQuery<R>(statement: string): Promise<R[]>;
        }
      ).executeQuery<T>(sql);
    }

    /** A table's column names, as the database reports them. */
    async function columnsOf(table: string): Promise<string[]> {
      if (dialect === "sqlite") {
        const rows = await query<{ name: string }>(
          `PRAGMA table_info(${q(table)})`
        );
        return rows.map(row => row.name);
      }
      const rows = await query<{ name: string }>(
        dialect === "mysql"
          ? `SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '${table}'`
          : `SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = '${table}'`
      );
      return rows.map(row => row.name);
    }

    /**
     * A localized Single whose translated `subtitle` was declared inside the group with no name:
     * added under its own name first, then the stored history rewritten the way the group holds
     * it, so the fields the save reads the change from carry the child inside the group.
     */
    async function seedSingle(): Promise<void> {
      const created = await dispatchSingles(
        "createSingle",
        {},
        {
          slug: "hero",
          label: "Hero",
          localized: true,
          fields: [HEADING],
        }
      );
      await expectAnswered(created);
      const added = await dispatchSingles(
        "updateSingleSchema",
        { slug: "hero" },
        {
          fields: [HEADING, { name: "subtitle", type: "text" }],
        }
      );
      await expectAnswered(added);
      // The child is stored per language, with no column of the main table; the shared field is
      // the main table's.
      expect(await columnsOf("single_hero")).toContain("heading");
      expect(await columnsOf("single_hero")).not.toContain("subtitle");
      expect(await columnsOf("single_hero_locales")).toContain("subtitle");

      // The history the save is planned from: the child inside the group with no name, as the
      // group lays it out on the row. Written as JSON, the way the row keeps its fields.
      await query(
        `UPDATE ${q("dynamic_singles")} SET ${q("fields")} = '${JSON.stringify(
          STORED
        ).replace(/'/g, "''")}' WHERE ${q("slug")} = 'hero'`
      );
    }

    it("the save drops no main-table column and succeeds", async () => {
      await seedSingle();

      // Outside development the save runs the statements it planned for the main table itself,
      // where in development the migration file it writes is run instead.
      vi.stubEnv("NODE_ENV", "test");
      const saved = await dispatchSingles(
        "updateSingleSchema",
        { slug: "hero" },
        { fields: WITHOUT_CHILD }
      );

      // The save did not stop at a drop the main table refuses: it was never asked for the
      // child's column. `heading` is still there, `subtitle` never was.
      await expectAnswered(saved);
      // The apply reports a statement the database refused as the row's state, not as a refusal.
      const answer = (await (saved as Response).clone().json()) as {
        item?: { migrationStatus?: string };
      };
      expect(answer.item?.migrationStatus, JSON.stringify(answer)).toBe(
        "applied"
      );
      const main = await columnsOf("single_hero");
      expect(main).toContain("heading");
      expect(main).not.toContain("subtitle");
    });
  }
);
