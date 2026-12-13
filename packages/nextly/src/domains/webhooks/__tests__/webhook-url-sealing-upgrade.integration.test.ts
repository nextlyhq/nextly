/**
 * Webhook addresses stored before addresses were sealed are sealed by
 * `migrateCore`, the core of `nextly migrate` and of both boot paths.
 *
 * The existing database holds a webhook whose address is readable and whose
 * table has no prefix column yet. The migrate adds the column, seals the
 * address with the main secret and fills its prefix, and a second run changes
 * nothing. Without the main secret where the command runs, it refuses rather
 * than leave the address readable.
 *
 * Runs on every dialect with a database in this run, since the column is added
 * by a different push per dialect and the rows are read back through each.
 */
import { eq } from "drizzle-orm";
import { afterAll, afterEach, describe, expect, it } from "vitest";

import {
  availableDialects,
  withFreshDatabase,
  type FreshDatabase,
} from "../../../__tests__/helpers/fresh-database";
import {
  migrateFresh,
  noMigrationsDir,
} from "../../../__tests__/helpers/migrate-core";
import {
  isSealedWebhookUrl,
  openWebhookUrl,
  webhookUrlPrefix,
} from "../address";
import { sealStoredWebhookUrls } from "../seal-stored-urls";

const MAIN_SECRET = "webhook-url-sealing-upgrade-main-secret";
process.env.NEXTLY_SECRET = MAIN_SECRET;
afterEach(() => {
  process.env.NEXTLY_SECRET = MAIN_SECRET;
});

/** An address that carries its receiver's key, as a chat service's does. */
const ADDRESS =
  "https://hooks.example.com/services/T0001/B0001/k3yInThePath?token=s3cret";

/** An app with no migration files, so only the core phase has work to do. */
const { dir: NO_MIGRATIONS, remove } = noMigrationsDir("nextly-webhook-urls-");
afterAll(remove);

/** A webhook as a release before sealing stored it: its address readable. */
async function insertReadableWebhook(fresh: FreshDatabase, id: string) {
  const { nextlyWebhooks } = fresh.tables;
  const at = new Date("2026-12-01T00:00:00.000Z");
  await (
    fresh.db as {
      insert(table: unknown): { values(row: unknown): Promise<unknown> };
    }
  )
    .insert(nextlyWebhooks)
    .values({
      id,
      name: "Chat",
      url: ADDRESS,
      enabled: true,
      eventTypes: ["entry.created"],
      secretHash: [],
      secretPrefix: "whsec_",
      createdAt: at,
      updatedAt: at,
    });
}

/** The stored address and prefix of one webhook. */
async function storedRow(fresh: FreshDatabase, id: string) {
  const { nextlyWebhooks: t } = fresh.tables;
  const [row] = await (
    fresh.db as {
      select(fields: unknown): {
        from(table: unknown): {
          where(
            condition: unknown
          ): Promise<Array<{ url: string; urlPrefix: string | null }>>;
        };
      };
    }
  )
    .select({ url: t.url, urlPrefix: t.urlPrefix })
    .from(t)
    .where(eq(t.id, id));
  return row;
}

describe.each(availableDialects())(
  "webhook addresses through nextly migrate (%s)",
  dialect => {
    it("seals each readable address once, with its prefix, and a second run changes nothing", async () => {
      await withFreshDatabase(dialect, "nextly_webhook_urls", async fresh => {
        await migrateFresh(fresh, NO_MIGRATIONS);
        await insertReadableWebhook(fresh, "w1");
        // The table as it stood before sealing: no prefix column.
        await fresh.exec("ALTER TABLE nextly_webhooks DROP COLUMN url_prefix");

        expect(await migrateFresh(fresh, NO_MIGRATIONS)).toBe(true);

        expect(await fresh.columnsOf("nextly_webhooks")).toContain(
          "url_prefix"
        );
        const row = await storedRow(fresh, "w1");
        expect(isSealedWebhookUrl(row.url)).toBe(true);
        // Nothing of the key-bearing parts is left readable in the row.
        expect(row.url).not.toContain("k3yInThePath");
        expect(row.url).not.toContain("s3cret");
        expect(openWebhookUrl(row.url, MAIN_SECRET)).toBe(ADDRESS);
        expect(row.urlPrefix).toBe(webhookUrlPrefix(ADDRESS));
        expect(row.urlPrefix).toBe("https://hooks.example.com/services/");

        // Sealed once: the second run finds nothing to do.
        expect(await migrateFresh(fresh, NO_MIGRATIONS)).toBe(false);
        expect((await storedRow(fresh, "w1")).url).toBe(row.url);
      });
    }, 180_000);

    it("refuses, naming NEXTLY_SECRET, when the command runs without it, and leaves the row as it was", async () => {
      await withFreshDatabase(
        dialect,
        "nextly_webhook_urls_nokey",
        async fresh => {
          await migrateFresh(fresh, NO_MIGRATIONS);
          await insertReadableWebhook(fresh, "w2");
          delete process.env.NEXTLY_SECRET;

          await expect(migrateFresh(fresh, NO_MIGRATIONS)).rejects.toThrow(
            /NEXTLY_SECRET/
          );
          expect(await storedRow(fresh, "w2")).toEqual({
            url: ADDRESS,
            urlPrefix: null,
          });
        }
      );
    }, 180_000);

    it("leaves an address an older server changed after the read, even only in case, for the next run", async () => {
      await withFreshDatabase(
        dialect,
        "nextly_webhook_urls_race",
        async fresh => {
          await migrateFresh(fresh, NO_MIGRATIONS);
          await insertReadableWebhook(fresh, "w3");
          const changedMeanwhile = ADDRESS.replace(
            "k3yInThePath",
            "K3YINTHEPATH"
          );
          type Query = {
            select(fields: unknown): {
              from(table: unknown): {
                where(condition: unknown): Promise<unknown[]>;
              };
            };
            update(table: unknown): unknown;
          };
          const real = fresh.db as Query;
          // The step's own handle, except that once it has read the rows an
          // older server replaces the address with one differing only in case.
          const racing: Query = {
            select: fields => ({
              from: table => ({
                where: async condition => {
                  const rows = await real
                    .select(fields)
                    .from(table)
                    .where(condition);
                  await fresh.exec(
                    `UPDATE nextly_webhooks SET url = '${changedMeanwhile}' WHERE id = 'w3'`
                  );
                  return rows;
                },
              }),
            }),
            update: table => real.update(table),
          };

          expect(
            await sealStoredWebhookUrls(racing, fresh.dialect, MAIN_SECRET)
          ).toBe(0);
          // The newer address is left as written, readable, for the next run to
          // seal, rather than overwritten with the old one sealed.
          expect((await storedRow(fresh, "w3")).url).toBe(changedMeanwhile);
        }
      );
    }, 180_000);
  }
);
