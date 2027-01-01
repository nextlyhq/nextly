/**
 * A translation table `nextly migrate` makes after its migrations is served by a production server
 * already running, on every configured dialect.
 *
 * `nextly migrate` makes a translated entity's missing translation table from the configuration,
 * with no migration file, once its migrations and the stored schema version are written. So
 * nothing the version says tells a running server about it, and a production server remembers which
 * translation tables are missing. It has to see the table within the few seconds it takes to see
 * any other schema change, whatever made it.
 *
 * Two collections are left without their table, as each can be in a site that starts:
 *
 * - one whose title is kept per language alone: with no table, a save is refused in every language;
 * - one whose only text is inside a repeater. The repeater's rows stay on the main table, and a
 *   release from before their text was kept apart left the text in them, so a save in the default
 *   language is taken there until the table is made, from what is there then.
 *
 * The server answers reads while the migration runs, so the save made as soon as the table is there
 * falls between two of its looks for missing tables.
 *
 * The migration runs as a process of its own (`runNextly`), since a server's memory is its own
 * too: made in this process, the table could reach the server through it. What was saved is read
 * by a server started afterwards, which remembers nothing.
 */

// Set before anything reads it (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createScratchDatabase } from "../../__tests__/helpers/fresh-database";
import { perLanguageStorageSuite } from "../../__tests__/storage-layout";
import {
  NEXTLY_RUN_TIMEOUT,
  runNextly,
} from "../../cli/__tests__/helpers/run-nextly";
import { defineCollection, number, repeater, text } from "../../config";
import { createAdapter } from "../../database/factory";
import { shutdownServices } from "../../di/register";
import { readSchemaVersion } from "../../domains/schema/schema-version";
import { getNextly, shutdownNextly, startSettled } from "../../init";
import {
  getConfiguredTestDialects,
  type TestDialect,
} from "../../plugins/test-nextly";
import { _resetEnvCache } from "../../shared/lib/env";
import { sanitizeConfig } from "../../shared/types/config";

// The layout every installation runs, which a start holds the database to.
perLanguageStorageSuite();

const POSTS = "ptts_posts";
const FAQS = "ptts_faqs";
/** How soon a running server must serve a schema change. */
const WITHIN_MS = 5_000;

const SITE = {
  localization: { locales: ["en", "es"], defaultLocale: "en" },
  collections: [
    defineCollection({
      slug: POSTS,
      localized: true,
      fields: [text({ name: "title" })],
    }),
    defineCollection({
      slug: FAQS,
      localized: true,
      fields: [
        repeater({
          name: "items",
          fields: [text({ name: "question" }), number({ name: "rank" })],
        }),
      ],
    }),
  ],
  db: { migrationsDir: "./migrations" },
};

type Server = Awaited<ReturnType<typeof getNextly>>;

/** How a save ended: taken, or the code it was refused with. */
type Ended = "saved" | string;

describe.each(getConfiguredTestDialects())(
  "a translation table made beside a running production server (%s)",
  (dialect: TestDialect) => {
    let dir: string;
    let url: string;
    let drop: (() => Promise<void>) | undefined;
    /** What the server did before the table was made, and after. */
    const seen = {
      versionMoved: undefined as boolean | undefined,
      before: {} as Record<string, Ended>,
      /** The first save once the table was made and filled, while the server was answering reads. */
      firstFaqSave: undefined as Ended | undefined,
      postSaves: {} as Record<string, Ended>,
      stored: {} as Record<string, unknown>,
    };

    const adapterFor = async (): Promise<DrizzleAdapter> =>
      (await createAdapter({ type: dialect, url } as Parameters<
        typeof createAdapter
      >[0])) as unknown as DrizzleAdapter;

    /** Runs `work` on a connection of its own. */
    async function connected<T>(
      work: (adapter: DrizzleAdapter) => Promise<T>
    ): Promise<T> {
      const adapter = await adapterFor();
      try {
        return await work(adapter);
      } finally {
        await adapter.disconnect().catch(() => undefined);
      }
    }

    /** One command of the CLI in the project, which must succeed. */
    async function nextly(...args: string[]): Promise<void> {
      const ran = await runNextly([...args, "--non-interactive"], dir, {
        DATABASE_URL: url,
        DB_DIALECT: dialect,
        NODE_ENV: "production",
      });
      expect(ran.status, `${ran.stdout}\n${ran.stderr}`).toBe(0);
    }

    /** A production server of the site. */
    async function start(): Promise<Server> {
      const server = await getNextly({
        config: sanitizeConfig(SITE as never) as never,
      });
      await startSettled();
      return server;
    }

    async function stop(): Promise<void> {
      await shutdownNextly();
      await shutdownServices();
    }

    const tableOf = (slug: string) => `dc_${slug}`;
    const quoted = (name: string) =>
      dialect === "mysql" ? `\`${name}\`` : `"${name}"`;

    /** Saves `data` in `locale`, answering how it ended. */
    async function save(
      server: Server,
      collection: string,
      id: string,
      locale: string,
      data: Record<string, unknown>
    ): Promise<Ended> {
      try {
        await server.update({
          collection,
          id,
          locale,
          data: { ...data, _overwrite: true },
          overrideAccess: true,
        });
        return "saved";
      } catch (error) {
        return String((error as { code?: unknown }).code ?? error);
      }
    }

    const read = async (
      server: Server,
      collection: string,
      id: string,
      locale: string
    ) =>
      (await server.findByID({
        collection,
        id,
        locale,
        overrideAccess: true,
      })) as Record<string, unknown>;

    beforeAll(async () => {
      dir = mkdtempSync(join(tmpdir(), "nextly-ptts-"));
      if (dialect === "sqlite") {
        url = `file:${join(dir, "site.db")}`;
      } else {
        const scratch = await createScratchDatabase(dialect, "nextly_ptts");
        url = scratch.url;
        drop = scratch.drop;
      }
      writeFileSync(
        join(dir, "nextly.config.ts"),
        `export default ${JSON.stringify(SITE)};\n`
      );
      vi.stubEnv("DB_DIALECT", dialect);
      vi.stubEnv("DATABASE_URL", url);
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
      vi.stubEnv("NODE_ENV", "production");
      _resetEnvCache();
      await nextly("migrate:create", "--name", "site");
      await nextly("migrate");

      let server = await start();
      const post = await server.create({
        collection: POSTS,
        data: { title: "Harbour" },
        overrideAccess: true,
      });
      const postId = String((post.item as { id: unknown }).id);
      const faq = await server.create({
        collection: FAQS,
        data: { title: "Tides", items: [{ question: "When?", rank: 1 }] },
        overrideAccess: true,
      });
      const faqId = String((faq.item as { id: unknown }).id);
      const [row] = (await read(server, FAQS, faqId, "en")).items as {
        id: string;
      }[];
      await stop();

      // The two tables gone, the repeater's text in its rows on the main table.
      await connected(async adapter => {
        for (const slug of [POSTS, FAQS]) {
          await adapter.executeQuery(
            `DROP TABLE ${quoted(`${tableOf(slug)}_locales`)}`
          );
        }
        const items = JSON.stringify([
          { id: row?.id, question: "When?", rank: 1 },
        ]);
        await adapter.executeQuery(
          `UPDATE ${quoted(tableOf(FAQS))} SET ${quoted("items")} = '${items}' WHERE ${quoted("id")} = '${faqId}'`
        );
      });
      const question = (value: string) => ({
        items: [{ id: row?.id, question: value, rank: 1 }],
      });
      const version = () =>
        connected(adapter => readSchemaVersion(adapter.getDrizzle(), dialect));

      server = await start();
      seen.before = {
        postEnglish: await save(server, POSTS, postId, "en", { title: "Quay" }),
        postSpanish: await save(server, POSTS, postId, "es", {
          title: "Muelle",
        }),
        faqEnglish: await save(
          server,
          FAQS,
          faqId,
          "en",
          question("How high?")
        ),
      };
      const versionBefore = await version();

      // The server answers reads all the while, as a busy one does, so it has always looked for its
      // missing tables a moment ago: the save made as soon as the table is there and filled falls
      // before it looks again. On an idle server the save itself would be what makes it look.
      let made: number | undefined;
      const migrated = nextly("migrate");
      let ended = false;
      const over = migrated.finally(() => {
        ended = true;
      });
      over.catch(() => undefined);
      await connected(async watching => {
        const filled = async () =>
          (await watching.tableExists(`${tableOf(FAQS)}_locales`)) &&
          (
            await watching.executeQuery(
              `SELECT ${quoted("_parent")} FROM ${quoted(`${tableOf(FAQS)}_locales`)} WHERE ${quoted("_locale")} = 'en'`
            )
          ).length > 0;
        while (made === undefined && !ended) {
          await read(server, FAQS, faqId, "en");
          if (await filled()) made = Date.now();
          else await new Promise(resolve => setTimeout(resolve, 25));
        }
      });
      seen.firstFaqSave = await save(
        server,
        FAQS,
        faqId,
        "en",
        question("How low?")
      );
      await over;
      expect(made).toBeDefined();
      for (const [locale, title] of [
        ["en", "Pier"],
        ["es", "Puerto"],
      ] as const) {
        const from = Date.now();
        let outcome: Ended;
        do {
          outcome = await save(server, POSTS, postId, locale, { title });
          if (outcome !== "saved") {
            await new Promise(resolve => setTimeout(resolve, 200));
          }
        } while (outcome !== "saved" && Date.now() - from < WITHIN_MS);
        seen.postSaves[locale] = outcome;
      }
      seen.versionMoved =
        JSON.stringify(await version()) !== JSON.stringify(versionBefore);
      await stop();

      server = await start();
      const items = (await read(server, FAQS, faqId, "en")).items as {
        question?: unknown;
      }[];
      seen.stored = {
        postEnglish: (await read(server, POSTS, postId, "en")).title,
        postSpanish: (await read(server, POSTS, postId, "es")).title,
        faqEnglish: items[0]?.question,
      };
      await stop();
    }, NEXTLY_RUN_TIMEOUT * 4);

    afterAll(async () => {
      await stop().catch(() => undefined);
      vi.unstubAllEnvs();
      _resetEnvCache();
      await drop?.();
      rmSync(dir, { recursive: true, force: true });
    }, 60_000);

    // CONTROLS: the server ran without the tables, and the stored version told it nothing.
    it("starts from a server without the tables, which no version tells of them", () => {
      expect(seen.before).toEqual({
        postEnglish: "CONFLICT",
        postSpanish: "CONFLICT",
        faqEnglish: "saved",
      });
      expect(seen.versionMoved).toBe(false);
    });

    it("takes a save in every language within five seconds, without a restart", () => {
      expect(seen.postSaves).toEqual({ en: "saved", es: "saved" });
      expect(seen.stored).toMatchObject({
        postEnglish: "Pier",
        postSpanish: "Puerto",
      });
    });

    it("keeps the first save made after it, in a repeater whose text was on the main table", () => {
      expect(seen.firstFaqSave).toBe("saved");
      expect(seen.stored.faqEnglish).toBe("How low?");
    });
  }
);
