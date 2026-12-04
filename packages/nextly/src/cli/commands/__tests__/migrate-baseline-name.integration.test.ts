/**
 * `nextly migrate:baseline` names its migration and snapshot in the one style every migration
 * file is named in (`file-names.test.ts`): the UTC time, then the name in lower-case words joined
 * by single underscores, whatever name it is given. The baseline reads the database it adopts, so
 * it is driven here, on every configured dialect, rather than beside the other writers.
 *
 * The expected names are written out, so a baseline that named its files in a style of its own
 * cannot agree with itself.
 */
import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { defineCollection, text } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createLogger } from "../../utils/logger";
import { baselineCore } from "../migrate-baseline";

// This file's own collection, so its table is its own.
const COLLECTION = "mbn_posts";

describe.each(getConfiguredTestDialects())(
  "migrate:baseline names its files in the one style (%s)",
  dialect => {
    let t: TestNextly | undefined;
    let basePath = "";

    beforeEach(async () => {
      basePath = await mkdtemp(join(tmpdir(), "nextly-baseline-name-"));
      t = await createTestNextly({
        dialect,
        basePath,
        db: { migrationsDir: "./migrations", uiSchemaFile: "./ui-schema.json" },
        collections: [
          defineCollection({
            slug: COLLECTION,
            fields: [text({ name: "title" })],
          }),
        ],
      });
    });

    afterEach(async () => {
      await t?.destroy();
      t = undefined;
      await rm(basePath, { recursive: true, force: true });
    });

    it("whatever name it is given", async () => {
      const migrationsDir = join(basePath, "migrations");
      const adapter = t!.adapter as unknown as DrizzleAdapter;
      const adopted = await baselineCore({
        adapter: adapter as never,
        db: adapter.getDrizzle(),
        dialect: adapter.getCapabilities().dialect,
        migrationsDir,
        logger: createLogger({ quiet: true }),
        name: "Site-Settings Baseline",
        // Past 19:00 UTC, so a name taken in a zone ahead of UTC would carry the next day.
        now: new Date("2026-07-09T21:04:05.006Z"),
      });
      expect(adopted.kind).toBe("baselined");

      expect(existsSync(migrationsDir)).toBe(true);
      const written = (
        readdirSync(migrationsDir, { recursive: true }) as string[]
      )
        .filter(name => /\.(sql|json)$/.test(name))
        .map(name => name.split(sep).join("/"))
        .sort();
      expect(written).toEqual([
        "20260709_210405_006_site_settings_baseline.sql",
        "meta/20260709_210405_006_site_settings_baseline.snapshot.json",
      ]);
    }, 120_000);
  }
);
