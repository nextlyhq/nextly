/**
 * A language's held text keeps, under a key of its own inside a block's text, what is laid on
 * nothing. A request that sends a value under that key is refused where it is on the document, and
 * has it left out on a block, in a container, in its row and in a block nested in one, saved live
 * and as a waiting change: no part of the waiting change stores it, no read gives it, and what is
 * held under it stays.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineSingle,
  fieldGroup,
  group,
  repeater,
  text,
} from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { UNPLACED } from "../../i18n/shared-structure";

import { one, type Doc } from "./helpers/document-requests";
import { storedParts, storeInPart } from "./helpers/held-snapshots";
import {
  FIRST,
  liveDocument,
  LOCALES,
  noteGroups,
  OTHERS,
  peopleOf,
  PLAIN,
  QUOTE,
  requestsOf,
  waiting,
  type Requests,
} from "./helpers/waiting-notes";

perLanguageStorageSuite();

const PAGES = "own_key_pages";
const HOME = "own_key_home";
const items = () =>
  fieldGroup({ name: "items", components: [QUOTE, PLAIN], repeatable: true });
const shape = {
  localized: true,
  status: true,
  versions: { drafts: true },
  access: { read: () => true },
  fields: [
    text({ name: "title" }),
    items(),
    group({ name: "box", fields: [text({ name: "label" }), items()] }),
    repeater({
      name: "lines",
      fields: [
        text({ name: "caption" }),
        fieldGroup({ name: "block", components: [QUOTE, PLAIN] }),
      ],
    }),
  ],
};
const [FR] = OTHERS;

/** A value under the key, wherever `into` puts one. */
const sent = { [UNPLACED]: { note: "sent", words: "sent" } };
const PLACES: Record<string, Doc> = {
  "a block": { items: [{ _componentType: PLAIN, words: "w", ...sent }] },
  "a container": { box: { label: "l", ...sent } },
  "a block in a container": {
    box: { items: [{ _componentType: PLAIN, words: "w", ...sent }] },
  },
  "a row": { lines: [{ caption: "c", ...sent }] },
  "a block in a row": {
    lines: [
      { caption: "c", block: { _componentType: PLAIN, words: "w", ...sent } },
    ],
  },
};

describeEachDialect("a key the held text keeps for itself", dialect => {
  let t: TestNextly;
  let by: Requests;

  beforeAll(async () => {
    t = await createTestNextly({
      dialect,
      seedPublic: true,
      localization: { locales: [...LOCALES], defaultLocale: FIRST },
      fieldGroups: noteGroups,
      collections: [defineCollection({ slug: PAGES, ...shape })],
      singles: [defineSingle({ slug: HOME, ...shape })],
    });
    await peopleOf(t, [PAGES, HOME]);
    by = await requestsOf(t);
  }, 80_000);

  afterAll(async () => {
    await t?.destroy();
  });

  it.each(Object.keys(PLACES))(
    "is left out of what is sent on %s, waiting and live",
    async place => {
      for (const at of [{ pages: PAGES }, { home: HOME }]) {
        const path = await liveDocument(by, at);
        for (const status of [{}, { status: "published" }]) {
          for (const locale of [FR, FIRST]) {
            const answer = await by.maker.save(path, locale, {
              ...PLACES[place],
              ...status,
            });
            expect(answer.status, JSON.stringify(answer.json)).toBe(200);
            const stored = JSON.stringify([...(await storedParts(t, path))]);
            const shown = JSON.stringify([
              await waiting(by.maker, path, locale),
              await by.visitor(path, locale),
            ]);
            const what = `${locale}, ${JSON.stringify(status)}`;
            expect.soft(stored, `stored, ${what}`).not.toContain("sent");
            expect.soft(shown, `shown, ${what}`).not.toContain("sent");
          }
        }
      }
    },
    60_000
  );

  it("is refused on the document", async () => {
    const path = await liveDocument(by, { pages: PAGES });
    for (const status of [{}, { status: "published" }]) {
      const answer = await by.maker.save(path, FR, {
        title: "t",
        ...sent,
        ...status,
      });
      expect(answer.status).toBe(400);
      expect(JSON.stringify(answer.json)).toContain("UNKNOWN_FIELD");
    }
    expect([...(await storedParts(t, path))]).toEqual([]);
  }, 60_000);

  it("holds what it held where a request sends another under it", async () => {
    const path = await liveDocument(by, { pages: PAGES });
    const plain = { _componentType: PLAIN, words: "w" };
    await by.maker.ok(by.maker.save(path, FIRST, { items: [plain] }));
    const id = String(one((await waiting(by.maker, path, FIRST)).items)?.id);
    await by.maker.ok(
      by.maker.save(path, FR, { items: [{ ...plain, id, words: "mots" }] })
    );
    await storeInPart(t, path, FR, {
      items: { [id]: { words: "mots", note: "earlier" } },
    });
    await by.writer.ok(
      by.writer.save(path, FR, { items: [{ ...plain, id, ...sent }] })
    );
    const held = (await storedParts(t, path)).get(FR)?.items as Doc;
    expect((held[id] as Doc)[UNPLACED]).toEqual({ note: "earlier" });
    for (const who of ["writer", "editor"] as const) {
      const shown = JSON.stringify(await waiting(by[who], path, FR));
      expect(shown, who).not.toContain("earlier");
      expect(shown, who).not.toContain("sent");
    }
  }, 60_000);
});
