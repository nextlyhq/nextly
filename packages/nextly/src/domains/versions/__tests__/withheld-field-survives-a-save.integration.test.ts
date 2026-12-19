/**
 * A save that leaves out a field its writer may not read keeps what is stored
 * in it.
 *
 * An editor who loses access to a field while they have unsaved edits no
 * longer has it on screen, so their next save doesn't name it: at the top of
 * the document, inside a group, or inside a group without a name. Leaving it
 * out says nothing about it, and must not clear it for those who may read it.
 *
 * @module domains/versions/__tests__/withheld-field-survives-a-save.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { group, text } from "../../../config";
import { STORAGE_MODES } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";

type Doc = Record<string, unknown>;

const POSTS = "posts";
const HOME = "home";
const EDITOR = "editor-1";

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

/** Read by nobody but the system; `writable` leaves the writing open. */
const withheld = (name: string, writable: boolean) =>
  text({
    name,
    access: { read: () => false, ...(writable ? {} : { update: () => false }) },
  });

const fieldsOf = (writable: boolean) => [
  text({ name: "title" }),
  withheld("atTop", writable),
  group({
    name: "box",
    fields: [text({ name: "shown" }), withheld("inBox", writable)],
  }),
  // Without a name, which `group` asks for: a layout, its field stored beside
  // the document's own.
  { type: "group", fields: [withheld("inLayout", writable)] } as never,
];

const FULL = {
  title: "Opened",
  atTop: "kept",
  box: { shown: "Opened", inBox: "kept" },
  inLayout: "kept",
};
/** What the editor sends: all they can see, and none of what they can't. */
const SENT = { title: "Edited", box: { shown: "Edited" }, _overwrite: true };

const stands = (document: Doc) => ({
  title: document.title,
  atTop: document.atTop,
  box: {
    shown: (document.box as Doc).shown,
    inBox: (document.box as Doc).inBox,
  },
  inLayout: document.inLayout,
});

const CASES = getConfiguredTestDialects().flatMap(dialect =>
  STORAGE_MODES.flatMap(storage =>
    [true, false].flatMap(writable =>
      (["a draft", "a live document"] as const).map(standing => ({
        dialect,
        storage,
        layout: storage.name,
        writable,
        standing,
      }))
    )
  )
);

describe.each(CASES)(
  "a withheld field left out of a save ($dialect, $layout, writable $writable, $standing)",
  ({ dialect, storage, writable, standing }) => {
    const status = standing === "a draft" ? "draft" : "published";

    async function boot(): Promise<TestNextly> {
      const open = () => true;
      current = await createTestNextly({
        dialect,
        perLanguageStorage: storage.perLanguageStorage,
        collections: [
          // Declared plainly: `defineCollection` refuses a group without a
          // name, which a site's stored definition may hold.
          {
            slug: POSTS,
            status: true,
            versions: { drafts: true },
            access: { read: open, update: open, publish: open },
            fields: fieldsOf(writable),
          },
        ],
        singles: [
          {
            slug: HOME,
            status: true,
            versions: { drafts: true },
            access: { read: open, update: open, publish: open },
            fields: fieldsOf(writable),
          },
        ],
      });
      await userWhoMay(current, EDITOR, "read", [POSTS, HOME]);
      await grantTo(current, EDITOR, "update", [POSTS, HOME]);
      await grantTo(current, EDITOR, "publish", [POSTS, HOME]);
      return current;
    }

    it("stays as stored on an entry, saved and then published", async () => {
      const t = await boot();
      const { item } = await t.nextly.create({
        collection: POSTS,
        data: { ...FULL, status },
      });
      const id = (item as { id: string }).id;
      const asEditor = { overrideAccess: false, user: { id: EDITOR } };
      const stored = async () =>
        stands(
          (await t.nextly.findByID({
            collection: POSTS,
            id,
            draft: true,
            overrideAccess: true,
          })) as Doc
        );

      await t.nextly.update({ collection: POSTS, id, data: SENT, ...asEditor });
      const expected = {
        ...FULL,
        title: "Edited",
        box: { shown: "Edited", inBox: "kept" },
      };
      expect(await stored()).toEqual(expected);

      // Refused or not: what is stored in the field is what it was.
      await t.nextly
        .update({
          collection: POSTS,
          id,
          data: { ...SENT, status: "published" },
          ...asEditor,
        })
        .catch(() => undefined);
      expect(await stored()).toEqual(expected);
    });

    it("stays as stored on a Single, saved and then published", async () => {
      const t = await boot();
      await t.nextly.updateSingle({
        slug: HOME,
        data: { ...FULL, status, _overwrite: true },
      });
      const asEditor = { overrideAccess: false, user: { id: EDITOR } };
      const stored = async () =>
        stands(
          (await t.nextly.findSingle({
            slug: HOME,
            draft: true,
            overrideAccess: true,
          })) as Doc
        );

      await t.nextly.updateSingle({ slug: HOME, data: SENT, ...asEditor });
      const expected = {
        ...FULL,
        title: "Edited",
        box: { shown: "Edited", inBox: "kept" },
      };
      expect(await stored()).toEqual(expected);

      await t.nextly.updateSingle({
        slug: HOME,
        data: { ...SENT, status: "published" },
        ...asEditor,
      });
      expect(await stored()).toEqual(expected);
    });
  }
);
