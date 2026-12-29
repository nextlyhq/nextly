/**
 * A production start of a site that was migrated, whose configuration then declares an index on a
 * text field kept per language, on every configured dialect.
 *
 * The index can never be made: the field's column is in the collection's `_locales` table. A site
 * that declares one has always started and served, the index absent, so a start warns of it, with
 * the reason and the fix, and serves as before. Every command refuses the same configuration
 * (`migrate-create-index-per-language-text.integration.test.ts`).
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createScratchDatabase } from "../../__tests__/helpers/fresh-database";
import { perLanguageStorageSuite } from "../../__tests__/storage-layout";
import { defineCollection, defineConfig, number, text } from "../../config";
import { createAdapter } from "../../database/factory";
import { shutdownServices } from "../../di/register";
import { getNextly, shutdownNextly, startSettled } from "../../init";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
} from "../../plugins/test-nextly";
import { _resetEnvCache } from "../../shared/lib/env";
import { sanitizeConfig } from "../../shared/types/config";

perLanguageStorageSuite();

const SLUG = "psi_watches";

/** The site's collection, with the index over `account` and `n` where `indexed`. */
const watches = (indexed: boolean) =>
  defineCollection({
    slug: SLUG,
    fields: [text({ name: "account" }), number({ name: "n" })],
    ...(indexed ? { indexes: [{ fields: ["account", "n"] }] } : {}),
  });

describe.each(getConfiguredTestDialects())(
  "a production start with an index on a per-language text field (%s)",
  (dialect: TestDialect) => {
    let url: string;
    let drop: () => Promise<void>;

    beforeEach(async () => {
      if (dialect === "sqlite") {
        const dir = mkdtempSync(join(tmpdir(), "nextly-psi-"));
        url = `file:${join(dir, "start.db")}`;
        drop = async () => rmSync(dir, { recursive: true, force: true });
      } else {
        const scratch = await createScratchDatabase(dialect, "nextly_psi");
        url = scratch.url;
        drop = scratch.drop;
      }
      vi.stubEnv("DB_DIALECT", dialect);
      vi.stubEnv("DATABASE_URL", url);
      // Paired with `DATABASE_URL` where the environment holds one, each would
      // take the start's schema reads to another database.
      for (const name of [
        "DATABASE_URL_UNPOOLED",
        "POSTGRES_URL",
        "POSTGRES_URL_NON_POOLING",
      ]) {
        vi.stubEnv(name, undefined);
      }
      // A production start validates its address before it opens the database.
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
      vi.stubEnv("NODE_ENV", "test");
      _resetEnvCache();
    }, 180_000);

    afterEach(async () => {
      await shutdownNextly();
      await shutdownServices();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      _resetEnvCache();
      await drop();
    });

    it("warns with the reason and the fix, and serves the collection", async () => {
      // The site as it was migrated, before the index was declared.
      const adapter = (await createAdapter({
        type: dialect,
        url,
      } as Parameters<typeof createAdapter>[0])) as DrizzleAdapter;
      await createTestNextly({
        adapter: adapter as never,
        collections: [watches(false)],
      });
      await shutdownServices();

      const warned: string[] = [];
      vi.spyOn(console, "warn").mockImplementation((...parts: unknown[]) => {
        warned.push(parts.map(String).join(" "));
      });
      vi.stubEnv("NODE_ENV", "production");
      _resetEnvCache();

      const nextly = await getNextly({
        config: sanitizeConfig(
          defineConfig({ collections: [watches(true)] })
        ) as never,
      });
      await startSettled();

      const said = warned.filter(line =>
        line.includes("collections[0].indexes[0].fields[0]")
      );
      expect(said, warned.join("\n")).toHaveLength(1);
      expect(said[0]).toContain('add localized: false to "account"');

      await nextly.create({
        collection: SLUG,
        data: { account: "acme", n: 3 },
        overrideAccess: true,
      } as never);
      const found = await nextly.find({
        collection: SLUG,
        overrideAccess: true,
      } as never);
      expect(found.items).toHaveLength(1);
      expect(found.items[0]).toMatchObject({ account: "acme", n: 3 });
    }, 240_000);
  }
);
