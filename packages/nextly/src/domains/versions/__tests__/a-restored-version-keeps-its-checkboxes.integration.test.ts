/**
 * A version restores with every checkbox it holds, on every dialect.
 *
 * SQLite stores a checkbox as 1 or 0, and an entry's version is captured from
 * the stored row, so it holds 1 where the document said true. Restoring it put
 * that 1 back through the ordinary update, whose validation wants true or
 * false: the restore was refused ("locked must be true or false"), and nothing
 * came back. A Single's version holds true and restored. Read as its field
 * says, the stored 1 is true again, so versions already stored restore too.
 *
 * Each case saves a document with every checkbox set, saves it again with
 * every one cleared, and restores the first version: the checkbox on the
 * document, in a group, in a repeater's row and in a field group must all be
 * set again, read from the working draft the restore writes.
 *
 * @module domains/versions/__tests__/a-restored-version-keeps-its-checkboxes.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import {
  checkbox,
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  repeater,
  text,
} from "../../../config";
import { STORAGE_MODES } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";

type Doc = Record<string, unknown>;

/** Every checkbox set, or every one cleared, with a word beside each. */
const content = (on: boolean, title: string): Doc => ({
  title,
  locked: on,
  box: { flag: on, words: `box ${title}` },
  lines: [{ flag: on, words: `line ${title}` }],
  card: { flag: on, line: `card ${title}` },
  status: "published",
});

/** The checkboxes a document holds, wherever they are. */
function checkboxesOf(doc: Doc): Doc {
  const lines = doc.lines as Doc[] | undefined;
  const card = doc.card as Doc | Doc[] | undefined;
  return {
    title: doc.title,
    locked: doc.locked,
    box: (doc.box as Doc | undefined)?.flag,
    line: lines?.[0]?.flag,
    card: (Array.isArray(card) ? card[0] : card)?.flag,
  };
}

const CASES = STORAGE_MODES.flatMap(({ perLanguageStorage }) =>
  [false, true].flatMap(translated =>
    (["entry", "Single"] as const).map(kind => ({
      name: [
        kind,
        translated ? "two languages" : "one",
        perLanguageStorage ? "today" : "earlier",
      ].join(", "),
      perLanguageStorage,
      translated,
      kind,
    }))
  )
);

describe.each(getConfiguredTestDialects())(
  "a restored version's checkboxes (%s)",
  dialect => {
    describe.each(CASES)(
      "$name",
      ({ perLanguageStorage, translated, kind }) => {
        let t: TestNextly;
        let key = "";

        beforeAll(async () => {
          const options = {
            localized: translated,
            status: true,
            versions: { drafts: true },
            fields: [
              text({ name: "title" }),
              checkbox({ name: "locked" }),
              group({
                name: "box",
                fields: [checkbox({ name: "flag" }), text({ name: "words" })],
              }),
              repeater({
                name: "lines",
                fields: [checkbox({ name: "flag" }), text({ name: "words" })],
              }),
              fieldGroup({ name: "card", component: "card" }),
            ],
          };
          t = await createTestNextly({
            dialect,
            perLanguageStorage,
            ...(translated
              ? { localization: { locales: ["en", "de"], defaultLocale: "en" } }
              : {}),
            fieldGroups: [
              defineFieldGroup({
                slug: "card",
                localized: translated,
                fields: [checkbox({ name: "flag" }), text({ name: "line" })],
              }),
            ],
            collections: [defineCollection({ slug: "pages", ...options })],
            singles: [defineSingle({ slug: "home", ...options })],
          });
          await superAdminUser(t, "editor");
          ({ key } = await t
            .getService("apiKeyService")
            .createApiKey("editor", {
              name: "editor",
              tokenType: "full-access",
              expiresIn: "unlimited",
            }));
        }, 120_000);

        afterAll(() => t?.destroy());

        async function ask(
          method: "GET" | "POST" | "PATCH",
          path: string,
          body?: Doc
        ): Promise<{ status: number; json: Doc }> {
          const handlers = createDynamicHandlers();
          const response = await handlers[method](
            new Request(`http://localhost/api/${path}`, {
              method,
              headers: {
                origin: "http://localhost",
                "content-type": "application/json",
                authorization: `Bearer ${key}`,
              },
              ...(body ? { body: JSON.stringify(body) } : {}),
            }),
            {
              params: Promise.resolve({
                params: path.split("?")[0]!.split("/"),
              }),
            }
          );
          const text = await response.text();
          return {
            status: response.status,
            json: (text ? JSON.parse(text) : {}) as Doc,
          };
        }

        /** The document as its editor reads it: the working draft over the live one. */
        async function draftOf(id: string | undefined): Promise<Doc> {
          const locale = translated ? { locale: "en" } : {};
          return (
            kind === "entry"
              ? await t.nextly.findByID({
                  collection: "pages",
                  id: id!,
                  draft: true,
                  status: "all",
                  depth: 0,
                  overrideAccess: true,
                  ...locale,
                } as never)
              : await t.nextly.findSingle({
                  slug: "home",
                  draft: true,
                  depth: 0,
                  overrideAccess: true,
                  ...locale,
                } as never)
          ) as Doc;
        }

        it("brings every checkbox back as the version held it", async () => {
          const query = translated ? "?locale=en" : "";
          let path = "singles/home";
          let id: string | undefined;
          if (kind === "entry") {
            const created = await ask(
              "POST",
              `collections/pages/entries${query}`,
              content(true, "one")
            );
            expect(created.status, JSON.stringify(created.json)).toBe(201);
            id = ((created.json.item ?? created.json.data) as Doc).id as string;
            path = `collections/pages/entries/${id}`;
          } else {
            const created = await ask("PATCH", `${path}${query}`, {
              ...content(true, "one"),
              _overwrite: true,
            });
            expect(created.status, JSON.stringify(created.json)).toBe(200);
          }
          const cleared = await ask("PATCH", `${path}${query}`, {
            ...content(false, "two"),
            _overwrite: true,
          });
          expect(cleared.status, JSON.stringify(cleared.json)).toBe(200);
          expect(checkboxesOf(await draftOf(id))).toEqual({
            title: "two",
            locked: false,
            box: false,
            line: false,
            card: false,
          });

          // The first version, which holds every checkbox set.
          const listed = (await ask("GET", `${path}/versions?limit=50`)).json;
          const numbers = ((listed.items ?? listed.data) as Doc[])
            .map(version => Number(version.versionNo))
            .filter(versionNo => Number.isInteger(versionNo))
            .sort((a, b) => a - b);
          const restored = await ask(
            "POST",
            `${path}/versions/${numbers[0]}/restore`,
            { _overwrite: true }
          );
          expect(restored.status, JSON.stringify(restored.json)).toBe(200);

          expect(checkboxesOf(await draftOf(id))).toEqual({
            title: "one",
            locked: true,
            box: true,
            line: true,
            card: true,
          });
        }, 120_000);
      }
    );
  }
);
