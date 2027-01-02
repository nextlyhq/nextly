/**
 * What a save answers inside a transaction its caller opened: the document as the save left it.
 *
 * A plugin or a site's own code opens a transaction, saves in it as a person, and works on with the
 * answer before anything is committed. So the save's own answer stands there, whichever way it was
 * made: inside a plugin's transaction, inside one opened through the database handle, or handed the
 * transaction. Only a transaction its caller opened counts, and only while it is open: a save by
 * itself, a dry run included, is answered with what its caller may read.
 *
 * PostgreSQL and MySQL are the evidence: there a read on the pool can't see what the open
 * transaction wrote. SQLite has one connection, so there it can.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  text,
} from "../../../config";
import {
  definePlugin,
  type PluginContext,
  type PluginDefinition,
} from "../../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";

perLanguageStorageSuite();

type Doc = Record<string, unknown>;

/** Read by a rule that names some entries; the entry saved is one of them. */
const SOME = "opentx_some";
/** The same with no read rule. */
const EVERY = "opentx_every";
/** The first again, keeping drafts, so what waits is not in its caller's read. */
const DRAFTS = "opentx_drafts";
const SIGN = "opentx_sign";
const CARD = "opentx_card";
const ALL = [SOME, EVERY, DRAFTS, SIGN];
const EDITOR = "opentx-editor";
/** Run once after the next save of an entry everybody reads, by that save's own hook. */
const next: { hook?: () => Promise<unknown> } = {};

const fields = [
  text({ name: "team", localized: false }),
  text({ name: "shared", localized: false }),
  text({ name: "title", localized: true }),
  fieldGroup({ name: "card", component: CARD }),
];
const open = {
  read: () => true,
  update: () => true,
  publish: () => true,
  unpublish: () => true,
};

/** A plugin with a kind of person of its own, who has no Nextly user. */
const members = {
  name: "members",
  version: "1.0.0",
  nextly: "*",
  contributes: {
    principals: [
      {
        name: "member",
        attributes: {},
        resolve: async () => null,
        lookup: async (id: string) => ({ id, attributes: {} }),
      },
    ],
  },
} as unknown as PluginDefinition;

/** The suite's watch over reads beside an open transaction, off here: these rows make some. */
const watch = Symbol.for("nextly.transactionEscapeObserver");
const watched = globalThis as unknown as Record<symbol, unknown>;

describe.each(getConfiguredTestDialects())(
  "a save inside an open transaction (%s)",
  dialect => {
    let t: TestNextly;
    let ctx: PluginContext;
    let watching: unknown;

    beforeAll(async () => {
      watching = watched[watch];
      watched[watch] = undefined;
      t = await createTestNextly({
        dialect,
        plugins: [
          members,
          definePlugin({
            name: "@test/open-transaction",
            version: "1.0.0",
            nextly: ">=0.0.0",
            init: (given: PluginContext) => {
              ctx = given;
            },
          }),
        ],
        localization: { locales: ["en", "de"], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({ slug: CARD, fields: [text({ name: "words" })] }),
        ],
        collections: [
          defineCollection({
            slug: SOME,
            localized: true,
            access: { read: () => ({ team: { equals: "ours" } }) },
            fields,
          } as never),
          defineCollection({
            slug: EVERY,
            localized: true,
            fields,
            hooks: {
              afterChange: [
                async () => {
                  const { hook } = next;
                  next.hook = undefined;
                  await hook?.();
                },
              ],
            },
          } as never),
          defineCollection({
            slug: DRAFTS,
            status: true,
            versions: { drafts: true },
            access: { read: () => ({ team: { equals: "ours" } }) },
            fields: [text({ name: "team" }), text({ name: "title" })],
          } as never),
        ],
        singles: [
          defineSingle({
            slug: SIGN,
            status: true,
            access: open,
            fields: [text({ name: "shared", localized: false })],
          } as never),
        ],
      });
      await userWhoMay(t, EDITOR, "read", ALL);
      for (const action of ["update", "publish"]) {
        await grantTo(t, EDITOR, action, ALL);
      }
    }, 180_000);
    afterAll(async () => {
      await t?.destroy();
      watched[watch] = watching;
    });

    const words = (value: string) => ({
      title: value,
      card: { words: value },
    });
    const NEW = { title: "new", card: { words: "new" } };
    const asEditor = { overrideAccess: false, user: { id: EDITOR } };

    async function entry(collection: string): Promise<string> {
      const made = (await t.nextly.create({
        collection,
        locale: "en",
        data: {
          team: "ours",
          ...(collection === DRAFTS
            ? { title: "old", status: "published" }
            : { shared: "old", ...words("old") }),
        },
      } as never)) as unknown as { item: { id: string } };
      return String(made.item.id);
    }
    const stored = (collection: string, id: string) =>
      t.nextly.findByID({
        collection,
        id,
        locale: "en",
        ...(collection === DRAFTS ? { draft: true, status: "all" } : {}),
      } as never) as Promise<Doc | undefined>;
    /** The editor's save through the Direct API. */
    const save = async (collection: string, id: string) =>
      (
        (await t.nextly.update({
          collection,
          id,
          locale: "en",
          ...asEditor,
          data: {
            ...(collection === DRAFTS
              ? { title: "new" }
              : { shared: "new", ...words("new") }),
            _overwrite: true,
          },
        } as never)) as unknown as { item: Doc }
      ).item;

    describe.each([
      ["whose read a rule limits", SOME],
      ["who reads every entry", EVERY],
    ])("of an entry, by somebody %s", (_reader, collection) => {
      it("answers the new words by itself", async () => {
        const id = await entry(collection);
        expect(await save(collection, id)).toMatchObject({
          id,
          shared: "new",
          ...NEW,
        });
      });

      it("answers the new words inside a plugin's transaction", async () => {
        const id = await entry(collection);
        const answer = await ctx.db.transaction(() => save(collection, id));
        // What the save hands over itself: its translated values and field groups. The shared field
        // comes with the entry's row, which is asked for below, once it is committed.
        expect(answer).toMatchObject({ id, ...NEW });
        expect(await stored(collection, id)).toMatchObject({
          shared: "new",
          ...NEW,
        });
      });

      // SQLite's handle takes no async transaction.
      it.skipIf(dialect === "sqlite")(
        "answers the new words inside a transaction of the database handle",
        async () => {
          const id = await entry(collection);
          const db = t.adapter.getDrizzle<{
            transaction<T>(work: () => Promise<T>): Promise<T>;
          }>();
          const answer = await db.transaction(() => save(collection, id));
          expect(answer).toMatchObject({ id, ...NEW });
          expect(await stored(collection, id)).toMatchObject(NEW);
        }
      );

      it("answers the new words where it is handed the transaction, for a plugin to work on with", async () => {
        const [id, copy] = [await entry(collection), await entry(EVERY)];
        const { collections } = ctx.services;
        await collections.withTransaction(async tx => {
          const saved = (await collections.updateEntryInTransaction(
            tx,
            collection,
            id,
            { shared: "new", ...words("new"), _overwrite: true },
            { as: "user", user: { id: EDITOR }, locale: "en" } as never
          )) as unknown as Doc;
          expect(saved).toMatchObject({ id, shared: "new", title: "new" });
          await collections.updateEntryInTransaction(
            tx,
            EVERY,
            copy,
            { shared: saved.shared, title: saved.title, _overwrite: true },
            { as: "system", locale: "en" } as never
          );
        });
        expect(await stored(EVERY, copy)).toMatchObject({
          shared: "new",
          title: "new",
        });
      });
    });

    describe("of an entry whose change waits, by somebody a rule limits", () => {
      it("answers with their own read by itself, its own transaction ended", async () => {
        const id = await entry(DRAFTS);
        expect(await save(DRAFTS, id)).toMatchObject({ id, title: "old" });
        expect((await stored(DRAFTS, id))?.title).toBe("new");
      });

      it("answers the change that waits inside a plugin's transaction", async () => {
        const id = await entry(DRAFTS);
        const answer = await ctx.db.transaction(() => save(DRAFTS, id));
        expect(answer).toMatchObject({ id, title: "new" });
        expect((await stored(DRAFTS, id))?.title).toBe("new");
      });

      it("answers with their own read in a hook that runs after another save's commit", async () => {
        const [outer, id] = [await entry(EVERY), await entry(DRAFTS)];
        const answers: Doc[] = [];
        next.hook = async () => answers.push(await save(DRAFTS, id));
        await save(EVERY, outer);
        expect(answers).toMatchObject([{ id, title: "old" }]);
        expect((await stored(DRAFTS, id))?.title).toBe("new");
      });

      it("answers a dry run with their own read, asked inside the update's own transaction", async () => {
        const id = await entry(DRAFTS);
        const tried = (await ctx.services.collections.updateEntry(
          DRAFTS,
          id,
          { title: "new", _overwrite: true },
          { as: "user", user: { id: EDITOR }, dryRun: true } as never
        )) as unknown as { item: Doc; dryRun?: boolean };
        expect(tried.dryRun).toBe(true);
        expect(tried.item).toMatchObject({ id, title: "old" });
        expect((await stored(DRAFTS, id))?.title).toBe("old");
      });

      it("answers with their own read once the transaction opened before it has ended", async () => {
        const id = await entry(DRAFTS);
        await ctx.db.transaction(() => stored(DRAFTS, id));
        expect(await save(DRAFTS, id)).toMatchObject({ id, title: "old" });
        expect((await stored(DRAFTS, id))?.title).toBe("new");
      });

      it("answers with their own read once the transaction opened before it has rolled back", async () => {
        const id = await entry(DRAFTS);
        await expect(
          ctx.db.transaction(async () => {
            await save(DRAFTS, id);
            throw new Error("undone");
          })
        ).rejects.toThrow("undone");
        expect((await stored(DRAFTS, id))?.title).toBe("old");
        expect(await save(DRAFTS, id)).toMatchObject({ id, title: "old" });
      });
    });

    describe.each(["a signed-in user", "a plugin's own person"])(
      "of a Single, by %s",
      who => {
        it.each(["outside any transaction", "inside a plugin's transaction"])(
          "%s answers the new words",
          async where => {
            await t.nextly.updateSingle({
              slug: SIGN,
              data: { shared: "old", status: "published", _overwrite: true },
            } as never);
            const as =
              who === "a signed-in user"
                ? { user: { id: EDITOR } }
                : {
                    principal: await t.nextly.principals.byId(
                      "members:member",
                      "m1"
                    ),
                  };
            const saveSingle = async () =>
              (
                (await t.nextly.updateSingle({
                  slug: SIGN,
                  overrideAccess: false,
                  ...as,
                  data: { shared: "new", _overwrite: true },
                } as never)) as unknown as { item: Doc }
              ).item;
            const answer = (
              where === "outside any transaction"
                ? await saveSingle()
                : await ctx.db.transaction(saveSingle)
            ) as Doc;
            const now = (await t.nextly.findSingle({
              slug: SIGN,
            } as never)) as unknown as Doc;
            expect(now.shared).toBe("new");
            expect(answer.shared).toBe("new");
          }
        );
      }
    );

    // The rows above had a second connection to read on, which can't see the save.
    it.skipIf(dialect === "sqlite")(
      "a read on the pool beside the open transaction finds the old words",
      async () => {
        const id = await entry(EVERY);
        const beside = await ctx.db.transaction(async () => {
          await save(EVERY, id);
          return stored(EVERY, id);
        });
        expect(beside).toMatchObject({ shared: "old", ...words("old") });
      }
    );
  }
);
