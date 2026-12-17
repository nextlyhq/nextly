/**
 * `media`'s admin thumbnail and main color columns reach a database created
 * before they existed, on every dialect, and an upload then records them.
 *
 * A fresh database proves nothing: the push that creates it always had the
 * columns. So each test builds Nextly's tables with the real `migrateCore`,
 * puts `media` back in the shape the earlier release left (none of the three
 * columns, and a record stored then), and upgrades it the two ways an install
 * upgrades: `nextly migrate`, whose engine is `migrateCore`, and a
 * development boot, which hands `migrateCore` its own deps.
 *
 * Each must add the three columns, keep the earlier record with none of them
 * set, plan nothing that drops or rewrites `media`, and a second run must plan
 * nothing at all. An image uploaded after the upgrade records all three.
 */
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { migrateCore } from "../../../cli/commands/migrate";
import { createLogger } from "../../../cli/utils/logger";
import { migrateAtDevBoot } from "../../../init/boot-apply";
import { MediaService } from "../../../services/media";
import {
  initializeMediaStorage,
  resetMediaStorage,
} from "../../../storage/storage";
import { resolveRegistryNameFromCatalog } from "../../field-groups/storage/resolve-storage-names";
import { ensureSchemaEventsTable } from "../../schema/events/schema-events-ddl";
import { planCoreReconcile } from "../../schema/migrate/core-reconcile";
import { pluginMigrationArgs } from "../../schema/migrate/plugin/run-plugin-migrations";
import {
  LOCK_DIALECTS,
  lockWorld,
  type LockWorld,
} from "../../schema/pipeline/__tests__/helpers/schema-lock-world";

const COLUMNS = ["main_color", "thumbnail_320_url", "thumbnail_96_url"];
const logger = createLogger({ quiet: true });
/** A quiet logger for the media service the upload goes through. */
const serviceLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/** Rows from a raw query, whichever shape the dialect's driver returns. */
function rowsOf(result: unknown): Record<string, unknown>[] {
  const list = Array.isArray(result)
    ? result
    : ((result as { rows?: unknown[] }).rows ?? []);
  const rows = Array.isArray(list[0]) ? (list[0] as unknown[]) : list;
  return rows as Record<string, unknown>[];
}

/** The column names the database itself reports on `media`. */
async function liveColumns(adapter: DrizzleAdapter): Promise<string[]> {
  const sql =
    adapter.dialect === "postgresql"
      ? `SELECT column_name AS name FROM information_schema.columns WHERE table_name = 'media'`
      : adapter.dialect === "mysql"
        ? `SELECT column_name AS name FROM information_schema.columns
           WHERE table_schema = DATABASE() AND table_name = 'media'`
        : `SELECT name FROM pragma_table_info('media')`;
  return rowsOf(await adapter.executeQuery(sql))
    .map(row => String(row.name ?? row.NAME ?? row.COLUMN_NAME ?? ""))
    .sort();
}

/** Put `media` back in the shape a release before the admin thumbnails left. */
async function removeTheColumns(adapter: DrizzleAdapter): Promise<void> {
  for (const column of COLUMNS) {
    await adapter.executeQuery(
      adapter.dialect === "mysql"
        ? `ALTER TABLE media DROP COLUMN ${column}`
        : `ALTER TABLE "media" DROP COLUMN "${column}"`
    );
  }
}

/** What the core reconcile would run now, without running it. */
async function plannedStatements(adapter: DrizzleAdapter): Promise<string[]> {
  const plan = await planCoreReconcile({
    db: adapter.getDrizzle(),
    dialect: adapter.dialect,
    fieldGroupRegistryTable: await resolveRegistryNameFromCatalog(adapter),
  });
  return plan.statements;
}

describe.each(LOCK_DIALECTS)(
  "media's admin thumbnail columns on an existing %s database",
  dialect => {
    let world: LockWorld;
    let adapter: DrizzleAdapter;
    let migrationsDir: string;
    let uploads: string;
    let earlier: string;

    /** `nextly migrate`'s engine, as the command hands it its deps. */
    function migrate() {
      return migrateCore({
        extensionSchema: undefined,
        dialect,
        db: adapter.getDrizzle(),
        adapter: adapter as never,
        migrationsDir,
        logger,
        lockMode: "wait",
        lockWaitMs: 30_000,
        ensureLedger: () => ensureSchemaEventsTable(adapter),
      });
    }

    /** The development boot's migrate step, as the boot hands it its deps. */
    async function devBoot() {
      return migrateAtDevBoot({
        migrateCore,
        adapter,
        extensionSchema: undefined,
        pluginMigrations: await pluginMigrationArgs([]),
        migrationsDir,
        logger,
        label: "[test]",
      });
    }

    /** What the database holds for a record, read raw. */
    async function recordOf(id: string): Promise<Record<string, unknown>> {
      const [row] = rowsOf(
        await adapter.executeQuery(`SELECT * FROM media WHERE id = '${id}'`)
      );
      return row;
    }

    beforeEach(async () => {
      world = await lockWorld(dialect, { fresh: true });
      adapter = await world.connect();
      migrationsDir = mkdtempSync(join(tmpdir(), "nextly-media-thumbs-"));
      uploads = mkdtempSync(join(tmpdir(), "nextly-media-thumbs-files-"));
      await migrate();
      // The control: a database the current release builds has all three,
      // so "the upgrade added them" is a claim about what the removal undid.
      for (const column of COLUMNS) {
        expect(await liveColumns(adapter)).toContain(column);
      }
      await removeTheColumns(adapter);
      for (const column of COLUMNS) {
        expect(await liveColumns(adapter)).not.toContain(column);
      }
      earlier = randomUUID();
      await adapter.executeQuery(
        `INSERT INTO media (id, filename, original_filename, mime_type, size, url, thumbnail_url, uploaded_at, updated_at)
         VALUES ('${earlier}', 'earlier.png', 'earlier.png', 'image/png', 5, '/uploads/earlier.png', '/uploads/thumb_earlier.png', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
      );
    }, 120_000);

    afterEach(async () => {
      resetMediaStorage();
      await adapter.disconnect();
      rmSync(migrationsDir, { recursive: true, force: true });
      rmSync(uploads, { recursive: true, force: true });
      await world.dispose();
    }, 60_000);

    it("plans the three columns, and nothing that drops or rewrites media", async () => {
      const planned = await plannedStatements(adapter);

      for (const column of COLUMNS) {
        expect(
          planned.some(s => s.includes(column) && /add/i.test(s)),
          `the upgrade adds media.${column}`
        ).toBe(true);
      }
      for (const statement of planned) {
        expect(statement).not.toMatch(/drop table|drop column/i);
      }
    }, 60_000);

    it("gains them through nextly migrate, keeps the earlier record, and an upload then records them", async () => {
      const result = await migrate();

      expect(result.coreChanged).toBe(true);
      for (const column of COLUMNS) {
        expect(await liveColumns(adapter)).toContain(column);
      }
      const before = await recordOf(earlier);
      expect(before?.filename).toBe("earlier.png");
      expect(before?.thumbnail_url).toBe("/uploads/thumb_earlier.png");
      for (const column of COLUMNS) {
        expect(before?.[column] ?? null).toBeNull();
      }
      expect(await plannedStatements(adapter)).toEqual([]);
      expect((await migrate()).coreChanged).toBe(false);

      initializeMediaStorage({
        local: { uploadDir: uploads, publicPath: "/uploads" },
      });
      const file = await sharp({
        create: { width: 800, height: 500, channels: 3, background: "#2a5fc4" },
      })
        .png()
        .toBuffer();
      const uploaded = await new MediaService(
        adapter,
        serviceLogger
      ).uploadMedia({
        file,
        filename: "after.png",
        // Uploaded by the site itself: no account.
        uploadedBy: null,
        mimeType: "image/png",
        size: file.length,
      });
      expect(uploaded.success).toBe(true);
      const after = await recordOf(uploaded.data!.id);
      expect(after?.thumbnail_96_url).toMatch(/thumb_96_after\.webp$/);
      expect(after?.thumbnail_320_url).toMatch(/thumb_320_after\.webp$/);
      expect(after?.main_color).toMatch(/^#[0-9a-f]{6}$/);
    }, 120_000);

    it("gains them through a development boot, and a second boot plans nothing", async () => {
      await devBoot();

      for (const column of COLUMNS) {
        expect(await liveColumns(adapter)).toContain(column);
      }
      expect((await recordOf(earlier))?.filename).toBe("earlier.png");
      expect(await plannedStatements(adapter)).toEqual([]);
      expect((await devBoot()).coreChanged).toBe(false);
    }, 120_000);
  }
);
