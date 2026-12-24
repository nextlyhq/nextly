/**
 * `nextly migrate`'s data-loss judgement names a pending file's drop of a Single column an earlier
 * release made under the wrong name: a translated field's `_c` left on the main table while the
 * field is read from its translations table. A file `nextly migrate:create` writes on a site whose
 * history began with `migrate:baseline` drops it, and the operator is asked, or refused, about a
 * column nothing else explains.
 *
 * The earlier release's tables are made by a first file from the production helpers: today's main
 * table from the push's own builder and DDL emitter, its translations table from the companion
 * builder, and `_intro` added beside them, holding a value written by hand. A second file drops
 * `_intro`. Without consent and with nobody to ask, the run is refused naming the column and why;
 * at a terminal the listing names it before the question; with no declared Single owning it, the
 * column is listed as before. Nothing changes in any case.
 */
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { deriveCompanionSpec } from "../../../domains/i18n/migration/derive-companion-spec";
import { buildCompanionCreateOnlySql } from "../../../domains/i18n/migration/generate-up";
import { ensureSchemaEventsTable } from "../../../domains/schema/events/schema-events-ddl";
import { NO_CONSENT } from "../../../domains/schema/migrate/data-loss-consent";
import {
  LOCK_DIALECTS,
  lockWorld,
  type LockWorld,
} from "../../../domains/schema/pipeline/__tests__/helpers/schema-lock-world";
import { emitDdl } from "../../../domains/schema/pipeline/ddl-emitter";
import { buildDesiredTableFromFields } from "../../../domains/schema/pipeline/diff/build-from-fields";
import { generateSQL } from "../../../domains/schema/pipeline/sql-templates";
import { resolveSingleTableName } from "../../../domains/singles/services/resolve-single-table-name";
import { NextlyError } from "../../../errors/nextly-error";
import type { DeclaredSingle } from "../../../init/underscored-single-columns";
import { createLogger } from "../../utils/logger";
import { migrateCore } from "../migrate";

// Written for per-language storage as every installation runs it (`storage-layout`): `Intro` is
// translated, so its column is on the translations table and never on the main table.
perLanguageStorageSuite();

const logger = createLogger({ quiet: true });

describe.each(LOCK_DIALECTS)(
  "nextly migrate dropping a Single column an earlier release made under the wrong name (%s)",
  dialect => {
    const P = `usc_${randomBytes(3).toString("hex")}`;
    const ABOUT: DeclaredSingle = {
      slug: `${P}-about`,
      fields: [{ name: "Intro", type: "text" }],
    };
    const table = resolveSingleTableName(ABOUT);
    let seq = 0;
    let world: LockWorld;
    let adapter: DrizzleAdapter;
    let migrationsDir: string;

    beforeEach(async () => {
      world = await lockWorld(dialect, { fresh: true });
      adapter = await world.connect();
      migrationsDir = mkdtempSync(join(tmpdir(), "nextly-underscored-single-"));
      // Nextly's own tables first, then the earlier release's, then the drop still to run.
      await migrate();
      file(earlierReleaseTables());
      expect((await migrate()).applied).toBe(1);
      file([
        generateSQL(
          {
            type: "drop_column",
            tableName: table,
            columnName: "_intro",
            columnType: "text",
          },
          dialect
        ),
      ]);
    }, 180_000);

    afterEach(async () => {
      await adapter.disconnect();
      rmSync(migrationsDir, { recursive: true, force: true });
      await world.dispose();
    }, 60_000);

    /** The Single's tables as the earlier release left them, `_intro` holding a hand-written value. */
    function earlierReleaseTables(): string[] {
      const fields = (ABOUT.fields ?? []) as unknown as Parameters<
        typeof buildDesiredTableFromFields
      >[1];
      const main = buildDesiredTableFromFields(table, fields, dialect, {
        builtBy: "codeFirst",
        hasStatus: false,
        localized: true,
      });
      const translations = deriveCompanionSpec({
        slug: ABOUT.slug,
        dbName: table,
        fields: (ABOUT.fields ?? []) as unknown as Parameters<
          typeof deriveCompanionSpec
        >[0]["fields"],
        dialect,
        defaultLocale: "en",
        collectionLocalized: true,
        builtBy: "codeFirst",
      });
      if (translations === null) throw new Error("Intro is not translated");
      const title = main.columns.find(column => column.name === "title");
      if (title === undefined) throw new Error(`${table} has no title`);
      return [
        ...emitDdl([{ type: "add_table", table: main }], dialect),
        // Each statement is ended by `file`, so the builder's own end is left off.
        buildCompanionCreateOnlySql(translations).replace(/;$/, ""),
        ...emitDdl(
          [
            {
              type: "add_column",
              tableName: table,
              column: { ...title, name: "_intro", nullable: true },
            },
          ],
          dialect
        ),
        `INSERT INTO ${table} (id, title, slug, _intro) VALUES ('00000000-0000-4000-8000-000000000001', 'About', 'about', 'Written by hand')`,
      ];
    }

    function migrate(
      extra: {
        interactive?: boolean;
        printed?: string[];
        declaredSingles?: readonly DeclaredSingle[];
      } = {}
    ) {
      return migrateCore({
        extensionSchema: undefined,
        dialect,
        db: adapter.getDrizzle(),
        adapter: adapter as never,
        migrationsDir,
        logger:
          extra.printed === undefined
            ? logger
            : {
                ...logger,
                warn: (line: string) => {
                  extra.printed?.push(line);
                },
              },
        lockMode: "wait",
        lockWaitMs: 30_000,
        consent: NO_CONSENT,
        interactive: extra.interactive ?? false,
        // A person at the terminal who answers no.
        askToDelete: () => Promise.resolve(false),
        ensureLedger: () => ensureSchemaEventsTable(adapter),
        ...(extra.declaredSingles === undefined
          ? {}
          : { declaredSingles: extra.declaredSingles }),
      });
    }

    /** A hand-written migration file, after the ones before it. */
    function file(up: string[]): void {
      seq += 1;
      const name = `20261223_${String(seq).padStart(6, "0")}_${P}`;
      writeFileSync(
        join(migrationsDir, `${name}.sql`),
        `-- Migration: ${name}\n\n-- UP\n${up.map(s => `${s};`).join("\n")}\n\n-- DOWN\n`,
        "utf8"
      );
    }

    /** The run's refusal message, checking `_intro` and its value are still there after it. */
    async function refusal(
      run: () => Promise<unknown>,
      code?: string
    ): Promise<string> {
      const error = await run().then(
        () => undefined,
        (thrown: unknown) => thrown
      );
      if (code === undefined) expect(NextlyError.is(error)).toBe(true);
      else expect(error).toMatchObject({ code });
      const rows = await adapter.executeQuery<{ intro: unknown }>(
        `SELECT _intro AS intro FROM ${table}`
      );
      expect(rows.map(row => row.intro)).toEqual(["Written by hand"]);
      return error instanceof Error
        ? NextlyError.is(error)
          ? error.publicMessage
          : error.message
        : String(error);
    }

    it("refuses naming the column as one an earlier release made under the wrong name", async () => {
      const message = await refusal(() =>
        migrate({ declaredSingles: [ABOUT] })
      );

      // A file's column drop is listed without a count of its values.
      expect(message).toContain(`column ${table}._intro: `);
      expect(message).toContain("under the wrong name");
      expect(message).toContain(`${table}_locales.intro`);
    }, 120_000);

    it("names it in the listing at a terminal, before asking", async () => {
      const printed: string[] = [];

      await refusal(
        () =>
          migrate({
            interactive: true,
            printed,
            declaredSingles: [ABOUT],
          }),
        "DATA_LOSS_DECLINED"
      );

      const line = printed.find(entry => entry.includes(`${table}._intro`));
      expect(line).toContain("under the wrong name");
    }, 120_000);

    it("lists the column as before where no declared Single's field left it", async () => {
      const message = await refusal(() => migrate());

      expect(message).toContain(`column ${table}._intro\n`);
      expect(message).not.toContain("under the wrong name");
    }, 120_000);
  }
);
