/**
 * A plugin's check of a write (`mayWriteEntry`) judges the fields inside a group and a list too: it
 * answers no where the body sends one its person may not set another value, at any depth, and yes
 * where the body sends such a field as it is stored, or leaves it out. The write it checked does
 * what it said. And a field that holds a field group whose own fields have edit rules says so
 * (`fieldPartsHaveEditRules`).
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  repeater,
  text,
} from "../../config";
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
const EDITOR = "inside-editor";
const identity = { user: { id: EDITOR } } as never;

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

const notTheEditor = ({ user }: { user?: { id?: string } | null }) =>
  user?.id !== EDITOR;
const kept = () => text({ name: "kept", access: { update: notTheEditor } });

const fields = () => [
  text({ name: "title" }),
  group({
    name: "box",
    fields: [
      text({ name: "note" }),
      kept(),
      group({ name: "deep", fields: [text({ name: "note" }), kept()] }),
      // The group itself is not the editor's to change, nor is a field in it.
      group({
        name: "whole",
        access: { update: notTheEditor },
        fields: [text({ name: "note" }), kept()],
      } as never),
    ],
  }),
  repeater({ name: "items", fields: [text({ name: "note" }), kept()] }),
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
    whole: { note: "stored", kept: "stored" },
  },
  items: [
    { note: "first", kept: "first's" },
    { note: "second", kept: "second's" },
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
  return current;
}

/** What the document holds of the fields the bodies below send. */
const heldOf = (document: unknown): Doc => {
  const { title, box, items } = JSON.parse(JSON.stringify(document)) as Doc;
  return { title, box, items };
};

/** A document at the values, and the check and the write of one body to it as the editor. */
async function documentOf(t: TestNextly, kind: "an entry" | "a Single") {
  const as = { overrideAccess: false, user: { id: EDITOR } };
  if (kind === "a Single") {
    await t.nextly.updateSingle({
      slug: HOME,
      data: { ...VALUES, _overwrite: true },
    } as never);
    return {
      check: (data: Doc) => mayWriteEntry(identity, { single: HOME, data }),
      write: (data: Doc) =>
        t.nextly.updateSingle({
          slug: HOME,
          data: { ...data, _overwrite: true },
          ...as,
        } as never),
      read: async () =>
        heldOf(
          await t.nextly.findSingle({
            slug: HOME,
            overrideAccess: true,
          } as never)
        ),
    };
  }
  const { item } = await t.nextly.create({ collection: PAGES, data: VALUES });
  const id = String(item.id);
  return {
    check: (data: Doc) =>
      mayWriteEntry(identity, { collection: PAGES, id, data }),
    write: (data: Doc) =>
      t.nextly.update({
        collection: PAGES,
        id,
        data: { ...data, _overwrite: true },
        ...as,
      } as never),
    read: async () =>
      heldOf(
        await t.nextly.findByID({ collection: PAGES, id, overrideAccess: true })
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
          const before = await read();
          const data = body(before as never);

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
        const data = body((await read()) as never);

        expect(await check(data)).toBe(true);
        await write(data);
        expect(await read()).toMatchObject(data);
      });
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
