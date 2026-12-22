/**
 * Publishing a document's shared part alone after a held save added a field-group instance.
 *
 * In a held change the structure is the shared part's and the text is each language's
 * (docs/localization/index.mdx, "Translating repeaters, groups and components"). So publishing the
 * shared part alone puts no language's text live, and never throws the held text away: where the
 * shared part keeps a draft of its own, the new instance goes live and its text stays held in the
 * language's draft; where it keeps none, nothing goes live and the draft stays. Either way, publishing
 * the language afterwards puts the instance live with its text.
 *
 * Both kinds of field group: one whose fields are translated, and one whose fields are not.
 */
// Set before the harness boots: signing API keys reads it once.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  text,
} from "../../../config";
import { describeEachDialectAndStorage } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

import { documentRequests, type Doc } from "./helpers/document-requests";

const MAKER = "shared-alone-maker";

/** Each instance's kind and words, as a read gives them. */
const wordsOf = (value: unknown): { kind: unknown; words: unknown }[] =>
  (Array.isArray(value) ? value : value ? [value] : []).map(item => ({
    kind: (item as Doc)._componentType,
    words: (item as Doc).words ?? null,
  }));

describeEachDialectAndStorage(
  "the shared part published alone keeps a held instance",
  (dialect, { perLanguageStorage }) => {
    let t: TestNextly;
    let by: Awaited<ReturnType<typeof documentRequests>>;
    let made = 0;

    beforeAll(async () => {
      const shape = {
        localized: true,
        status: true,
        versions: { drafts: true },
        fields: [
          text({ name: "title" }),
          fieldGroup({ name: "lead", components: ["card", "panel"] }),
        ],
      };
      t = await createTestNextly({
        dialect,
        perLanguageStorage,
        fieldGroups: [
          // Its words are translated.
          defineFieldGroup({
            slug: "card",
            localized: true,
            fields: [text({ name: "words" })],
          }),
          // Its words are not.
          defineFieldGroup({
            slug: "panel",
            fields: [text({ name: "words" })],
          }),
        ],
        collections: [
          defineCollection({ slug: "shared_alone_pages", ...shape }),
        ],
        // A Single of its own for each case, so no case starts from another's held change.
        singles: [1, 2, 3, 4].map(n =>
          defineSingle({ slug: `shared_alone_home_${n}`, ...shape })
        ),
        localization: { locales: ["en", "de"], defaultLocale: "en" },
      });
      await superAdminUser(t, MAKER);
    }, 120_000);

    beforeEach(async () => {
      by = await documentRequests(t, MAKER);
    });

    afterAll(async () => {
      await t?.destroy();
    });

    /** A published document with no lead: an entry, or one of the Singles. */
    async function published(kind: "entry" | "Single", n: number) {
      if (kind === "Single") {
        const path = `singles/shared_alone_home_${n}`;
        await by.ok(
          by.save(path, "en", { title: "one", lead: null, status: "published" })
        );
        return path;
      }
      const created = await by.ok(
        by.send(
          "POST",
          "collections/shared_alone_pages/entries?locale=en&fallback-locale=none",
          {
            title: "one",
            slug: `one-${++made}`,
            status: "published",
            lead: null,
          }
        )
      );
      return `collections/shared_alone_pages/entries/${String(created.id)}`;
    }

    for (const kind of ["entry", "Single"] as const) {
      for (const [n, lead] of [
        [1, { _componentType: "panel", words: "untranslated words" }],
        [2, { _componentType: "card", words: "translated words" }],
      ] as const) {
        it(`${kind}, ${lead._componentType}: the held text is never thrown away, and goes live with its language`, async () => {
          const path = await published(kind, n);
          await by.ok(by.save(path, "en", { lead }));
          const held = [{ kind: lead._componentType, words: lead.words }];

          const shared = await by.publish(path, { locales: [], shared: true });
          expect(shared.status, JSON.stringify(shared.json)).toBe(200);

          // The held change is still there to read and to publish.
          expect(wordsOf((await by.read(path, "en", "&draft=1")).lead)).toEqual(
            held
          );
          // Where the shared part keeps a draft of its own, its structure went live, and no
          // language's text with it.
          const live = wordsOf((await by.read(path, "en")).lead);
          expect(live).toEqual(
            perLanguageStorage
              ? [{ kind: lead._componentType, words: null }]
              : []
          );

          // The language published, the instance is live with its text.
          await by.ok(by.publish(path, { locales: ["en"], shared: true }));
          expect(wordsOf((await by.read(path, "en")).lead)).toEqual(held);
        });

        it(`${kind}, ${lead._componentType}: the language and the shared part published together put it live whole`, async () => {
          const path = await published(kind, n + 2);
          await by.ok(by.save(path, "en", { lead }));
          const held = [{ kind: lead._componentType, words: lead.words }];

          const both = await by.publish(path, {
            locales: ["en"],
            shared: true,
          });
          expect(both.status, JSON.stringify(both.json)).toBe(200);

          expect(wordsOf((await by.read(path, "en")).lead)).toEqual(held);
          expect(wordsOf((await by.read(path, "en", "&draft=1")).lead)).toEqual(
            held
          );
        });
      }
    }
  }
);
