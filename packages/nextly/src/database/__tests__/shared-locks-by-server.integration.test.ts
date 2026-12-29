/**
 * What takes a shared row lock, on each MySQL-compatible server there is.
 *
 * Content writes, a plugin's holds and its `ctx.db` lock, a version's mark and the check that keeps
 * the last super-admin each lock rows other transactions may read. MariaDB is asked for that lock
 * as `LOCK IN SHARE MODE`, and TiDB for `FOR UPDATE`: here each of them is made with the adapter
 * told at its connect that it is on such a server, whose words MySQL 8 takes too, and as the server
 * under the test is. Every statement is read as it was sent.
 *
 * Only the write itself is read, never what makes it ready, which takes the same lock on the same
 * collection. And each lock is looked for on the table whose rows the write shares: another table's,
 * or another write's, never answers for it.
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

/** A write, once it is ready to be made. */
interface Ready {
  /** The write alone: what it sends is what is read. */
  write: () => Promise<unknown>;
  /** What must stand once it is made. */
  stands?: () => Promise<void>;
}

interface Write {
  /** The tables whose rows it reads under a shared lock. */
  shares: readonly string[];
  /** Makes what the write needs, and answers it. */
  ready: (site: Site) => Promise<Ready> | Ready;
}

interface Site {
  t: TestNextly;
  ctx: PluginContext;
  note: (title: string) => Promise<string>;
  page: (title: string) => Promise<string>;
}

/** The collections' registry: every entry's write shares its collection's row. */
const REGISTRY = "dynamic_collections";

const WRITES: Record<string, Write> = {
  "an entry's create": {
    shares: [REGISTRY],
    ready: ({ t, note }) => {
      let id = "";
      return {
        write: async () => {
          id = await note("made");
        },
        stands: async () => expect(await titleOf(t, NOTES, id)).toBe("made"),
      };
    },
  },
  "an entry's update": {
    shares: [REGISTRY],
    ready: async ({ t, note }) => {
      const id = await note("before");
      return {
        write: () => retitle(t, id, "after"),
        stands: async () => expect(await titleOf(t, NOTES, id)).toBe("after"),
      };
    },
  },
  "an entry's delete": {
    shares: [REGISTRY],
    ready: async ({ t, note }) => {
      const id = await note("gone");
      return {
        write: () => remove(t, NOTES, id),
        stands: async () => expect(await titleOf(t, NOTES, id)).toBeUndefined(),
      };
    },
  },
  "a delete to the trash": {
    shares: [REGISTRY],
    ready: async ({ t, page }) => {
      const id = await page("away");
      return {
        write: () => remove(t, PAGES, id),
        stands: async () => expect(await titleOf(t, PAGES, id)).toBeUndefined(),
      };
    },
  },
  // It shares its entry's own row, and holds its record in the trash for itself alone.
  "a restore from the trash": {
    shares: [`dc_${PAGES}`],
    ready: async ({ t, page }) => {
      const id = await page("back");
      await remove(t, PAGES, id);
      return {
        write: () => t.nextly.trash.restore({ collection: PAGES, id }),
        stands: async () => expect(await titleOf(t, PAGES, id)).toBe("back"),
      };
    },
  },
  "a bulk delete": {
    shares: [REGISTRY],
    ready: async ({ t, note }) => {
      const ids = [await note("one"), await note("two")];
      return {
        write: async () => {
          const { failures } = await t.nextly.bulkDelete({
            collection: NOTES,
            ids,
          });
          expect(failures).toEqual([]);
        },
        stands: async () => {
          for (const id of ids) {
            expect(await titleOf(t, NOTES, id)).toBeUndefined();
          }
        },
      };
    },
  },
  "a publish": {
    shares: [REGISTRY],
    ready: async ({ t, page }) => {
      const id = await page("draft");
      return {
        write: async () => {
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
      };
    },
  },
  "a Single's save": {
    shares: [],
    ready: async ({ t }) => {
      const save = (title: string) =>
        t.nextly.updateSingle({
          slug: HOME,
          overrideAccess: true,
          data: { title, _overwrite: true },
        });
      await save("home");
      return {
        write: () => save("home again"),
        stands: async () => {
          const home = await t.nextly.findSingle({
            slug: HOME,
            overrideAccess: true,
          });
          expect(home).toMatchObject({ title: "home again" });
        },
      };
    },
  },
  "a plugin's hold of an entry": {
    shares: [REGISTRY, `dc_${NOTES}`],
    ready: async ({ ctx, note }) => {
      const id = await note("held");
      const { collections } = ctx.services;
      return {
        write: async () => {
          const held = await collections.withTransaction(tx =>
            collections.holdEntryInTransaction(tx, NOTES, id)
          );
          expect(held).toBe(true);
        },
      };
    },
  },
  "a plugin's `ctx.db` lock": {
    shares: ["sls__counters"],
    ready: async ({ ctx }) => {
      await ctx.db.insert(counters, { name: "a" });
      return {
        write: async () => {
          const rows = await ctx.db.transaction(tx =>
            tx.select(counters).lock("share").all()
          );
          expect(rows.map(row => row.name)).toContain("a");
        },
      };
    },
  },
  "a version's mark": {
    shares: [REGISTRY],
    ready: async ({ t, note }) => {
      const entryId = await note("marked");
      const ref = {
        scopeKind: "collection" as const,
        scopeSlug: NOTES,
        entryId,
      };
      return {
        write: () =>
          adapterOf(t).transaction((tx: TransactionContext) =>
            marks.pin(tx, { ref, slot: "seen", versionNo: 1 })
          ),
      };
    },
  },
  "the last super-admin's check": {
    shares: ["role_inherits", "user_roles"],
    ready: async ({ t }) => {
      const role = await superAdminRole(t);
      const { userRoles } = new ServiceContainer(t.adapter);
      await makeSuperAdmin(t, "ben");
      return {
        write: async () => {
          expect(
            await userRoles.unassignRoleFromUser("ben", role)
          ).toMatchObject({ success: true });
          await expect(
            userRoles.unassignRoleFromUser("ada", role)
          ).rejects.toMatchObject({ code: "CONFLICT" });
        },
      };
    },
  },
  "two writers of one collection at once": {
    shares: [REGISTRY],
    ready: async ({ t, note }) => {
      const ids = [await note("ana"), await note("bea")];
      return {
        write: async () => {
          for (const round of [1, 2, 3]) {
            await Promise.all(ids.map(id => retitle(t, id, `round ${round}`)));
          }
        },
        stands: async () => {
          for (const id of ids) {
            expect(await titleOf(t, NOTES, id)).toBe("round 3");
          }
        },
      };
    },
  },
  "two deletes to one collection's trash at once": {
    shares: [REGISTRY],
    ready: async ({ t, page }) => {
      const ids = [await page("left"), await page("right")];
      return {
        write: () => Promise.all(ids.map(id => remove(t, PAGES, id))),
        stands: async () => {
          for (const id of ids) {
            expect(await titleOf(t, PAGES, id)).toBeUndefined();
          }
        },
      };
    },
  },
};

const retitle = (t: TestNextly, id: string, title: string) =>
  t.nextly.update({
    collection: NOTES,
    id,
    overrideAccess: true,
    data: { title, _overwrite: true },
  });

const remove = (t: TestNextly, collection: string, id: string) =>
  t.nextly.delete({ collection, id, overrideAccess: true });

/**
 * The words each locked read of `sent` ended in, by the table its rows are of, and in no table's
 * name where it reads none.
 */
function locksByTable(sent: readonly string[]): Map<string, Set<string>> {
  const locks = new Map<string, Set<string>>();
  for (const statement of sent) {
    const words = LOCK.exec(statement)?.[1];
    if (words === undefined) continue;
    const table = /\bfrom\s+`([^`]+)`/i.exec(statement)?.[1] ?? "";
    const known = locks.get(table) ?? new Set<string>();
    locks.set(table, known.add(words.replace(/\s+/g, " ").toUpperCase()));
  }
  return locks;
}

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
  try {
    if (ctx === undefined) throw new Error("the plugin never started");
    await account(t, "ada", "Ada", minute(1));
    await account(t, "ben", "Ben", minute(2));
    await makeSuperAdmin(t, "ada");
  } catch (error) {
    // Nobody is handed this site, so nobody else would end it.
    await t.destroy();
    throw error;
  }
  const making = (collection: string) => async (title: string) => {
    const made = await t.nextly.create({
      collection,
      overrideAccess: true,
      data: { title },
    });
    return String(made.item.id);
  };
  return { t, ctx, note: making(NOTES), page: making(PAGES) };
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
            const { shares, ready } = WRITES[name]!;
            const { write, stands } = await ready(site);
            const recorder = await recordStatements(adapterOf(site.t), dialect);
            try {
              await write();
            } finally {
              recorder.uninstall();
            }
            await stands?.();
            // PostgreSQL's words are its own, and SQLite has no row locks.
            if (expected === undefined) return;
            const locks = locksByTable(recorder.statements);
            // On each table the write shares, this server's words and no others.
            expect(
              Object.fromEntries(
                shares.map(table => [table, [...(locks.get(table) ?? [])]])
              )
            ).toEqual(
              Object.fromEntries(shares.map(table => [table, [expected]]))
            );
            // Anywhere else, no other words for a shared lock than this server's.
            const known = ["FOR UPDATE", expected];
            const sent = [...locks.values()].flatMap(words => [...words]);
            expect(sent.filter(each => !known.includes(each))).toEqual([]);
          },
          60_000
        );
      }
    );
  }
);
