/**
 * A Schema Builder save beside a permission the app declares under the same
 * name: making the collection whose own permission would share it is refused,
 * naming both, with no file, table or definition left behind. A collection
 * that is there already is saved as ever, and so is any other.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createScratchDatabase } from "../../../../__tests__/helpers/fresh-database";
import { createAdapter } from "../../../../database/factory";
import { shutdownServices } from "../../../../di/register";
import { dispatchCollections } from "../../../../dispatcher/handlers/collection-dispatcher";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import type { ServiceContainer } from "../../../../services";
import { _resetEnvCache } from "../../../../shared/lib/env";

const DB = { migrationsDir: "./migrations", uiSchemaFile: "./ui-schema.json" };
const SHARING = [
  { action: "read-internal", resource: "documents", label: "Read internal" },
];

describe.each(getConfiguredTestDialects())(
  "a Builder save and a permission of the same name (%s)",
  (dialect: TestDialect) => {
    let dir: string;
    let url: string;
    let drop: () => Promise<void>;
    let t: TestNextly | undefined;

    const shut = async () => {
      await t?.destroy();
      t = undefined;
      await shutdownServices();
    };
    const boot = async (permissions: typeof SHARING) => {
      await shut();
      t = await createTestNextly({
        adapter: (await createAdapter({ type: dialect, url } as Parameters<
          typeof createAdapter
        >[0])) as never,
        basePath: dir,
        db: DB,
        permissions,
      } as never);
    };

    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), "nextly-builder-one-name-"));
      if (dialect === "sqlite") {
        url = `file:${join(dir, "app.db")}`;
        drop = async () => undefined;
      } else {
        const scratch = await createScratchDatabase(dialect, "nextly_name");
        url = scratch.url;
        drop = scratch.drop;
      }
      vi.stubEnv("DB_DIALECT", dialect);
      vi.stubEnv("DATABASE_URL", url);
      vi.stubEnv("NODE_ENV", "development");
      _resetEnvCache();
    }, 120_000);

    afterEach(async () => {
      await shut();
      vi.unstubAllEnvs();
      _resetEnvCache();
      await drop();
      await rm(dir, { recursive: true, force: true, maxRetries: 10 });
    });

    const TITLE = { name: "heading", type: "text" };
    const make = (name: string) =>
      dispatchCollections(
        {} as ServiceContainer,
        "createCollection",
        {},
        {
          name,
          label: name,
          fields: [TITLE],
        }
      );
    /** The project's files a save writes, each with what it holds. */
    const files = () => {
      const definition = join(dir, "ui-schema.json");
      const migrations = join(dir, "migrations");
      return {
        definition: existsSync(definition)
          ? readFileSync(definition, "utf8")
          : null,
        migrations: existsSync(migrations)
          ? readdirSync(migrations, { recursive: true }).map(String).sort()
          : [],
      };
    };

    it("refuses to make the collection whose permission would share it, and makes any other", async () => {
      await boot(SHARING);
      await make("posts");
      const before = files();

      await expect(make("internal-documents")).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        publicData: {
          errors: [
            {
              code: "PERMISSION_SLUG_SHARED",
              message:
                'Two permissions would both be stored as "read-internal-documents": "read" on "internal-documents" (declared by the collection "internal-documents") and "read-internal" on "documents" (declared by the app). Only one of them can be, so no role could be given the other. Give the collection another name.',
            },
          ],
        },
      });
      expect(files()).toEqual(before);
      expect(await t!.adapter.tableExists("dc_internal_documents")).toBe(false);
    }, 120_000);

    it("saves a collection that is there already", async () => {
      await boot([]);
      await make("internal-documents");
      await boot(SHARING);

      const fields = [TITLE, { name: "summary", type: "text" }];
      const preview = (await (
        (await dispatchCollections(
          {} as ServiceContainer,
          "previewSchemaChanges",
          { collectionName: "internal-documents" },
          { fields }
        )) as Response
      ).json()) as { schemaVersion?: number; data?: { schemaVersion: number } };
      await dispatchCollections(
        {} as ServiceContainer,
        "applySchemaChanges",
        { collectionName: "internal-documents" },
        {
          fields,
          confirmed: true,
          schemaVersion: preview.data?.schemaVersion ?? preview.schemaVersion,
        }
      );
      expect(files().definition).toContain("summary");
      await make("posts");
    }, 120_000);
  }
);
