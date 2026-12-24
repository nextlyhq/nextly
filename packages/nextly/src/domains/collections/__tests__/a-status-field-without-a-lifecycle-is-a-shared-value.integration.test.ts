/**
 * A translated collection or Single with no Draft/Published lifecycle may have a field of its own
 * named `status`: a business value, shared by every language where it is not translated. A save of
 * it in one language changes what every language shows, so it is a shared change and each other
 * language's field rules are asked of it, as for any shared value. On a document with a lifecycle,
 * `status` is the lifecycle's: a status save moves the language it is made in and is judged as a
 * status move, never as a shared change.
 *
 * The status field's rule lets the French editor change it where English is not among the
 * languages asked, and an editor allowed everywhere always. Three languages, so a language neither
 * written nor the default is asked as well. Entries and Singles, each asked the same. Run on
 * per-language storage, every installation's layout, so each case is production-reachable.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { defineCollection, defineSingle, text } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { documentRequests } from "../../field-groups/__tests__/helpers/document-requests";

const FR_EDITOR = "bst-fr-editor";
const EVERYWHERE = "bst-everywhere";
const CALLERS = [FR_EDITOR, EVERYWHERE] as const;
const LANGUAGES = ["en", "fr", "de"] as const;

/** The status field's rule: the French editor only where English is not asked. */
const statusRule = ({
  user,
  locales,
}: {
  user?: { id?: unknown } | null;
  locales?: readonly string[];
}) => user?.id === EVERYWHERE || !(locales ?? []).includes("en");

/** No lifecycle: `status` is a business value, shared by every language. */
const business = [
  text({ name: "title" }),
  text({ name: "status", localized: false, access: { update: statusRule } }),
];
/**
 * With a lifecycle: `status` is the lifecycle's, which a code-first entity may not declare as a field
 * of its own (the name is reserved to the lifecycle).
 */
const lifecycle = [text({ name: "title" })];
const access = {
  read: () => true,
  update: () => true,
  publish: () => true,
  unpublish: () => true,
};
const HOLDERS = ["an entry", "a Single"] as const;
type Holder = (typeof HOLDERS)[number];
const singleOf = (caller: string) =>
  `bst_home_${caller === EVERYWHERE ? "e" : "f"}`;
const LIVE_SINGLE = "bst_live_home";

describe.each(getConfiguredTestDialects())(
  "a status field without a lifecycle is a shared value (%s, per-language storage, production-reachable)",
  dialect => {
    let t: TestNextly;
    /** One the status rule allows in every language, who writes each document first. */
    let seeder: Awaited<ReturnType<typeof documentRequests>>;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage: true,
        localization: { locales: [...LANGUAGES], defaultLocale: "en" },
        collections: [
          defineCollection({
            slug: "bst_pages",
            localized: true,
            fields: [...business],
            access: { ...access, create: () => true },
          }),
          defineCollection({
            slug: "bst_posts",
            localized: true,
            status: true,
            fields: [...lifecycle],
            access: { ...access, create: () => true },
          }),
        ],
        singles: [
          ...CALLERS.map(caller =>
            defineSingle({
              slug: singleOf(caller),
              localized: true,
              fields: [...business],
              access,
            })
          ),
          defineSingle({
            slug: LIVE_SINGLE,
            localized: true,
            status: true,
            fields: [...lifecycle],
            access,
          }),
        ],
      });
      expect(t.adapter.dialect).toBe(dialect);
      const slugs = [
        "bst_pages",
        "bst_posts",
        ...CALLERS.map(singleOf),
        LIVE_SINGLE,
      ];
      for (const caller of CALLERS) {
        await userWhoMay(t, caller, "read", slugs);
        for (const action of ["create", "update", "publish", "unpublish"]) {
          await grantTo(t, caller, action, slugs);
        }
      }
      seeder = await documentRequests(t, EVERYWHERE);
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    /** `what`, its status "open" in every language. */
    async function openOne(what: Holder, caller: string) {
      if (what === "an entry") {
        const created = await seeder.ok(
          seeder.send("POST", "collections/bst_pages/entries?locale=en", {
            title: "one",
            status: "open",
          })
        );
        return `collections/bst_pages/entries/${String(created.id)}`;
      }
      const path = `singles/${singleOf(caller)}`;
      await seeder.ok(
        seeder.save(path, "en", { title: "one", status: "open" })
      );
      return path;
    }

    it.each(HOLDERS.flatMap(what => CALLERS.map(caller => ({ what, caller }))))(
      "asks English's rule when $caller saves $what's shared status in French",
      async ({ what, caller }) => {
        const path = await openOne(what, caller);
        for (const locale of LANGUAGES) {
          expect((await seeder.read(path, locale)).status).toBe("open");
        }
        const editor = await documentRequests(t, caller);
        const answer = await editor.save(path, "fr", { status: "closed" });
        if (caller === FR_EDITOR) {
          // English's rule refuses, and English would show the change.
          expect(answer.status, JSON.stringify(answer.json)).toBe(400);
          expect(JSON.stringify(answer.json)).toContain("FORBIDDEN");
        } else {
          expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        }
        const status = caller === EVERYWHERE ? "closed" : "open";
        for (const locale of LANGUAGES) {
          expect((await seeder.read(path, locale)).status).toBe(status);
        }
      }
    );

    /** `what` with a lifecycle, published in every language. */
    async function liveEverywhere(what: Holder) {
      let path = `singles/${LIVE_SINGLE}`;
      if (what === "an entry") {
        const created = await seeder.ok(
          seeder.send("POST", "collections/bst_posts/entries?locale=en", {
            title: "en",
            status: "published",
          })
        );
        path = `collections/bst_posts/entries/${String(created.id)}`;
      } else {
        await seeder.ok(
          seeder.save(path, "en", { title: "en", status: "published" })
        );
      }
      for (const locale of ["fr", "de"]) {
        await seeder.ok(
          seeder.save(path, locale, { title: locale, status: "published" })
        );
      }
      return path;
    }

    // The lifecycle's status is no shared change: a French save naming draft takes French down
    // alone, judged as a status move in French, and English and German stay live.
    it.each(HOLDERS)(
      "keeps the lifecycle's status of %s out of the shared change: a French save naming draft moves French alone",
      async what => {
        const path = await liveEverywhere(what);
        for (const locale of LANGUAGES) {
          expect((await seeder.read(path, locale)).status).toBe("published");
        }
        const editor = await documentRequests(t, FR_EDITOR);
        const answer = await editor.save(path, "fr", { status: "draft" });
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        for (const locale of ["en", "de"]) {
          expect((await seeder.read(path, locale)).status).toBe("published");
        }
        // French is no longer live: a read of what is live in French finds nothing, while its
        // document, read whatever its status, is still there.
        const liveFrench = await seeder.send(
          "GET",
          `${path}?locale=fr&fallback-locale=none`
        );
        expect(liveFrench.status, JSON.stringify(liveFrench.json)).toBe(404);
        expect((await seeder.read(path, "fr", "&status=all")).title).toBe("fr");
      }
    );
  }
);
