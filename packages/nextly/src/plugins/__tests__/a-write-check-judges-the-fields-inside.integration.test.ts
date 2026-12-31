/**
 * A plugin's check of a write (`mayWriteEntry`) judges the fields inside a group and a list too: it
 * answers no where the body sends one its person may not set, at any depth, and yes where the body
 * sends such a field as they are shown it, or leaves it out. The write it checked does what it said. And a field that holds a field group whose own fields have edit rules says so
 * (`fieldPartsHaveEditRules`). A collection or a Single the site hasn't got holds no document, so the
 * check of one answers no, and so does the check of a delete (`mayDeleteEntry`).
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  grantTo,
  superAdminUser,
  userWhoMay,
} from "../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  password,
  repeater,
  text,
} from "../../config";
import { getService } from "../../di";
import { dispatchCollections } from "../../dispatcher/handlers/collection-dispatcher";
import type { ServiceContainer } from "../../services";
import { mayDeleteEntry } from "../entry-delete-access";
import { mayWriteEntry } from "../entry-write-access";
import { fieldPartsHaveEditRules } from "../field-parts-rules";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../test-nextly";

type Doc = Record<string, unknown>;

const PAGES = "inside_pages";
const HOME = "inside_home";
/** Made in the Visual Schema Builder, once the site has started. */
const BUILT = "inside_built";
const EDITOR = "inside-editor";
/** May update the documents, and read none. */
const WRITER = "inside-writer";
const identityOf = (id: string) => ({ user: { id } }) as never;

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

const notTheEditor = ({ user }: { user?: { id?: string } | null }) =>
  user?.id !== EDITOR && user?.id !== WRITER;
const kept = () => text({ name: "kept", access: { update: notTheEditor } });
/** Fields the editor may not set and is not shown: by a rule, for everybody, and a password. */
const unshown = () => [
  text({
    name: "veiled",
    access: { read: notTheEditor, update: notTheEditor },
  }),
  text({
    name: "sealed",
    admin: { hidden: true },
    access: { update: notTheEditor },
  }),
  password({ name: "secret", access: { update: notTheEditor } }),
];
const UNSHOWN = { veiled: "stored", sealed: "stored", secret: "stored-pass" };

const fields = () => [
  text({ name: "title" }),
  group({
    name: "box",
    fields: [
      text({ name: "note" }),
      kept(),
      ...unshown(),
      group({ name: "deep", fields: [text({ name: "note" }), kept()] }),
      // The group itself is not the editor's to change, nor is a field in it.
      group({
        name: "whole",
        access: { update: notTheEditor },
        fields: [text({ name: "note" }), kept(), ...unshown()],
      } as never),
    ],
  }),
  repeater({
    name: "items",
    fields: [text({ name: "note" }), kept(), ...unshown()],
  }),
  fieldGroup({ name: "open", component: "insideopen" } as never),
  fieldGroup({ name: "ruled", component: "insideruled" } as never),
  group({
    name: "holder",
    fields: [fieldGroup({ name: "ruled", component: "insideruled" } as never)],
  }),
  fieldGroup({ name: "carrier", component: "insidecarrier" } as never),
];

const VALUES: Doc = {
  title: "stored",
  box: {
    note: "stored",
    kept: "stored",
    deep: { note: "stored", kept: "stored" },
    whole: { note: "stored", kept: "stored", ...UNSHOWN },
    ...UNSHOWN,
  },
  items: [
    { note: "first", kept: "first's", ...UNSHOWN },
    { note: "second", kept: "second's", ...UNSHOWN },
  ],
};

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    fieldGroups: [
      defineFieldGroup({
        slug: "insideopen",
        fields: [text({ name: "note", access: { update: true } })],
      }),
      defineFieldGroup({
        slug: "insideruled",
        fields: [text({ name: "note" }), kept()],
      }),
      defineFieldGroup({
        slug: "insidecarrier",
        fields: [
          fieldGroup({ name: "held", component: "insideruled" } as never),
        ],
      }),
    ],
    collections: [defineCollection({ slug: PAGES, fields: fields() })],
    singles: [defineSingle({ slug: HOME, fields: fields() })],
  });
  await userWhoMay(current, EDITOR, "read", [PAGES, HOME]);
  await grantTo(current, EDITOR, "update", [PAGES, HOME]);
  await userWhoMay(current, WRITER, "update", [PAGES, HOME]);
  return current;
}

/** What the document holds of the fields the bodies below send. */
const heldOf = (document: unknown): Doc => {
  const { title, box, items } = JSON.parse(JSON.stringify(document)) as Doc;
  return { title, box, items };
};

const all = { overrideAccess: true };
const as = { overrideAccess: false, user: { id: EDITOR } };
/** What the editor's form holds: their own read, without the hidden fields. */
const shown = { ...as, showHiddenFields: false };

/**
 * A document at the values: the check of one body to it, the write of it as the editor, what it
 * holds, and what the editor is shown of it.
 */
async function documentOf(t: TestNextly, kind: "an entry" | "a Single") {
  if (kind === "a Single") {
    await t.nextly.updateSingle({
      slug: HOME,
      data: { ...VALUES, _overwrite: true },
    } as never);
    return {
      check: (data: Doc, who = EDITOR) =>
        mayWriteEntry(identityOf(who), { single: HOME, data }),
      write: (data: Doc) =>
        t.nextly.updateSingle({
          slug: HOME,
          data: { ...data, _overwrite: true },
          ...as,
        } as never),
      read: async (by: Doc = all) =>
        heldOf(await t.nextly.findSingle({ slug: HOME, ...by } as never)),
    };
  }
  const { item } = await t.nextly.create({ collection: PAGES, data: VALUES });
  const id = String(item.id);
  return {
    check: (data: Doc, who = EDITOR) =>
      mayWriteEntry(identityOf(who), { collection: PAGES, id, data }),
    write: (data: Doc) =>
      t.nextly.update({
        collection: PAGES,
        id,
        data: { ...data, _overwrite: true },
        ...as,
      } as never),
    read: async (by: Doc = all) =>
      heldOf(
        await t.nextly.findByID({ collection: PAGES, id, ...by } as never)
      ),
  };
}

type Body = (stored: { box: Doc; items: Doc[] }) => Doc;

/** Bodies that send a value the editor may not set. */
const REFUSED: [string, Body][] = [
  ["in a group", ({ box }) => ({ box: { ...box, kept: "sent" } })],
  [
    "in a group inside it",
    ({ box }) => ({
      box: { ...box, deep: { ...(box.deep as Doc), kept: "sent" } },
    }),
  ],
  [
    "in a group that isn't theirs, inside it",
    ({ box }) => ({
      box: { ...box, whole: { ...(box.whole as Doc), note: "sent" } },
    }),
  ],
  ["emptied in a group", ({ box }) => ({ box: { ...box, kept: null } })],
  [
    "in a list's row",
    ({ items }) => ({ items: [items[0], { ...items[1], kept: "sent" }] }),
  ],
  [
    "in a row the list doesn't hold yet",
    ({ items }) => ({ items: [...items, { note: "third", kept: "sent" }] }),
  ],
  [
    "of another row, by its place",
    ({ items }) => ({
      items: [{ ...items[0], kept: "second's" }, items[1]],
    }),
  ],
];

/** Bodies that send none. */
const ALLOWED: [string, Body][] = [
  [
    "sends a group back with another note",
    ({ box }) => ({ box: { ...box, note: "sent" } }),
  ],
  [
    "leaves it out of a group",
    ({ box }) => ({ box: { note: "sent", deep: box.deep, whole: box.whole } }),
  ],
  [
    "moves the rows, each with its own",
    ({ items }) => ({ items: [items[1], items[0]] }),
  ],
  [
    "adds a row without it",
    ({ items }) => ({ items: [...items, { note: "third" }] }),
  ],
  ["sends another field", () => ({ title: "sent" })],
];

describe.each(getConfiguredTestDialects())(
  "a check of a write, inside its groups and lists (integration, %s)",
  dialect => {
    describe.each(["an entry", "a Single"] as const)("of %s", kind => {
      it.each(REFUSED)(
        "answers no to a value its person may not set, %s",
        async (_where, body) => {
          const { check, write, read } = await documentOf(
            await boot(dialect),
            kind
          );
          const data = body((await read(shown)) as never);

          expect(await check(data)).toBe(false);
          // As the check says, the write keeps what is stored there.
          await write(data);
          expect(await read()).not.toMatchObject(data);
        }
      );

      it.each(ALLOWED)("answers yes to a body that %s", async (_what, body) => {
        const { check, write, read } = await documentOf(
          await boot(dialect),
          kind
        );
        const data = body((await read(shown)) as never);

        expect(await check(data)).toBe(true);
        await write(data);
        expect(await read()).toMatchObject(data);
      });
    });

    describe.each(["an entry", "a Single"] as const)(
      "of %s, for a field its person may not set",
      kind => {
        /** The check of a group and of a list's row that send `more` beside what is shown. */
        const checks = async (more: Doc, who?: string) => {
          const { check, read } = await documentOf(await boot(dialect), kind);
          const { box, items } = (await read(shown)) as {
            box: Doc;
            items: Doc[];
          };
          return Promise.all([
            check({ box: { ...box, ...more } }, who),
            check({ items: [{ ...items[0], ...more }, items[1]] }, who),
          ]);
        };

        it.each([
          ["veiled", "stored"],
          ["sealed", "stored"],
          ["secret", "stored-pass"],
        ])(
          "answers the same to every value of %s, which they aren't shown",
          async (name, stored) => {
            for (const value of [stored, "another", null]) {
              expect(await checks({ [name]: value })).toEqual([false, false]);
            }
            expect(await checks({ note: "sent" })).toEqual([true, true]);
          },
          60_000
        );

        it("answers yes to the value they are shown alone", async () => {
          const { check, read } = await documentOf(await boot(dialect), kind);
          const { box, items } = (await read(shown)) as {
            box: Doc;
            items: Doc[];
          };
          expect(box).toMatchObject({ kept: "stored" });
          for (const name of Object.keys(UNSHOWN)) {
            expect(box).not.toHaveProperty(name);
          }

          expect(await check({ box, items })).toBe(true);
          expect(await check({ box: { ...box, kept: "sent" } })).toBe(false);
          const { kept: _kept, ...rest } = box;
          expect(await check({ box: rest })).toBe(true);
        });

        it("answers the same to every value of somebody who may not read the document", async () => {
          for (const kept of ["stored", "another"]) {
            const { check } = await documentOf(await boot(dialect), kind);
            expect(await check({ box: { note: "sent", kept } }, WRITER)).toBe(
              false
            );
          }
          const { check } = await documentOf(await boot(dialect), kind);
          expect(await check({ box: { note: "sent" } }, WRITER)).toBe(true);
        }, 60_000);
      }
    );

    describe("of a document in what the site may not have", () => {
      afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
      });

      it("answers no for a collection and a Single the site hasn't got, and for one asked as the other", async () => {
        const t = await boot(dialect);
        const { item } = await t.nextly.create({
          collection: PAGES,
          data: VALUES,
        });
        const id = String(item.id);
        const editor = identityOf(EDITOR);
        for (const check of [
          { collection: "no_such_collection", id },
          { collection: "no_such_collection", id, status: "published" },
          { collection: HOME, id },
          { single: "no_such_single" },
          { single: PAGES },
        ]) {
          expect(await mayWriteEntry(editor, check)).toBe(false);
        }
        expect(await mayWriteEntry(editor, { collection: PAGES, id })).toBe(
          true
        );
      }, 60_000);

      it("judges an entry of a collection made in the Visual Schema Builder since the start", async () => {
        vi.stubEnv("NODE_ENV", "development");
        const t = await boot(dialect);
        const asked = { collection: BUILT, id: "no-such-entry" };
        const owner = identityOf(await superAdminUser(t, "inside-owner"));
        expect(await mayWriteEntry(owner, asked)).toBe(false);
        await dispatchCollections(
          {} as ServiceContainer,
          "createCollection",
          {},
          {
            name: BUILT,
            label: BUILT,
            fields: [{ name: "title", type: "text" }],
          }
        );
        const { item } = await t.nextly.create({
          collection: BUILT,
          data: { title: "stored" },
        });
        expect(await mayWriteEntry(owner, asked)).toBe(false);
        expect(
          await mayWriteEntry(owner, { ...asked, id: String(item.id) })
        ).toBe(true);
      }, 60_000);

      it("answers no of a delete too, and judges one of an entry that is there", async () => {
        const t = await boot(dialect);
        const { item } = await t.nextly.create({
          collection: PAGES,
          data: VALUES,
        });
        const id = String(item.id);
        const owner = identityOf(await superAdminUser(t, "inside-owner"));
        for (const collection of ["no_such_collection", HOME]) {
          expect(await mayDeleteEntry(owner, { collection, id })).toBe(false);
        }
        expect(await mayDeleteEntry(owner, { collection: PAGES, id })).toBe(
          true
        );
      }, 60_000);

      it("doesn't answer no because the site couldn't say what it has", async () => {
        const t = await boot(dialect);
        const { item } = await t.nextly.create({
          collection: PAGES,
          data: VALUES,
        });
        vi.spyOn(
          getService("collectionRegistryService"),
          "getAllSlugs"
        ).mockRejectedValue(new Error("unreachable"));
        expect(
          await mayWriteEntry(identityOf(EDITOR), {
            collection: PAGES,
            id: String(item.id),
          })
        ).toBe(true);
      }, 60_000);
    });

    it.each([
      ["a field group with an edit rule on a field of its own", "ruled", true],
      ["a group that holds one", "holder", true],
      ["a field group that holds one", "carrier", true],
      ["a field group whose one rule is written as true", "open", false],
      ["a group with a rule of the collection's", "box", false],
      ["a text field", "title", false],
      ["a field the collection doesn't have", "unlisted", false],
    ])(
      "says whether the parts of %s have edit rules",
      async (_what, field, answer) => {
        await boot(dialect);

        expect(
          await fieldPartsHaveEditRules({ collection: PAGES, field })
        ).toBe(answer);
      }
    );
  }
);
