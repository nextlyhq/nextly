/**
 * An answer that is its caller's own read, in the cases around the plain one.
 *
 * Who is asked about: a key by its own grants and not its owner's, a person who may not read through
 * every way to save, a visitor. What the read brings: linked entries and field groups as the read
 * shows them, the values a read hook adds and not those an after-change hook added, nothing of an
 * entry a hook sent it to. What it costs: the read rule is asked once for the saves of one call.
 * When it fails: the save stands, and the failure is logged. And the words beside it: beside the
 * answer of that save alone, and of none inside a caller's transaction, which has nowhere to say
 * them.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { apiKeyScope } from "../../../auth/authenticated-scope";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  relationship,
  text,
} from "../../../config";
import { Nextly } from "../../../direct-api/nextly";
import { withSideEffectWarnings } from "../../../hooks/side-effect-warnings";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import {
  documentRequests,
  type Doc,
} from "../../field-groups/__tests__/helpers/document-requests";

import { DRY_RUN_CONTEXT } from "../services/update-dry-run";

perLanguageStorageSuite();

const TEAM = "beside_team";
const NEWS = "beside_news";
const AUTHORS = "beside_authors";
const ECHO = "beside_echo";
const EDITOR = "beside-editor";
const WRITER = "beside-writer";

/** How often the team's read rule was asked, and what its read hooks were handed. */
const asked = { rule: 0, contexts: [] as unknown[] };
/** What the next read of a team entry does instead of reading it. */
const next: { fails?: boolean; goesTo?: string } = {};
/** Run after a save of an echo entry. */
const then: { save?: () => Promise<unknown> } = {};

const kept = { status: true, localized: true, versions: { drafts: true } };
const words = [
  text({ name: "title", localized: true }),
  text({ name: "body", localized: true }),
  text({ name: "team", localized: false }),
];

describe.each(getConfiguredTestDialects())(
  "what comes with a save's answer (%s)",
  dialect => {
    let t: TestNextly;
    const logged: string[] = [];

    beforeAll(async () => {
      const keep = (message: unknown) => logged.push(String(message));
      t = await createTestNextly({
        dialect,
        logger: { debug() {}, info() {}, warn: keep, error: keep } as never,
        localization: { locales: ["en", "de"], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({
            slug: "beside_note",
            fields: [text({ name: "words" })],
          }),
        ],
        collections: [
          defineCollection({
            slug: AUTHORS,
            fields: [text({ name: "title" })],
          }),
          defineCollection({
            slug: TEAM,
            ...kept,
            access: {
              read: () => {
                asked.rule += 1;
                return { team: { equals: "ours" } };
              },
            },
            fields: [
              ...words,
              text({
                name: "stamp",
                localized: false,
                hooks: { afterChange: [() => "after the change"] },
              }),
              relationship({ name: "author", relationTo: AUTHORS }),
              fieldGroup({ name: "note", component: "beside_note" }),
            ],
            hooks: {
              beforeOperation: [
                ({ operation, args }: { operation: string; args: Doc }) =>
                  operation === "read" && next.goesTo !== undefined
                    ? { ...args, id: next.goesTo }
                    : undefined,
              ],
              beforeRead: [
                ({ context }: { context: unknown }) => {
                  asked.contexts.push(context);
                  if (next.fails) throw new Error("the read hook broke");
                },
              ],
              afterRead: [
                ({ data }: { data: Doc | Doc[] }) => {
                  for (const one of [data].flat()) one.readBy = "a read hook";
                  return data;
                },
              ],
            },
          } as never),
          defineCollection({
            slug: NEWS,
            ...kept,
            access: {
              read: ({ user }: { user?: { id?: unknown } }) => {
                asked.rule += 1;
                return user?.id === EDITOR;
              },
            },
            fields: words,
          } as never),
          defineCollection({
            slug: ECHO,
            fields: [text({ name: "title" })],
            hooks: { afterChange: [() => then.save?.()] },
          } as never),
        ],
      });
      const all = [TEAM, NEWS, ECHO];
      await userWhoMay(t, EDITOR, "update", all);
      for (const action of ["read", "publish"]) {
        await grantTo(t, EDITOR, action, [...all, AUTHORS]);
      }
      await userWhoMay(t, WRITER, "update", all);
    }, 180_000);
    afterAll(async () => {
      await t?.destroy();
    });

    async function entry(collection: string, more: Doc = {}): Promise<string> {
      const made = (await t.nextly.create({
        collection,
        data: {
          title: "Live",
          ...(collection === ECHO || collection === AUTHORS
            ? {}
            : { body: "live", team: "ours", status: "published" }),
          ...more,
        },
      } as never)) as unknown as { item: { id: string } };
      return String(made.item.id);
    }
    const hold = (collection: string, id: string, data: Doc) =>
      t.nextly.update({
        collection,
        id,
        data: { ...data, _overwrite: true },
      } as never);
    const pathOf = (collection: string, id: string) =>
      `collections/${collection}/entries/${id}`;
    const as = (id: string) =>
      ({ overrideAccess: false, user: { id } }) as const;
    const change = { title: "New", _overwrite: true };
    const bare = (id: string) => ({ id, _rev: expect.any(String) });
    const said = (warnings: unknown) =>
      ((warnings as Doc[] | undefined) ?? []).filter(
        ({ code }) => code === "WAITING_CHANGES_NOT_SHOWN"
      );
    const entries = () => t.getService("collectionsHandler").getEntryService();
    const inside = (
      tx: unknown,
      user: string,
      collectionName: string,
      entryId: string
    ) =>
      entries().updateEntryInTransaction(
        tx as never,
        { collectionName, entryId, ...as(user) } as never,
        change
      ) as Promise<{ data?: unknown }>;

    describe("whose read it is", () => {
      it("a key's own, whatever its owner may read", async () => {
        const id = await entry(NEWS);
        const { permissions, roles } = t.nextly as unknown as {
          permissions: {
            find(a: Doc): Promise<{ items: { id: string; slug: string }[] }>;
          };
          roles: { create(a: Doc): Promise<{ item: { id: string } }> };
        };
        const update = (await permissions.find({ limit: 1000 })).items.find(
          ({ slug }) => slug === `update-${NEWS}`
        )!;
        const role = await roles.create({
          data: {
            name: "Updates",
            slug: "updates",
            permissionIds: [update.id],
          },
        });
        const { key } = await t
          .getService("apiKeyService")
          .createApiKey(EDITOR, {
            name: "updates alone",
            tokenType: "role-based",
            roleId: role.item.id,
            expiresIn: "unlimited",
          } as never);
        const path = pathOf(NEWS, id);
        const response = await createDynamicHandlers().PATCH(
          new Request(`http://localhost/api/${path}`, {
            method: "PATCH",
            headers: {
              origin: "http://localhost",
              "content-type": "application/json",
              authorization: `Bearer ${key}`,
            },
            body: JSON.stringify(change),
          }),
          { params: Promise.resolve({ params: path.split("/") }) }
        );
        expect(response.status).toBe(200);
        expect(((await response.json()) as Doc).item).toEqual(bare(id));

        // Named by the call alone, with no request around it.
        const called = (await t.getService("collectionsHandler").updateEntry(
          {
            collectionName: NEWS,
            entryId: id,
            ...as(EDITOR),
            authenticatedScope: apiKeyScope([
              { slug: update.slug, action: "update", resource: NEWS },
            ]),
          } as never,
          change
        )) as { data?: unknown };
        expect(called.data).toEqual(bare(id));
      });

      it("nobody's: a visitor's update is refused, and answers no document", async () => {
        const id = await entry(NEWS);
        await expect(
          new Nextly({ overrideAccess: false } as never).update({
            collection: NEWS,
            id,
            data: change,
          } as never)
        ).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
      });

      it("none, through every way to save, but the document as saved inside a caller's transaction", async () => {
        const ids = [await entry(NEWS), await entry(NEWS)];
        await hold(NEWS, ids[0], { body: "held words" });
        const by = await documentRequests(t, WRITER);
        const many = await by.send(
          "POST",
          `collections/${NEWS}/entries/bulk-update`,
          { ids, data: change }
        );
        expect(many.json.items).toEqual(ids.map(bare));
        const direct = (await new Nextly(as(WRITER) as never).update({
          collection: NEWS,
          id: ids[0],
          data: change,
        } as never)) as unknown as Doc;
        expect(direct.item).toEqual(bare(ids[0]));
        const inOne = await t.adapter.transaction(tx =>
          inside(tx, WRITER, NEWS, ids[0])
        );
        expect(inOne.data).toMatchObject({
          id: ids[0],
          title: "New",
          body: "held words",
        });
        const tried = (await t.getService("collectionsHandler").updateEntry(
          {
            collectionName: NEWS,
            entryId: ids[0],
            ...as(WRITER),
            dryRun: true,
          } as never,
          change
        )) as { data?: unknown };
        expect(tried.data).toEqual({ id: ids[0] });
      });
    });

    describe("what the read brings", () => {
      it("linked entries, field groups and a read hook's values, as the read has them", async () => {
        const author = await entry(AUTHORS);
        const id = await entry(TEAM, {
          author,
          note: { words: "live words" },
        });
        await hold(TEAM, id, { note: { words: "held words" } });
        const by = await documentRequests(t, EDITOR);
        const saved = await by.send(
          "PATCH",
          `${pathOf(TEAM, id)}?depth=1`,
          change
        );
        const read = await by.send(
          "GET",
          `${pathOf(TEAM, id)}?depth=1&draft=true&status=all&fallback-locale=none`
        );
        expect(saved.doc).toEqual(read.doc);
        expect(saved.doc).toMatchObject({
          author: { id: author, title: "Live" },
          note: { words: "live words" },
          readBy: "a read hook",
        });
        // What the change's own hook made of the answer is not in a read.
        expect(saved.doc.stamp ?? null).toBeNull();
      });

      it("every language's version, where every language's status moves", async () => {
        const id = await entry(TEAM);
        const by = await documentRequests(t, EDITOR);
        const saved = await by.send("PATCH", `${pathOf(TEAM, id)}?locale=*`, {
          status: "published",
          _overwrite: true,
        });
        expect(saved.status).toBe(200);
        expect(saved.doc).toMatchObject({ title: "Live", body: "live" });
        expect(saved.doc._rev).toMatch(/^\d+\.de:\d+,en:\d+$/);
      });

      it("nothing of another entry a hook sends the read to", async () => {
        const [id, other] = [await entry(TEAM), await entry(TEAM)];
        next.goesTo = other;
        try {
          const by = await documentRequests(t, EDITOR);
          const saved = await by.send("PATCH", pathOf(TEAM, id), change);
          expect(saved.doc).toEqual(bare(id));
        } finally {
          next.goesTo = undefined;
        }
      });

      it("the id and the version where it fails, which is logged", async () => {
        const id = await entry(TEAM);
        const by = await documentRequests(t, EDITOR);
        logged.length = 0;
        next.fails = true;
        try {
          const saved = await by.send("PATCH", pathOf(TEAM, id), change);
          expect(saved.status).toBe(200);
          expect(saved.doc).toEqual(bare(id));
        } finally {
          next.fails = undefined;
        }
        expect(logged).toContain(
          "The saved entry could not be read as its caller"
        );
        const pending = (await t.nextly.findByID({
          collection: TEAM,
          id,
          draft: true,
        } as never)) as Doc;
        expect(pending.title).toBe("New");
      });

      it("for a dry run, by hooks told that it is one", async () => {
        const id = await entry(TEAM);
        asked.contexts.length = 0;
        const { notices } = await withSideEffectWarnings(() =>
          t.getService("collectionsHandler").updateEntry(
            {
              collectionName: TEAM,
              entryId: id,
              ...as(EDITOR),
              dryRun: true,
            } as never,
            change
          )
        );
        expect(asked.contexts.length).toBeGreaterThan(0);
        for (const context of asked.contexts) {
          expect(context).toMatchObject({ [DRY_RUN_CONTEXT]: true });
        }
        // Nothing was saved, so nothing says that it is.
        expect(said(notices)).toEqual([]);
      });
    });

    describe("what a call of a hundred saves asks", () => {
      it.each([
        // Asked once for them all, and by each entry's own read where there is one.
        ["of a person who reads all of it", NEWS, 1],
        ["of a person a filter limits", TEAM, 101],
      ])("%s", async (_who, collection, times) => {
        const ids: string[] = [];
        for (let i = 0; i < 100; i += 1) ids.push(await entry(collection));
        asked.rule = 0;
        const saved = await t
          .getService("collectionsHandler")
          .bulkUpdateEntries({
            collectionName: collection,
            ids,
            data: change,
            ...as(EDITOR),
          } as never);
        expect(saved.successCount).toBe(100);
        expect(asked.rule).toBe(times);
      });

      it("nothing, where the call answers with ids alone", async () => {
        const id = await entry(TEAM);
        asked.rule = 0;
        const { notices } = await withSideEffectWarnings(() =>
          t.adapter.transaction(tx =>
            entries().updateEntriesInTransaction(
              tx as never,
              { collectionName: TEAM, ...as(EDITOR) } as never,
              [{ id, data: change }]
            )
          )
        );
        expect(asked.rule).toBe(0);
        expect(said(notices)).toEqual([]);
      });
    });

    describe("the words beside the answer", () => {
      it("are said of no save inside a caller's transaction, a hook's own included", async () => {
        const [outer, inner] = [await entry(ECHO), await entry(TEAM)];
        const { result, notices } = await withSideEffectWarnings(() =>
          t.adapter.transaction(async tx => {
            then.save = () => inside(tx, EDITOR, TEAM, inner);
            try {
              return [
                await inside(tx, EDITOR, ECHO, outer),
                await inside(tx, EDITOR, TEAM, inner),
              ];
            } finally {
              then.save = undefined;
            }
          })
        );
        expect(result.map(({ data }) => (data as Doc).id)).toEqual([
          outer,
          inner,
        ]);
        expect(said(notices)).toEqual([]);
        for (const [collection, id] of [
          [ECHO, outer],
          [TEAM, inner],
        ]) {
          const kept = (await t.nextly.findByID({
            collection,
            id,
            draft: true,
          } as never)) as Doc;
          expect(kept.title).toBe("New");
        }
      });

      it("belong to the save they are about, not to the one whose hook made it", async () => {
        const [outer, inner] = [await entry(ECHO), await entry(TEAM)];
        let nested: Doc | undefined;
        then.save = async () => {
          nested = (await new Nextly(as(EDITOR) as never).update({
            collection: TEAM,
            id: inner,
            data: change,
          } as never)) as unknown as Doc;
        };
        try {
          const by = await documentRequests(t, EDITOR);
          const saved = await by.save(pathOf(ECHO, outer), "en", {
            title: "New",
          });
          expect(saved.status).toBe(200);
          expect(said(nested?.warnings)).toHaveLength(1);
          expect(said(saved.json.warnings)).toEqual([]);
        } finally {
          then.save = undefined;
        }
      });
    });
  }
);
