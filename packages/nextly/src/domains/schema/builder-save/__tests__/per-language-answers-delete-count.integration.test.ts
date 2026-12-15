/**
 * A push's delete answer for a field kept per language counts the entries it deletes just before
 * its statements, and refuses at the delete threshold.
 *
 * The push has asked the same before it changed anything (`refusePerLanguageDeletes`), over the
 * entries as they stood then. Entries written without a default-language value while the push ran
 * are deleted by the same statements, so they are counted here: at the threshold or past it the
 * step refuses, saying that the rest of the change was applied, and every entry stays. The
 * threshold is lowered through the environment, so a handful of entries reaches it.
 *
 * Over tables of this file's own, on every dialect this run reaches.
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FieldDefinition } from "../../../../schemas/dynamic-collections";
import type { DatabaseInstance } from "../../../../types/database-operations";
import {
  LOCK_DIALECTS,
  lockWorld,
  type LockWorld,
} from "../../pipeline/__tests__/helpers/schema-lock-world";
import { formatEventId } from "../../pipeline/resolution/types";
import { settleKeptPerLanguage } from "../per-language-answers";

const MAIN = "pld_posts";
const COMPANION = "pld_posts_locales";

describe.each(LOCK_DIALECTS)(
  "a push's delete answer for a field kept per language (%s)",
  dialect => {
    let world: LockWorld;
    let adapter: DrizzleAdapter;
    const q = (name: string) =>
      dialect === "mysql" ? `\`${name}\`` : `"${name}"`;
    const id = dialect === "mysql" ? "varchar(36)" : "text";
    const code = dialect === "mysql" ? "varchar(16)" : "text";

    beforeEach(async () => {
      world = await lockWorld(dialect);
      adapter = await world.connect();
      await world.reset(adapter, [COMPANION, MAIN]);
      await adapter.executeQuery(
        `CREATE TABLE ${q(MAIN)} (${q("id")} ${id} PRIMARY KEY)`
      );
      await adapter.executeQuery(
        `CREATE TABLE ${q(COMPANION)} (${q("_parent")} ${id} NOT NULL, ${q("_locale")} ${code} NOT NULL, ${q("_updated_at")} ${code}, ${q("summary")} text)`
      );
      // One entry complete in English, the default language here, which no delete takes.
      await entry("kept", "Summary");
      // Three past the threshold below: the delete would take every one of them.
      vi.stubEnv("NEXTLY_DELETE_THRESHOLD", "3");
    });

    afterEach(async () => {
      vi.unstubAllEnvs();
      await world.reset(adapter, [COMPANION, MAIN]);
      await adapter.disconnect();
      await world.dispose();
    });

    /** An entry with its English row, holding `summary`. */
    async function entry(name: string, summary: string | null): Promise<void> {
      await adapter.executeQuery(
        `INSERT INTO ${q(MAIN)} (${q("id")}) VALUES ('${name}')`
      );
      await adapter.executeQuery(
        `INSERT INTO ${q(COMPANION)} (${q("_parent")}, ${q("_locale")}, ${q("summary")}) VALUES ('${name}', 'en', ${summary === null ? "NULL" : `'${summary}'`})`
      );
    }

    const entries = async () =>
      (
        await adapter.executeQuery<{ id: unknown }>(
          `SELECT ${q("id")} AS id FROM ${q(MAIN)}`
        )
      )
        .map(row => String(row.id))
        .sort();

    /** The push's settle of `summary` made required, answered with its entries' delete. */
    const settle = () =>
      settleKeptPerLanguage(
        {
          db: adapter.getDrizzle() as unknown as DatabaseInstance,
          dialect,
          entity: "collection",
        },
        {
          tableName: MAIN,
          localized: true,
          oldFields: [{ name: "summary", type: "text", localized: true }],
          newFields: [
            { name: "summary", type: "text", localized: true, required: true },
          ] as FieldDefinition[],
          eventResolutions: [
            {
              kind: "delete_nonconforming",
              eventId: formatEventId(
                "add_not_null_with_nulls",
                MAIN,
                "summary"
              ),
            },
          ],
          legacy: undefined,
          fills: undefined,
          rowFills: undefined,
          renameResolutions: undefined,
        }
      );

    it("refuses where the entries it deletes have reached the threshold, and every entry stays", async () => {
      // Two the push counted, under the threshold, and one written while it ran.
      for (const name of ["one", "two", "three"]) await entry(name, null);

      await expect(settle()).rejects.toMatchObject({
        code: "NEXTLY_MIGRATION_APPLY_FAILED",
        publicMessage:
          'No row was deleted: there are now 3 rows with no value for "summary" in the default ' +
          'language ("en"), and deleting 3 or more at once is not allowed. The rest of this ' +
          "change was applied. Give those rows a value first, or fill them with one instead of " +
          "deleting them, then save again.",
      });
      expect(await entries()).toEqual(["kept", "one", "three", "two"]);
    });

    it("deletes the entries with no English value where they are under the threshold", async () => {
      for (const name of ["one", "two"]) await entry(name, null);

      await settle();
      expect(await entries()).toEqual(["kept"]);
    });
  }
);
