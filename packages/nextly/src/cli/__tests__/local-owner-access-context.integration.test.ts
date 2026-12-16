/**
 * The command line asks the access gate with what a start of the site's configuration would tell
 * it, on every configured dialect:
 * - the collections the configuration closes to super-admin are closed to the person acted as,
 *   a super-admin included, even in a process where nothing declared them;
 * - a code rule that limits someone to some languages is told the languages the command writes,
 *   so a restore into French is refused to an editor whose rule allows English alone, and one
 *   into a language the site no longer has is judged as every language, never as the default
 *   it would resolve to. Asked with the service container emptied, as a command's process has
 *   it, so the languages come from the loaded configuration alone.
 *
 * Asked through `unmetNeeds` and `permittedEntities`, as the gate and the workflow commands ask.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  closedInTransaction,
  declareClosedToSuperAdmin,
  useStoredClosedMarks,
} from "../../auth/access/closed-to-super-admin";
import { defineCollection, text } from "../../config";
import { container } from "../../di/container";
import { normalizeLocalization } from "../../domains/i18n/config/normalize";
import {
  giveRole,
  role,
} from "../../domains/workflows/__tests__/helpers/step-harness";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../plugins/test-nextly";
import { restoredLanguages } from "../commands/i18n-restore";
import { ensureI18nArchive } from "../../domains/i18n/migration/ensure-archive";
import { nextlyI18nArchiveTables } from "../../schemas/nextly-i18n-archive";
import { UNKNOWN_ARCHIVE_KIND } from "../../schemas/nextly-i18n-archive/ddl";
import {
  permittedEntities,
  unmetNeeds,
  withAccessContext,
} from "../local-owner/permitted";

import {
  account,
  adapterOf,
  makeSuperAdmin,
  minute,
} from "./helpers/local-people";

const TABLE_PREFIX = "loac_";

const COLLECTIONS = [
  defineCollection({
    slug: "posts",
    dbName: `${TABLE_PREFIX}posts`,
    localized: true,
    // An editor may update English alone.
    access: {
      update: ({ locales }) => locales.every(code => code === "en"),
    },
    fields: [text({ name: "title", localized: true })],
  }),
  defineCollection({
    slug: "vault",
    dbName: `${TABLE_PREFIX}vault`,
    closedToSuperAdmin: true,
    fields: [text({ name: "title" })],
  }),
];

/** The configuration a command loaded, its languages as the loader hands them on. */
const CONFIG = {
  collections: COLLECTIONS,
  localization: normalizeLocalization({
    locales: ["en", "fr"],
    defaultLocale: "en",
  }),
};

let t: TestNextly | undefined;

afterEach(async () => {
  await t?.destroy();
  t = undefined;
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  t = await createTestNextly({
    dialect,
    collections: COLLECTIONS,
    localization: { locales: ["en", "fr"], defaultLocale: "en" },
  });
  return t;
}

describe.each(getConfiguredTestDialects())(
  "the access context the command line asks in (%s)",
  dialect => {
    it("closes what the configuration closes to super-admin, in a process that declared nothing", async () => {
      const n = await boot(dialect);
      await account(n, "ada", "Ada", minute(1));
      await makeSuperAdmin(n, "ada");
      // A command's process: nothing declared, nothing stored to read.
      declareClosedToSuperAdmin([]);
      useStoredClosedMarks(() => Promise.resolve([]));

      expect(
        await withAccessContext(adapterOf(n), CONFIG, () =>
          closedInTransaction("vault", adapterOf(n).getDrizzle())
        )
      ).toBe(true);
      const readable = await permittedEntities(
        adapterOf(n),
        { userId: "ada" },
        "read",
        [
          { kind: "collection", slug: "vault" },
          { kind: "collection", slug: "posts" },
        ],
        CONFIG
      );
      expect([...readable]).toEqual(["collection:posts"]);
    });

    it("tells a language rule the languages the command writes", async () => {
      const n = await boot(dialect);
      await account(n, "ada", "Ada", minute(1));
      await makeSuperAdmin(n, "ada");
      await account(n, "ed", "Ed", minute(2));
      await giveRole(
        n,
        "ed",
        await role(n, "posts-editor", [["update", "posts"]])
      );
      const restoreInto = (languages?: string | readonly string[]) =>
        unmetNeeds(
          adapterOf(n),
          { userId: "ed" },
          [
            {
              kind: "entity",
              action: "update",
              entity: { kind: "collection", slug: "posts" },
              ...(languages === undefined ? {} : { languages }),
            },
          ],
          CONFIG
        );

      // A command's process: no service registered, the configuration it loaded its only source.
      const booted = container.detach();
      try {
        expect(await restoreInto("en")).toEqual([]);
        expect(await restoreInto("fr")).toEqual(["update-posts"]);
        // A language the site no longer configures restores under its own name, not English.
        expect(await restoreInto("de")).toEqual(["update-posts"]);
        // Every language, where the command does not name one.
        expect(await restoreInto()).toEqual(["update-posts"]);
        // The exact languages a restore read from its archive, a removed one among them.
        expect(await restoreInto(["en"])).toEqual([]);
        expect(await restoreInto(["en", "de"])).toEqual(["update-posts"]);
      } finally {
        container.restore(booted);
      }
    });

    it("reads the languages a restore would write from its archive: its own kind's, the removed ones among them", async () => {
      const n = await boot(dialect);
      const adapter = adapterOf(n);
      // No archive yet: nothing to restore.
      expect(
        await restoredLanguages(adapter, "posts", "collection", {})
      ).toEqual([]);
      await ensureI18nArchive(adapter, adapter.getCapabilities().dialect);
      const { nextlyI18nArchive } = nextlyI18nArchiveTables(
        adapter.getCapabilities().dialect
      );
      const row = (
        locale: string,
        field: string,
        collection = "posts",
        entityKind: string = "collection",
        archivedAt?: Date
      ) => ({
        collection,
        entityKind,
        entryId: "e1",
        locale,
        field,
        value: "x",
        ...(archivedAt === undefined ? {} : { archivedAt }),
      });
      await (
        adapter.getDrizzle() as {
          insert(table: unknown): { values(rows: unknown[]): Promise<unknown> };
        }
      )
        .insert(nextlyI18nArchive)
        .values([
          row("fr", "title"),
          row("de", "title"),
          row("de", "summary"),
          row("es", "title", "pages"),
          // A Single of the same slug: its rows are never this collection's to restore.
          row("it", "title", "posts", "single"),
          // Of no recorded kind, archived before the collection was created, so the labelling
          // cannot give it to the collection: taken only where the restore names its kind.
          row(
            "pt",
            "title",
            "posts",
            UNKNOWN_ARCHIVE_KIND,
            new Date("2000-01-01T00:00:00Z")
          ),
        ]);

      const languages = (
        kind: "collection" | "single",
        options: Parameters<typeof restoredLanguages>[3] = {}
      ) =>
        restoredLanguages(adapter, "posts", kind, options).then(found =>
          [...found].sort()
        );
      expect(await languages("collection")).toEqual(["de", "fr"]);
      expect(await languages("collection", { claimUnknown: true })).toEqual([
        "de",
        "fr",
        "pt",
      ]);
      expect(await languages("single")).toEqual(["it"]);
      expect(await languages("collection", { field: "summary" })).toEqual([
        "de",
      ]);
      // A named language is judged where the archive holds it, and there is nothing to write
      // where it does not.
      expect(await languages("collection", { locale: "fr" })).toEqual(["fr"]);
      expect(await languages("collection", { locale: "nl" })).toEqual([]);

      // Once the collection is known to have been created before that row was archived, the
      // labelling gives the row to it, and the restore takes it without its kind named.
      const q = (name: string) =>
        dialect === "mysql" ? `\`${name}\`` : `"${name}"`;
      await (
        adapter as unknown as { executeQuery(sql: string): Promise<unknown> }
      ).executeQuery(
        `UPDATE ${q("dynamic_collections")} SET ${q("created_at")} = ${
          dialect === "sqlite" ? "915148800" : "'1999-01-01 00:00:00'"
        } WHERE ${q("slug")} = 'posts'`
      );
      expect(await languages("collection")).toEqual(["de", "fr", "pt"]);
    });
  }
);
