/**
 * What takes a shared row lock, on each MySQL-compatible server there is.
 *
 * Content writes, a plugin's holds and its `ctx.db` lock, a version's mark and the check that keeps
 * the last super-admin each lock rows other transactions may read. MariaDB is asked for that lock
 * as `LOCK IN SHARE MODE`, and TiDB for `FOR UPDATE`: here each of them is made with the adapter
 * told at its connect that it is on such a server, whose words MySQL 8 takes too, and as the server
 * under the test is. Every statement is read as it was sent.
 *
 * What separates a correct lock from a plausible broken one: a caller that writes its own reaches
 * the server as `FOR SHARE`, which MariaDB and TiDB refuse; and a read that asks for the exclusive
 * lock where the same transaction already shares the row deadlocks with another doing the same,
 * which two writers at once show.
 *
 * PostgreSQL and SQLite run each write once, as the control.
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { MySqlAdapter } from "@nextlyhq/adapter-mysql";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { recordStatements } from "../../__tests__/helpers/record-statements";
import {
  account,
  makeSuperAdmin,
  minute,
} from "../../cli/__tests__/helpers/local-people";
import { defineCollection, defineSingle, text } from "../../config";
import { col, defineTable } from "../../domains/schema/extension/dsl";
import { registerVersionPinHolder } from "../../domains/versions/version-pins";
import { superAdminRole } from "../../domains/workflows/__tests__/helpers/step-harness";
import { definePlugin, type PluginContext } from "../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../plugins/test-nextly";
import { ServiceContainer } from "../../services/index";

const NOTES = "sls_notes";
const PAGES = "sls_pages";
const HOME = "sls_home";

const counters = defineTable("counters", {
  id: col.id(),
  name: col.varchar(64),
});
const marks = registerVersionPinHolder({
  name: "shared-locks",
  label: "Shared locks",
});

type Doc = Record<string, unknown>;

/** A lock a statement ends in, in the words it was sent in. */
const LOCK = /\b(for\s+share|for\s+update|lock\s+in\s+share\s+mode)\s*$/i;

/** The server the adapter is told it is on. */
type Told = "mariadb" | "tidb";
const SERVERS: readonly [string, "as it is" | { told: Told }, string?][] = [
  ["the server under the test", "as it is"],
  ["MariaDB", { told: "mariadb" }, "LOCK IN SHARE MODE"],
  ["TiDB", { told: "tidb" }, "FOR UPDATE"],
];

/** What the adapter does with the server it found at its connect. */
interface AsksInWords {
  askInWordsOf: (variant: Told | null) => void;
}

const adapterOf = (t: TestNextly) => t.adapter as unknown as DrizzleAdapter;

/** How the server under the test is asked for a shared lock, by the version it gives. */
function wordsOf(version = ""): string {
  if (/mariadb/i.test(version)) return "LOCK IN SHARE MODE";
  return /tidb/i.test(version) ? "FOR UPDATE" : "FOR SHARE";
}

/** Each write, what must stand after it, and whether it always takes a shared lock. */
interface Write {
  make: (site: Site) => Promise<unknown>;
  locks: boolean;
}

interface Site {
  t: TestNextly;
  ctx: PluginContext;
  note: (title: string) => Promise<string>;
}

const WRITES: Record<string, Write> = {
  "an entry's create": {
    locks: true,
    make: async ({ t, note }) => {
      const id = await note("made");
      expect(await titleOf(t, NOTES, id)).toBe("made");
    },
  },
  "an entry's update": {
    locks: true,
    make: async ({ t, note }) => {
      const id = await note("before");
      await t.nextly.update({
        collection: NOTES,
        id,
        overrideAccess: true,
        data: { title: "after", _overwrite: true },
      });
      expect(await titleOf(t, NOTES, id)).toBe("after");
    },
  },
  "an entry's delete": {
    locks: true,
    make: async ({ t, note }) => {
      const id = await note("gone");
      await t.nextly.delete({ collection: NOTES, id, overrideAccess: true });
      expect(await titleOf(t, NOTES, id)).toBeUndefined();
    },
  },
  "a delete to the trash and its restore": {
    locks: true,
    make: async ({ t }) => {
      const made = await t.nextly.create({
        collection: PAGES,
        overrideAccess: true,
        data: { title: "back", status: "published" },
      });
      const id = String(made.item.id);
      await t.nextly.delete({ collection: PAGES, id, overrideAccess: true });
      await t.nextly.trash.restore({ collection: PAGES, id });
      expect(await titleOf(t, PAGES, id)).toBe("back");
    },
  },
  "a bulk delete": {
    locks: true,
    make: async ({ t, note }) => {
      const ids = [await note("one"), await note("two")];
      const { failures } = await t.nextly.bulkDelete({
        collection: NOTES,
        ids,
      });
      expect(failures).toEqual([]);
      for (const id of ids) {
        expect(await titleOf(t, NOTES, id)).toBeUndefined();
      }
    },
  },
  "a publish": {
    locks: true,
    make: async ({ t }) => {
      const made = await t.nextly.create({
        collection: PAGES,
        overrideAccess: true,
        data: { title: "draft" },
      });
      const id = String(made.item.id);
      const published = await t.nextly.update({
        collection: PAGES,
        id,
        overrideAccess: true,
        data: { title: "live", status: "published", _overwrite: true },
      });
      expect(published.item).toMatchObject({
        title: "live",
        status: "published",
      });
    },
  },
  "a Single's save": {
    locks: false,
    make: async ({ t }) => {
      for (const title of ["home", "home again"]) {
        await t.nextly.updateSingle({
          slug: HOME,
          overrideAccess: true,
          data: { title, _overwrite: true },
        });
      }
      const home = await t.nextly.findSingle({
        slug: HOME,
        overrideAccess: true,
      });
      expect(home).toMatchObject({ title: "home again" });
    },
  },
  "a plugin's hold of an entry": {
    locks: true,
    make: async ({ ctx, note }) => {
      const id = await note("held");
      const { collections } = ctx.services;
      expect(
        await collections.withTransaction(tx =>
          collections.holdEntryInTransaction(tx, NOTES, id)
        )
      ).toBe(true);
    },
  },
  "a plugin's `ctx.db` lock": {
    locks: true,
    make: async ({ ctx }) => {
      await ctx.db.insert(counters, { name: "a" });
      const rows = await ctx.db.transaction(tx =>
        tx.select(counters).lock("share").all()
      );
      expect(rows.map(row => row.name)).toContain("a");
    },
  },
  "a version's mark": {
    locks: true,
    make: async ({ t, note }) => {
      const entryId = await note("marked");
      const ref = {
        scopeKind: "collection" as const,
        scopeSlug: NOTES,
        entryId,
      };
      await adapterOf(t).transaction((tx: TransactionContext) =>
        marks.pin(tx, { ref, slot: "seen", versionNo: 1 })
      );
    },
  },
  "the last super-admin's check": {
    locks: true,
    make: async ({ t }) => {
      const role = await superAdminRole(t);
      const { userRoles } = new ServiceContainer(t.adapter);
      expect(await userRoles.unassignRoleFromUser("ben", role)).toMatchObject({
        success: true,
      });
      await expect(
        userRoles.unassignRoleFromUser("ada", role)
      ).rejects.toMatchObject({ code: "CONFLICT" });
      await makeSuperAdmin(t, "ben");
    },
  },
  "two writers of one collection at once": {
    locks: true,
    make: async ({ t, note }) => {
      const ids = [await note("ana"), await note("bea")];
      for (const round of [1, 2, 3]) {
        await Promise.all(
          ids.map(id =>
            t.nextly.update({
              collection: NOTES,
              id,
              overrideAccess: true,
              data: { title: `round ${round}`, _overwrite: true },
            })
          )
        );
      }
      for (const id of ids) expect(await titleOf(t, NOTES, id)).toBe("round 3");
    },
  },
  "two deletes to one collection's trash at once": {
    locks: true,
    make: async ({ t }) => {
      const ids: string[] = [];
      for (const title of ["left", "right"]) {
        const made = await t.nextly.create({
          collection: PAGES,
          overrideAccess: true,
          data: { title, status: "published" },
        });
        ids.push(String(made.item.id));
      }
      await Promise.all(
        ids.map(id =>
          t.nextly.delete({ collection: PAGES, id, overrideAccess: true })
        )
      );
      for (const id of ids) {
        expect(await titleOf(t, PAGES, id)).toBeUndefined();
      }
    },
  },
};

/** The entry's title as stored, or undefined where there is no such entry. */
async function titleOf(
  t: TestNextly,
  collection: string,
  id: string
): Promise<unknown> {
  const { items } = await t.nextly.find({
    collection,
    overrideAccess: true,
    status: "all",
    where: { id: { equals: id } },
  } as never);
  return (items[0] as Doc | undefined)?.title;
}

async function boot(dialect: TestDialect): Promise<Site> {
  let ctx: PluginContext | undefined;
  const t = await createTestNextly({
    dialect,
    collections: [
      defineCollection({
        slug: NOTES,
        versions: { drafts: false, maxPerDoc: 5 },
        fields: [text({ name: "title" })],
      }),
      defineCollection({
        slug: PAGES,
        status: true,
        trash: true,
        fields: [text({ name: "title" })],
      } as never),
    ],
    singles: [
      defineSingle({
        slug: HOME,
        versions: true,
        fields: [text({ name: "title" })],
      }),
    ],
    plugins: [
      definePlugin({
        name: "@test/shared-locks",
        version: "1.0.0",
        nextly: ">=0.0.0",
        contributes: { schema: { prefix: "sls", tables: [counters] } },
        init(captured) {
          ctx = captured;
        },
      }),
    ],
  });
  if (ctx === undefined) throw new Error("the plugin never started");
  await account(t, "ada", "Ada", minute(1));
  await account(t, "ben", "Ben", minute(2));
  await makeSuperAdmin(t, "ada");
  await makeSuperAdmin(t, "ben");
  const note = async (title: string) => {
    const made = await t.nextly.create({
      collection: NOTES,
      overrideAccess: true,
      data: { title },
    });
    return String(made.item.id);
  };
  return { t, ctx, note };
}

describe.each(getConfiguredTestDialects())(
  "a shared row lock, by the server (integration, %s)",
  dialect => {
    const onMysql = dialect === "mysql";

    describe.each(onMysql ? SERVERS : SERVERS.slice(0, 1))(
      "on %s",
      (_name, server, words) => {
        let site: Site;
        let expected: string | undefined;

        beforeAll(async () => {
          const adapters = MySqlAdapter.prototype as unknown as AsksInWords;
          const found = adapters.askInWordsOf;
          const telling =
            server === "as it is"
              ? undefined
              : vi.spyOn(adapters, "askInWordsOf").mockImplementation(function (
                  this: AsksInWords
                ) {
                  found.call(this, server.told);
                });
          try {
            site = await boot(dialect);
            if (telling !== undefined) expect(telling).toHaveBeenCalled();
          } finally {
            telling?.mockRestore();
          }
          expected = onMysql
            ? (words ??
              wordsOf(adapterOf(site.t).getCapabilities().serverVersion))
            : undefined;
        }, 120_000);

        afterAll(async () => {
          await site?.t.destroy();
        });

        it.each(Object.keys(WRITES))(
          "%s is made",
          async name => {
            const { make, locks } = WRITES[name]!;
            const recorder = await recordStatements(adapterOf(site.t), dialect);
            try {
              await make(site);
            } finally {
              recorder.uninstall();
            }
            // PostgreSQL's words are its own, and SQLite has no row locks.
            if (expected === undefined) return;
            const sent = recorder.statements.flatMap(
              each =>
                LOCK.exec(each)?.[1]?.replace(/\s+/g, " ").toUpperCase() ?? []
            );
            // A shared lock in this server's words alone, beside the exclusive
            // ones, which are the same words everywhere.
            const known = ["FOR UPDATE", expected];
            expect(sent.filter(each => !known.includes(each))).toEqual([]);
            if (locks) expect(sent).toContain(expected);
          },
          60_000
        );
      }
    );
  }
);
