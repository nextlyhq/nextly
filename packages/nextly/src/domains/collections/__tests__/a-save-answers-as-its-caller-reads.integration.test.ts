/**
 * A save answers with the document as its caller's own read of it shows it.
 *
 * What a person may read is decided apart from what they may change: a read rule may limit them to
 * the entries a filter matches, or refuse them the read while they may still update. The answer of
 * an update, one entry or many, of a Single, over REST or the Direct API, is that read: the same
 * words, and the id and the new version alone where the read answers nothing. Inside a transaction
 * the caller opened, a save answers with the document as it left it. Nothing in a read differs by what is held for the document. The save itself is kept
 * either way, and those whose read shows a held change, trusted code included, are answered with it.
 * Beside an answer that is such a read, a collection that keeps changes waiting says that none is
 * shown, in the same words after every save.
 *
 * What separates a correct answer from a plausible broken one: field rules run on every answer, so
 * an answer with each hidden field left out still looks judged by the caller's read.
 */
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { runAsPrincipal } from "../../../auth/principal-scope";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { defineCollection, defineSingle, text } from "../../../config";
import { Nextly } from "../../../direct-api/nextly";
import type { PluginDefinition } from "../../../plugins/plugin-context";
import type { Principal } from "../../../plugins/principals/types";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import {
  documentRequests,
  type Doc,
} from "../../field-groups/__tests__/helpers/document-requests";

perLanguageStorageSuite();

const TEAM = "ownread_team";
const NEWS = "ownread_news";
const ABOUT = "ownread_about";
const PLAIN = "ownread_plain";
/** Read and updated by a member, by their own rules. */
const WALL = "ownread_wall";
const BOARD = "ownread_board";
/** The members' too, and keeping no status. */
const SHELF = "ownread_shelf";
const SIGN = "ownread_sign";
const signReads = { count: 0 };
/** Read where a note names the entry, which its rule looks up. */
const NAMED = "ownread_named";
const NOTES = "ownread_notes";
/** The team's, whose reads are counted, and run a statement that fails while `failing.on` holds a transaction. */
const FRAGILE = "ownread_fragile";
const failing: {
  on?: { queryStatement(statement: unknown): Promise<unknown> };
  asked: number;
} = { asked: 0 };
/** The team's, with no versions and no status. */
const LOOSE = "ownread_loose";
const members = { access: { read: () => true, update: () => true } };
const MEMBER = "members:member";
/** A plugin that contributes the member kind of person. */
const membersPlugin = {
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
/** Changes and reads everything, the team's entries by the team's rule. */
const EDITOR = "ownread-editor";
/** May update, and read nothing. */
const WRITER = "ownread-writer";
const HELD = { body: "held words", team: "other" };
const NOT_SHOWN = [
  {
    severity: "notice",
    phase: "waiting-changes",
    code: "WAITING_CHANGES_NOT_SHOWN",
    message:
      "Your change is saved. A change that waits to be published isn't shown to you here.",
  },
];
/** What an answer says of waiting changes, whichever else it says. */
const saidOf = (json: Doc, collection: string, entryId?: string) =>
  ((json.warnings as Doc[] | undefined) ?? [])
    .filter(warning => warning.code === "WAITING_CHANGES_NOT_SHOWN")
    .map(({ collection: named, entryId: of, ...rest }) => {
      expect([named, of]).toEqual([collection, entryId]);
      return rest;
    });

const kept = {
  status: true,
  localized: true,
  versions: { drafts: true },
  fields: [
    text({ name: "title", localized: true }),
    text({ name: "body", localized: true }),
    text({ name: "team", localized: false }),
  ],
} as const;

describe.each(getConfiguredTestDialects())(
  "what a save answers (%s)",
  dialect => {
    let t: TestNextly;
    let editor: Awaited<ReturnType<typeof documentRequests>>;
    let writer: typeof editor;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        plugins: [membersPlugin],
        localization: { locales: ["en", "de"], defaultLocale: "en" },
        collections: [
          defineCollection({
            slug: TEAM,
            ...kept,
            access: { read: () => ({ team: { equals: "ours" } }) },
          } as never),
          defineCollection({ slug: NEWS, ...kept } as never),
          defineCollection({
            slug: FRAGILE,
            ...kept,
            access: { read: () => ({ team: { equals: "ours" } }) },
            hooks: {
              beforeRead: [
                async () => {
                  failing.asked += 1;
                  await failing.on?.queryStatement(
                    sql`SELECT nothing FROM no_such_table`
                  );
                },
              ],
            },
          } as never),
          defineCollection({
            slug: LOOSE,
            access: { read: () => ({ team: { equals: "ours" } }) },
            fields: [text({ name: "title" }), text({ name: "team" })],
          } as never),
          defineCollection({ slug: WALL, ...kept, ...members } as never),
          defineCollection({
            slug: SHELF,
            ...members,
            fields: [text({ name: "title" }), text({ name: "team" })],
          } as never),
          defineCollection({
            slug: NAMED,
            access: {
              read: async () => {
                const { items } = await t.nextly.find({
                  collection: NOTES,
                  limit: 1,
                } as never);
                return items.length > 0;
              },
            },
            fields: [text({ name: "title" }), text({ name: "team" })],
          } as never),
          defineCollection({
            slug: NOTES,
            fields: [text({ name: "title" })],
          }),
          defineCollection({
            slug: PLAIN,
            fields: [text({ name: "title" }), text({ name: "team" })],
          }),
        ],
        singles: [
          defineSingle({ slug: ABOUT, ...kept } as never),
          defineSingle({ slug: BOARD, ...kept, ...members } as never),
          defineSingle({
            slug: SIGN,
            ...members,
            hooks: {
              beforeRead: [
                () => {
                  signReads.count += 1;
                },
              ],
            },
            fields: [text({ name: "title" }), text({ name: "body" })],
          } as never),
        ],
      });
      const all = [TEAM, NEWS, ABOUT, PLAIN, FRAGILE, LOOSE, NAMED];
      await userWhoMay(t, EDITOR, "update", all);
      for (const action of ["read", "publish", "create"]) {
        await grantTo(t, EDITOR, action, all);
      }
      await userWhoMay(t, WRITER, "update", all);
      editor = await documentRequests(t, EDITOR);
      writer = await documentRequests(t, WRITER);
    }, 180_000);
    afterAll(async () => {
      await t?.destroy();
    });

    /** A published entry in both languages, with `held` waiting in English. */
    async function entry(collection: string, held?: Doc): Promise<string> {
      const made = (await t.nextly.create({
        collection,
        locale: "en",
        data: {
          title: "Live",
          team: "ours",
          ...([LOOSE, SHELF, NAMED].includes(collection)
            ? {}
            : { body: "live", status: "published" }),
        },
      } as never)) as unknown as { item: { id: string } };
      const id = String(made.item.id);
      const save = (locale: string, data: Doc) =>
        t.nextly.update({
          collection,
          id,
          locale,
          data: { ...data, _overwrite: true },
        } as never);
      if ([LOOSE, SHELF, NAMED].includes(collection)) return id;
      await save("de", { title: "Da", body: "da", status: "published" });
      if (held) await save("en", held);
      return id;
    }
    /** A Single published in English, with the held change waiting. */
    async function publishedWithHeld(slug: string): Promise<void> {
      for (const data of [
        { title: "Live", body: "live", status: "published" },
        HELD,
      ]) {
        await t.nextly.updateSingle({
          slug,
          locale: "en",
          data: { ...data, _overwrite: true },
        } as never);
      }
    }
    /** The editor's update of an entry's title inside a transaction the caller opened. */
    const updateInside = (
      tx: unknown,
      collectionName: string,
      id: string,
      by: Doc = { user: { id: EDITOR } }
    ) =>
      t
        .getService("collectionsHandler")
        .getEntryService()
        .updateEntryInTransaction(
          tx as never,
          {
            collectionName,
            entryId: id,
            overrideAccess: false,
            ...by,
          } as never,
          { title: "New", _overwrite: true }
        );
    const pathOf = (collection: string, id: string) =>
      `collections/${collection}/entries/${id}`;
    const ownRead = (path: string, locale = "en") =>
      editor.read(path, locale, "&draft=true&status=all");
    /** What the entry's pending change holds, as trusted code reads it. */
    const stored = (collection: string, id: string, locale = "en") =>
      t.nextly.findByID({
        collection,
        id,
        locale,
        draft: true,
        status: "all",
      } as never) as Promise<Doc>;
    const itemsOf = (json: Doc) => json.items as Doc[];

    describe("to a person whose read a filter limits", () => {
      it.each(["en", "de"])("one entry, in %s", async locale => {
        const id = await entry(TEAM, HELD);
        const path = pathOf(TEAM, id);
        const saved = await editor.save(path, locale, { title: "New" });
        expect(saved.status).toBe(200);
        expect((await stored(TEAM, id, locale)).title).toBe("New");
        expect(saved.doc).toEqual(await ownRead(path, locale));
        expect(saidOf(saved.json, TEAM, id)).toEqual(NOT_SHOWN);
      });

      it.each([
        ["by ids", "POST", "/bulk-update", (id: string) => ({ ids: [id] })],
        [
          "by query",
          "PATCH",
          "",
          (id: string) => ({ where: { id: { equals: id } } }),
        ],
      ] as const)("many entries %s", async (_how, method, end, which) => {
        const id = await entry(TEAM, HELD);
        const saved = await editor.send(
          method,
          `collections/${TEAM}/entries${end}`,
          { ...which(id), data: { title: "New", _overwrite: true } }
        );
        expect((await stored(TEAM, id)).title).toBe("New");
        expect(itemsOf(saved.json)).toEqual([await ownRead(pathOf(TEAM, id))]);
        expect(saidOf(saved.json, TEAM, id)).toEqual(NOT_SHOWN);
      });

      it("many entries, with one word for them all", async () => {
        const ids = [await entry(TEAM, HELD), await entry(TEAM)];
        const saved = await editor.send(
          "POST",
          `collections/${TEAM}/entries/bulk-update`,
          { ids, data: { title: "New", _overwrite: true } }
        );
        expect(itemsOf(saved.json)).toHaveLength(2);
        expect(saidOf(saved.json, TEAM)).toEqual([
          {
            ...NOT_SHOWN[0],
            message:
              "Your changes are saved. Changes that wait to be published aren't shown to you here.",
          },
        ]);
      });

      it("the live entry and the same words, once a save goes live", async () => {
        const id = await entry(TEAM);
        const path = pathOf(TEAM, id);
        const saved = await editor.save(path, "en", {
          title: "New",
          status: "published",
        });
        expect(saved.doc).toMatchObject({ title: "New", body: "live" });
        expect(saved.doc).toEqual(await ownRead(path));
        expect(saidOf(saved.json, TEAM, id)).toEqual(NOT_SHOWN);
      });

      it("what an update tried and rolled back leaves, inside it", async () => {
        const id = await entry(TEAM, HELD);
        const tried = (await t.getService("collectionsHandler").updateEntry(
          {
            collectionName: TEAM,
            entryId: id,
            locale: "en",
            overrideAccess: false,
            user: { id: EDITOR },
            dryRun: true,
          } as never,
          { status: "published", team: "ours", _overwrite: true }
        )) as unknown as { data: Doc };
        expect(tried.data).toMatchObject({ body: "held words", team: "ours" });
        expect(tried.data).not.toHaveProperty("_rev");
        expect((await ownRead(pathOf(TEAM, id))).body).toBe("live");
      });

      /**
       * An answer with what names its own entry and moment taken out, and its version as a form:
       * which of its counters a save moves is left out.
       */
      const formOf = ({ json, status }: { json: Doc; status: number }) =>
        JSON.stringify([status, json])
          .replace(/"(id|entryId|slug)":"[^"]*"/g, '"$1":""')
          .replace(/"\w+At":"[^"]*"/g, '""')
          .replace(/"_rev":"[^"]*"/, rev => rev.replace(/\d+/g, "0"));

      it("the same, word for word, whether or not something was held before", async () => {
        const answers = [];
        for (const held of [undefined, HELD]) {
          const id = await entry(TEAM, held);
          answers.push(
            formOf(await editor.save(pathOf(TEAM, id), "en", { title: "New" }))
          );
        }
        expect(answers[1]).toBe(answers[0]);
        expect(answers[0]).not.toContain("_isWorkingDraft");
      });

      it("the same around the words of a language that is not live and holds a change", async () => {
        const answers = [];
        for (const holds of [false, true]) {
          const id = await entry(TEAM);
          const save = (data: Doc) =>
            t.nextly.update({
              collection: TEAM,
              id,
              locale: "de",
              data: { ...data, _overwrite: true },
            } as never);
          await save({ status: "draft" });
          // A shared value of an entry live in English waits, with the German text beside it.
          if (holds) await save({ body: "held words", team: "other" });
          const saved = await editor.save(pathOf(TEAM, id), "de", {
            title: "Neu",
          });
          // The words kept in place show and touch the public pages, those held do neither;
          // nothing else tells the two apart.
          expect(saved.doc.title).toBe(holds ? "Da" : "Neu");
          expect(saved.doc.body).toBe("da");
          const warnings = (saved.json.warnings as Doc[]).filter(
            ({ phase }) => phase !== "cache-expiry"
          );
          answers.push(
            formOf({ ...saved, json: { ...saved.json, warnings } }).replace(
              /"title":"[^"]*"/,
              '"title":""'
            )
          );
        }
        expect(answers[1]).toBe(answers[0]);
      });

      it("the id and the version once their save takes it out of their reach", async () => {
        const id = await entry(TEAM, HELD);
        const saved = await editor.save(pathOf(TEAM, id), "en", {
          status: "published",
        });
        expect(saved.status).toBe(200);
        expect(saved.doc).toEqual({ id, _rev: expect.any(String) });
      });

      it("through the Direct API", async () => {
        const as = { overrideAccess: false, user: { id: EDITOR } } as const;
        const id = await entry(TEAM, HELD);
        const saved = (await new Nextly(as as never).update({
          collection: TEAM,
          id,
          locale: "en",
          data: { title: "New", _overwrite: true },
        } as never)) as unknown as { item: Doc };
        expect(saved.item).toMatchObject({ body: "live", team: "ours" });
        expect(saved.item).not.toHaveProperty("_isWorkingDraft");
      });

      it("the document as saved inside a caller's transaction, where no read is made", async () => {
        const id = await entry(FRAGILE, HELD);
        const inside = (await t.adapter.transaction(async tx => {
          failing.on = tx as never;
          failing.asked = 0;
          try {
            const answer = await updateInside(tx, FRAGILE, id);
            // The caller goes on in the same transaction.
            await tx.select("users", { limit: 1 });
            return answer;
          } finally {
            failing.on = undefined;
          }
        })) as { data: Doc };
        expect(inside.data).toMatchObject({
          id,
          title: "New",
          ...HELD,
          _isWorkingDraft: true,
          _rev: expect.any(String),
        });
        expect(failing.asked).toBe(0);
        expect((await stored(FRAGILE, id)).title).toBe("New");
      });

      it.each([
        ["one after another, of a collection keeping drafts", TEAM],
        ["at once, of one keeping no versions", LOOSE],
      ])(
        "several saves in one transaction, all kept: %s",
        async (_how, collection) => {
          const ids: string[] = [];
          for (let i = 0; i < 6; i += 1) ids.push(await entry(collection));
          const answers = (await t.adapter.transaction(async tx => {
            const save = (id: string) => updateInside(tx, collection, id);
            if (collection === LOOSE) return Promise.all(ids.map(save));
            const made = [];
            for (const id of ids) made.push(await save(id));
            return made;
          })) as { data: Doc }[];
          expect(answers.map(({ data }) => data)).toMatchObject(
            ids.map(id => ({
              id,
              title: "New",
              team: "ours",
              _rev: expect.any(String),
            }))
          );
          for (const id of ids) {
            expect((await stored(collection, id)).title).toBe("New");
          }
        }
      );

      it("the entry's own id, however its letters were sent", async () => {
        const id = await entry(TEAM);
        const saved = await editor.save(pathOf(TEAM, id.toUpperCase()), "en", {
          title: "New",
        });
        // A database that tells the letters apart holds no such entry.
        if (id === id.toUpperCase() || saved.status === 404) return;
        // The version is not compared: its language counter is looked up by the id as it was sent, so
        // where a database ignores letter case it may name another count than the read does.
        const { _rev, ...read } = await ownRead(pathOf(TEAM, id));
        expect(saved.doc).toEqual({ ...read, _rev: expect.any(String) });
        expect(read.id).toBe(id);
        expect(_rev).toEqual(expect.any(String));
      });

      it("the language written alone, with no other one's text", async () => {
        const id = await entry(TEAM);
        const path = pathOf(TEAM, id);
        await t.nextly.update({
          collection: TEAM,
          id,
          locale: "de",
          data: { body: null, status: "published", _overwrite: true },
        } as never);
        const saved = await editor.save(path, "de", { title: "Neu" });
        expect(saved.doc.title).toBe("Da");
        expect(saved.doc.body ?? null).toBeNull();
      });
    });

    describe("to a person who may not read it", () => {
      it.each([
        ["with something held", HELD],
        ["with nothing held", undefined],
      ])("the id and the version, %s", async (_name, held) => {
        const id = await entry(NEWS, held);
        const saved = await writer.save(pathOf(NEWS, id), "en", {
          title: "New",
        });
        expect(saved.status).toBe(200);
        expect((await stored(NEWS, id)).title).toBe("New");
        expect(saved.doc).toEqual({ id, _rev: expect.any(String) });
        expect(saidOf(saved.json, NEWS, id)).toEqual(NOT_SHOWN);
      });

      it("of an entry that keeps no drafts, after a save that is live", async () => {
        const made = (await t.nextly.create({
          collection: PLAIN,
          data: { title: "Live", team: "ours" },
        } as never)) as unknown as { item: { id: string } };
        const id = String(made.item.id);
        const saved = await writer.save(pathOf(PLAIN, id), "en", {
          title: "New",
        });
        expect(saved.doc).toEqual({ id, _rev: expect.any(String) });
        expect(saidOf(saved.json, PLAIN)).toEqual([]);
      });

      it("the same of a Single", async () => {
        await publishedWithHeld(ABOUT);
        const saved = await writer.save(`singles/${ABOUT}`, "en", {
          title: "New",
        });
        expect(saved.status).toBe(200);
        expect(Object.keys(saved.doc).sort()).toEqual(["_rev", "id"]);
        expect(saidOf(saved.json, `single:${ABOUT}`)).toEqual(NOT_SHOWN);
      });
    });

    it("to a person a plugin defines, what is published", async () => {
      const principal = await t.nextly.principals.byId(MEMBER, "m1");
      const data = { title: "New", _overwrite: true };
      const id = await entry(WALL, HELD);
      const saved = (await t.nextly.update({
        principal,
        collection: WALL,
        id,
        locale: "en",
        data,
      } as never)) as unknown as { item: Doc; warnings?: Doc[] };
      expect((await stored(WALL, id)).title).toBe("New");
      expect(saved.item).toMatchObject({ title: "Live", body: "live" });
      expect(saved.item).not.toHaveProperty("_isWorkingDraft");
      expect(saidOf(saved as never, WALL, id)).toEqual(NOT_SHOWN);

      await publishedWithHeld(BOARD);
      const single = (await t.nextly.updateSingle({
        principal,
        slug: BOARD,
        locale: "en",
        data,
      } as never)) as unknown as { item: Doc };
      expect(single.item).toMatchObject({ title: "Live", body: "live" });
      expect(single.item).not.toHaveProperty("_isWorkingDraft");
      expect(single.item._rev).toEqual(expect.any(String));
    });

    it("to such a person, all that is stored where nothing keeps a status", async () => {
      const principal = await t.nextly.principals.byId(MEMBER, "m1");
      const data = { title: "New", _overwrite: true };
      const id = await entry(SHELF);
      const saved = (await t.nextly.update({
        principal,
        collection: SHELF,
        id,
        data,
      } as never)) as unknown as { item: Doc };
      expect(saved.item).toMatchObject({ title: "New", team: "ours" });
      signReads.count = 0;
      const single = (await t.nextly.updateSingle({
        principal,
        slug: SIGN,
        data: { ...data, body: "words" },
      } as never)) as unknown as { item: Doc };
      expect(single.item).toMatchObject({ title: "New", body: "words" });
      // What was stored is all there is to read, so none was made for the answer.
      expect(signReads.count).toBe(0);
    });

    describe("inside a caller's transaction", () => {
      const member = async () => ({
        principal: await t.nextly.principals.byId(MEMBER, "m1"),
      });
      const insideAs = async (collection: string, id: string, by?: Doc) => {
        const { principal } = (by ?? {}) as { principal?: Principal };
        const save = () =>
          t.adapter.transaction(tx =>
            updateInside(tx, collection, id, principal ? {} : by)
          ) as Promise<{ data: Doc }>;
        return (await (principal ? runAsPrincipal(principal, save) : save()))
          .data;
      };

      it("the whole of what is held, to staff who read every entry", async () => {
        const id = await entry(NEWS, HELD);
        expect(await insideAs(NEWS, id)).toMatchObject({
          title: "New",
          ...HELD,
          _isWorkingDraft: true,
        });
      });

      it("to a person a plugin defines, all of it, where a status is kept too", async () => {
        const shelf = await entry(SHELF);
        expect(await insideAs(SHELF, shelf, await member())).toMatchObject({
          id: shelf,
          title: "New",
          team: "ours",
        });
        const wall = await entry(WALL, HELD);
        expect(await insideAs(WALL, wall, await member())).toMatchObject({
          id: wall,
          title: "New",
          ...HELD,
          _isWorkingDraft: true,
        });
      });

      it("to a person whose read rule refuses them, as its save outside one doesn't", async () => {
        const id = await entry(NAMED);
        expect(await insideAs(NAMED, id)).toMatchObject({
          id,
          title: "New",
          team: "ours",
        });
        const outside = await editor.save(pathOf(NAMED, id), "en", {
          title: "Newer",
        });
        expect(outside.doc).toEqual({ id, _rev: expect.any(String) });
      });
    });

    describe("unchanged", () => {
      it("the held change, to a person whose read shows it", async () => {
        const id = await entry(NEWS, HELD);
        const saved = await editor.save(pathOf(NEWS, id), "en", {
          title: "New",
        });
        expect(saved.doc).toMatchObject({
          title: "New",
          ...HELD,
          _isWorkingDraft: true,
        });
        expect(saidOf(saved.json, NEWS)).toEqual([]);
      });

      it("the held change, to trusted code", async () => {
        const id = await entry(TEAM, HELD);
        const saved = (await t.nextly.update({
          collection: TEAM,
          id,
          locale: "en",
          data: { title: "New", _overwrite: true },
        } as never)) as unknown as { item: Doc };
        expect(saved.item).toMatchObject({ ...HELD, _isWorkingDraft: true });
      });

      it("the whole entry, to the person who creates it", async () => {
        const made = await editor.send(
          "POST",
          `collections/${TEAM}/entries?locale=en`,
          { title: "Made", body: "made", team: "other" }
        );
        expect(made.status).toBe(201);
        expect(made.doc).toMatchObject({ title: "Made", team: "other" });
      });
    });
  }
);
