/**
 * An editor who reads every document is answered their save whole: the text of the answer, held or
 * live, of an entry and of a Single, with linked entries and field groups, letter for letter.
 *
 * The admin's form takes this answer as its new starting point, so a key that moved, went missing or
 * came to it would reach every editor. Ids, times and names made from ids are made alike first.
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
  number,
  relationship,
  repeater,
  text,
} from "../../../config";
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

const PAGES = "whole_pages";
const AUTHORS = "whole_authors";
const HOME = "whole_home";
const EDITOR = "whole-editor";

/** Each answer as the form is given it. */
const ANSWERS: Record<string, string> = {
  "an entry, held": String.raw`{"message":"Entry updated successfully","item":{"status":"published","slug":"live","stars":3,"author":"id-1","lines":[{"id":"id-2","words":"one"},{"id":"id-3","words":"two"}],"title":"New","note":{"id":"id-4","weight":5,"words":"changed"},"id":"id-5","createdAt":"time","updatedAt":"time","firstPublishedAt":"time","_isWorkingDraft":true,"_rev":"2.en:1"}}`,
  "an entry, held, with what it links to": String.raw`{"message":"Entry updated successfully","item":{"status":"published","slug":"live","stars":3,"author":{"id":"id-1","label":"Ana","slug":"ana","createdAt":"time","updatedAt":"time","title":"Ana"},"lines":[{"id":"id-2","words":"one"},{"id":"id-3","words":"two"}],"title":"New","note":{"id":"id-4","weight":5,"words":"changed"},"id":"id-5","createdAt":"time","updatedAt":"time","firstPublishedAt":"time","_isWorkingDraft":true,"_rev":"2.en:1"}}`,
  "an entry, live, with what it links to": String.raw`{"message":"Entry updated successfully","item":{"id":"id-1","created_at":"time","updated_at":"time","status":"published","first_published_at":"time","slug":"live","stars":4,"author":{"id":"id-2","label":"Ana","slug":"ana","createdAt":"time","updatedAt":"time","title":"Ana"},"lines":[{"id":"id-3","words":"one"},{"id":"id-4","words":"two"}],"title":"New","note":{"id":"id-5","created_at":"time","updated_at":"time","weight":2,"words":"noted"},"_rev":"2.en:2"},"warnings":[{"phase":"cache-expiry","collection":"whole_pages","code":"CACHE_EXPIRY_DEFERRED","message":"The change is saved. Its public pages may show the previous version for a while.","severity":"notice"}]}`,
  "a Single, held": String.raw`{"message":"Single \"whole_home\" updated.","item":{"status":"published","slug":"whole_home","stars":3,"author":{"id":"id-1","label":"Ana","slug":"ana","createdAt":"time","updatedAt":"time","title":"Ana"},"lines":[{"id":"id-2","words":"one"},{"id":"id-3","words":"two"}],"title":"New","note":{"id":"id-4","weight":5,"words":"changed"},"id":"id-5","createdAt":"time","updatedAt":"time","firstPublishedAt":"time","_isWorkingDraft":true,"_rev":"3.en:1"}}`,
  "a Single, live": String.raw`{"message":"Single \"whole_home\" updated.","item":{"id":"id-1","status":"published","slug":"whole_home","stars":4,"author":{"id":"id-2","label":"Ana","slug":"ana","createdAt":"time","updatedAt":"time","title":"Ana"},"lines":[{"id":"id-3","words":"one"},{"id":"id-4","words":"two"}],"title":"New","createdAt":"time","updatedAt":"time","firstPublishedAt":"time","note":{"id":"id-5","created_at":"time","updated_at":"time","weight":2,"words":"noted"},"_rev":"5.en:3"},"warnings":[{"phase":"cache-expiry","collection":"single:whole_home","code":"CACHE_EXPIRY_DEFERRED","message":"The change is saved. Its public pages may show the previous version for a while.","severity":"notice"}]}`,
};

/** An answer's text with every id numbered in the order it comes, and each time made the same. */
function madeAlike(json: unknown): string {
  const ids = new Map<string, string>();
  return JSON.stringify(json)
    .replace(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g,
      id => ids.get(id) ?? (ids.set(id, `id-${ids.size + 1}`), ids.get(id)!)
    )
    .replace(/"(\w+(?:At|_at))":("[^"]*"|\d+)/g, '"$1":"time"')
    .replace(/"slug":"([a-z]+)-\d+"/g, '"slug":"$1"');
}

describe.each(getConfiguredTestDialects())(
  "the whole answer of a save (%s)",
  dialect => {
    let t: TestNextly;
    let editor: Awaited<ReturnType<typeof documentRequests>>;

    beforeAll(async () => {
      const kept = {
        status: true,
        localized: true,
        versions: { drafts: true },
        fields: [
          text({ name: "title", localized: true }),
          number({ name: "stars", localized: false }),
          relationship({ name: "author", relationTo: AUTHORS }),
          repeater({ name: "lines", fields: [text({ name: "words" })] }),
          fieldGroup({ name: "note", component: "whole_note" }),
        ],
      };
      t = await createTestNextly({
        dialect,
        localization: { locales: ["en", "de"], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({
            slug: "whole_note",
            fields: [
              text({ name: "words" }),
              number({ name: "weight", localized: false }),
            ],
          }),
        ],
        collections: [
          defineCollection({
            slug: AUTHORS,
            fields: [text({ name: "title" })],
          }),
          defineCollection({ slug: PAGES, ...kept } as never),
        ],
        singles: [defineSingle({ slug: HOME, ...kept } as never)],
      });
      await userWhoMay(t, EDITOR, "update", [PAGES, HOME]);
      for (const action of ["read", "publish"]) {
        await grantTo(t, EDITOR, action, [PAGES, HOME, AUTHORS]);
      }
      editor = await documentRequests(t, EDITOR);
    }, 180_000);
    afterAll(async () => {
      await t?.destroy();
    });

    const made = async (collection: string, data: Doc): Promise<string> =>
      String(
        (
          (await t.nextly.create({ collection, data } as never)) as unknown as {
            item: { id: string };
          }
        ).item.id
      );
    const whole = (author: string) => ({
      title: "Live",
      stars: 3,
      author,
      lines: [{ words: "one" }, { words: "two" }],
      note: { words: "noted", weight: 2 },
      status: "published",
    });
    /** A change as the form sends it: held, then with the status that puts it live. */
    const CHANGES: Record<string, Doc> = {
      held: { title: "New", note: { words: "changed", weight: 5 } },
      live: { title: "New", stars: 4, status: "published" },
    };

    it.each([
      ["an entry, held", "held", ""],
      ["an entry, held, with what it links to", "held", "&depth=1"],
      ["an entry, live, with what it links to", "live", "&depth=1"],
    ])("%s", async (name, change, more) => {
      const id = await made(
        PAGES,
        whole(await made(AUTHORS, { title: "Ana" }))
      );
      const saved = await editor.send(
        "PATCH",
        `collections/${PAGES}/entries/${id}?locale=en${more}`,
        { ...CHANGES[change], _overwrite: true }
      );
      expect(saved.status).toBe(200);
      expect(madeAlike(saved.json)).toBe(ANSWERS[name]);
    });

    it.each([
      ["a Single, held", "held"],
      ["a Single, live", "live"],
    ])("%s", async (name, change) => {
      await t.nextly.updateSingle({
        slug: HOME,
        data: {
          ...whole(await made(AUTHORS, { title: "Ana" })),
          _overwrite: true,
        },
      } as never);
      const saved = await editor.send("PATCH", `singles/${HOME}?locale=en`, {
        ...CHANGES[change],
        _overwrite: true,
      });
      expect(saved.status).toBe(200);
      expect(madeAlike(saved.json)).toBe(ANSWERS[name]);
    });
  }
);
