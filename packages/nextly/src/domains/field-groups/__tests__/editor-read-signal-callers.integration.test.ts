/**
 * Who the editor's read tells of a language's change kept whole that edits shared values, among
 * callers who are not super admins, for an entry and a Single.
 *
 * The signal rides on the editor's read of a pending change, which shows that change to a caller
 * who may change the document or publish it. So a caller who may edit, and one who may only
 * publish, are told; a caller who may only read, and a key whose scope is reading, are shown the
 * live document and told nothing. A caller a field rule keeps from the shared field is told all the
 * same, by design: the refusal of publishing the language alone would otherwise come with no word
 * of why. The field itself, and its held value, stay out of that caller's read.
 *
 * The plausible broken answers: a signal on a read that shows no pending change (a reader learns a
 * change waits), one that carries the hidden field with it, and one judged before the caller's
 * draft view is decided.
 */
// Set before the harness boots: signing API keys reads it once.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  grantTo,
  superAdminUser,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { defineCollection, defineSingle, text } from "../../../config";
import {
  describeEachDialect,
  STORAGE_MODES,
} from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

import { documentRequests } from "./helpers/document-requests";

const MAKER = "signal-maker";
/** May read and change the documents; a field rule keeps the shared field from them. */
const FIELD_BLIND = "signal-field-blind";
/** May read and publish the documents, not change them. */
const PUBLISHER = "signal-publisher";
/** May read the documents alone. */
const READER = "signal-reader";
/** The shared value French's change holds, which a caller kept from the field must not read. */
const HELD = "held-in-french";

const PAGES = "signal_pages";
const SINGLES = 4;
const singleSlug = (n: number) => `signal_home_${n}`;

const HOLDERS = ["an entry", "the Single"] as const;
type Holder = (typeof HOLDERS)[number];

describeEachDialect(
  "who the editor's read tells of shared changes",
  dialect => {
    // Only kept whole does the read judge a language's change for shared edits.
    describe.each(STORAGE_MODES.filter(mode => !mode.perLanguageStorage))(
      "$name",
      ({ perLanguageStorage }) => {
        let t: TestNextly;
        let maker: Awaited<ReturnType<typeof documentRequests>>;
        let singles = 0;

        const shape = {
          localized: true,
          status: true,
          versions: { drafts: true, maxPerDoc: false as const },
          fields: [
            text({ name: "title" }),
            text({
              name: "sharedFlag",
              localized: false,
              access: {
                read: ({ user }: { user?: { id?: unknown } | null }) =>
                  user?.id !== FIELD_BLIND,
              },
            }),
          ],
        };
        const access = {
          read: () => true,
          update: () => true,
          publish: () => true,
        };

        beforeAll(async () => {
          t = await createTestNextly({
            dialect,
            perLanguageStorage,
            collections: [
              defineCollection({
                slug: PAGES,
                ...shape,
                access: { create: () => true, ...access },
              }),
            ],
            singles: Array.from({ length: SINGLES }, (_, n) =>
              defineSingle({ slug: singleSlug(n + 1), ...shape, access })
            ),
            localization: { locales: ["en", "fr"], defaultLocale: "en" },
          });
          const slugs = [
            PAGES,
            ...Array.from({ length: SINGLES }, (_, n) => singleSlug(n + 1)),
          ];
          await superAdminUser(t, MAKER);
          await userWhoMay(t, FIELD_BLIND, "read", slugs);
          await grantTo(t, FIELD_BLIND, "update", slugs);
          await userWhoMay(t, PUBLISHER, "read", slugs);
          await grantTo(t, PUBLISHER, "publish", slugs);
          await userWhoMay(t, READER, "read", slugs);
          maker = await documentRequests(t, MAKER);
        }, 120_000);

        afterAll(async () => {
          await t?.destroy();
        });

        /** Live in English and French, then a French change that edits the shared value too. */
        async function heldInFrench(what: Holder): Promise<string> {
          let path: string;
          if (what === "an entry") {
            const created = await maker.ok(
              maker.send(
                "POST",
                `collections/${PAGES}/entries?locale=en&fallback-locale=none`,
                { title: "one", sharedFlag: "live", status: "published" }
              )
            );
            path = `collections/${PAGES}/entries/${String(created.id)}`;
          } else {
            path = `singles/${singleSlug(++singles)}`;
            await maker.ok(
              maker.save(path, "en", {
                title: "one",
                sharedFlag: "live",
                status: "published",
              })
            );
          }
          await maker.ok(
            maker.save(path, "fr", { title: "un", status: "published" })
          );
          await maker.ok(
            maker.save(path, "fr", { title: "deux", sharedFlag: HELD })
          );
          return path;
        }

        /** The editor's read of French, as `as` asks it. */
        const frenchDraft = (
          as: Awaited<ReturnType<typeof documentRequests>>,
          path: string
        ) =>
          as.send(
            "GET",
            `${path}?locale=fr&fallback-locale=none&status=all&draft=1`
          );

        it.each(HOLDERS)(
          "tells a caller who may edit %s, though a field rule keeps the shared field and its held value from them",
          async what => {
            const path = await heldInFrench(what);
            const blind = await documentRequests(t, FIELD_BLIND);
            const read = await blind.ok(frenchDraft(blind, path));
            expect(read).toMatchObject({
              title: "deux",
              _sharedChangesPending: true,
              _sharedChangesKeptWhole: true,
            });
            expect(read).not.toHaveProperty("sharedFlag");
            expect(JSON.stringify(read)).not.toContain(HELD);
          }
        );

        it.each(HOLDERS)(
          "tells a caller who may only publish %s",
          async what => {
            const path = await heldInFrench(what);
            const publisher = await documentRequests(t, PUBLISHER);
            expect(
              await publisher.ok(frenchDraft(publisher, path))
            ).toMatchObject({
              title: "deux",
              _sharedChangesPending: true,
              _sharedChangesKeptWhole: true,
            });
          }
        );

        it.each(HOLDERS)(
          "tells nothing to a caller who may only read %s, nor to a key whose scope is reading, each shown the live document",
          async what => {
            const path = await heldInFrench(what);
            for (const as of [
              await documentRequests(t, READER),
              await documentRequests(t, MAKER, "read-only"),
            ]) {
              const answer = await frenchDraft(as, path);
              // Served, the live document: an answer refused would show nothing either way.
              expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(
                300
              );
              expect(answer.doc).toMatchObject({
                title: "un",
                sharedFlag: "live",
              });
              const said = JSON.stringify(answer.json);
              expect(said).not.toContain(HELD);
              expect(said).not.toContain("deux");
              expect(answer.doc).not.toHaveProperty("_sharedChangesPending");
              expect(answer.doc).not.toHaveProperty("_sharedChangesKeptWhole");
            }
          }
        );
      }
    );
  }
);
