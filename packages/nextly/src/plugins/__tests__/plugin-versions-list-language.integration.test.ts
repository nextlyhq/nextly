/**
 * A checked plugin history list pages among the languages its caller may read.
 *
 * REST's history list asks which languages the caller may read the document
 * in first, and pages only among those. A list that paged first and dropped
 * the unreadable rows after would answer a short page, or an empty one, while
 * readable history lies further back, and a caller paging until a short page
 * would stop before reaching it. The newest versions here are French, which
 * the read rule closes, and the oldest is English.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { resetSessionStandingForTests } from "../../auth/session/session-standing";
import { defineCollection, text } from "../../config";
import {
  account,
  role,
  seedPermissions,
} from "../../direct-api/__tests__/checked-access-fixtures";
import type { VersionRef } from "../../domains/versions/versions-repository";
import type { AccessRuleContext } from "../../shared/types/access";
import type { AuthUserId } from "../../types/auth";
import { definePlugin } from "../index";
import type { ServiceOpts } from "../service-opts";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../test-nextly";

/** Readable in every language but French. */
const FRENCH_UNREADABLE = "plugin_history_list_french_closed";
/**
 * Readable in English alone: told every language at once, as a route naming
 * no language is told, its rule refuses, so a history read naming none is
 * admitted where any one language admits it, each asked alone, as REST's
 * history routes admit one ("opens the published collection history routes
 * in the only language a read rule admits").
 */
const ENGLISH_ONLY = "plugin_history_list_english_only";

interface Row {
  versionNo: number;
  locale: string | null;
}

interface PluginVersions {
  list(
    ref: VersionRef,
    options?: { limit?: number; cursor?: number; locale?: string },
    opts?: ServiceOpts
  ): Promise<Row[]>;
  get(ref: VersionRef, versionNo: number, opts?: ServiceOpts): Promise<Row>;
  getAutosave(
    ref: VersionRef,
    createdBy: string | null,
    opts?: ServiceOpts
  ): Promise<unknown>;
}

interface Handler {
  createEntry(
    params: Record<string, unknown>,
    data: Record<string, unknown>
  ): Promise<{ data: { id: string } | null }>;
  updateEntry(
    params: Record<string, unknown>,
    data: Record<string, unknown>
  ): Promise<unknown>;
}

describe.each(getConfiguredTestDialects())(
  "a checked plugin history list pages among readable languages (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    let versions: PluginVersions;
    let ownerId: string;
    let readerId: string;
    let ref: VersionRef;
    let englishOnly: VersionRef;

    const probe = definePlugin({
      name: "@acme/history-list-language-probe",
      version: "1.0.0",
      nextly: ">=0.0.1",
      init: ctx => {
        versions = ctx.services.versions as unknown as PluginVersions;
      },
    });

    const asReader = (): ServiceOpts => ({
      user: { id: readerId as AuthUserId, email: "reader@example.com" },
    });

    const where = (rows: Row[]) =>
      rows.map(row => `${row.versionNo}:${row.locale ?? "none"}`);

    beforeAll(async () => {
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        plugins: [probe],
        localization: { locales: ["en", "fr"], defaultLocale: "en" },
        collections: [
          defineCollection({
            slug: FRENCH_UNREADABLE,
            localized: true,
            status: true,
            versions: true,
            access: {
              // Asked about every language at once, the route's question,
              // it allows; asked about French alone, it refuses.
              read: ({ locale }: AccessRuleContext) => locale !== "fr",
            },
            fields: [text({ name: "title", localized: true })],
          }),
          defineCollection({
            slug: ENGLISH_ONLY,
            localized: true,
            status: true,
            versions: true,
            access: {
              read: ({ locale }: AccessRuleContext) => locale === "en",
            },
            fields: [text({ name: "title", localized: true })],
          }),
        ],
      });
      await seedPermissions(t);
      ownerId = await account(t, "owner@example.com");
      readerId = await account(t, "reader@example.com", [
        await role(t, "history-list-readers", [
          `read-${FRENCH_UNREADABLE}`,
          `read-${ENGLISH_ONLY}`,
        ]),
      ]);
      ref = await englishThenFrench(FRENCH_UNREADABLE);
      englishOnly = await englishThenFrench(ENGLISH_ONLY);
    });

    /** A document saved once in English, then three times in French, by trusted server code. */
    async function englishThenFrench(slug: string): Promise<VersionRef> {
      const handler = t.getService("collectionsHandler") as unknown as Handler;
      const created = await handler.createEntry(
        {
          collectionName: slug,
          locale: "en",
          overrideAccess: true,
          user: { id: ownerId },
        },
        { title: "English", status: "published" }
      );
      const made: VersionRef = {
        scopeKind: "collection",
        scopeSlug: slug,
        entryId: created.data!.id,
      };
      for (const title of ["French 1", "French 2", "French 3"]) {
        await handler.updateEntry(
          {
            collectionName: slug,
            entryId: made.entryId,
            locale: "fr",
            overrideAccess: true,
            user: { id: ownerId },
          },
          { title, status: "published", _overwrite: true }
        );
      }
      return made;
    }

    afterAll(async () => {
      resetSessionStandingForTests();
      await t?.destroy();
    });

    it("holds French versions newer than the English one", async () => {
      // The case below is only a test of paging if the newest page, as the
      // plugin acting for itself reads it, holds no English.
      const newest = await versions.list(ref, { limit: 2 }, { as: "system" });
      expect(newest.map(row => row.locale)).toEqual(["fr", "fr"]);
      const all = await versions.list(ref, {}, { as: "system" });
      expect(all.map(row => row.locale)).toContain("en");
    });

    it("answers the readable English version on the first page, where the newest are French", async () => {
      const page = await versions.list(ref, { limit: 2 }, asReader());
      expect(where(page)).toEqual(
        where(
          (await versions.list(ref, {}, { as: "system" })).filter(
            row => row.locale !== "fr"
          )
        )
      );
      expect(page.length).toBeGreaterThan(0);
    });

    it("reads an empty language as none named, as REST's list does", async () => {
      // `locale: ""` is no language: the readable ones are listed, and the
      // empty one is not also applied as a filter matching no language.
      expect(
        where(await versions.list(ref, { locale: "" }, asReader()))
      ).toEqual(where(await versions.list(ref, {}, asReader())));
      expect(
        (await versions.list(ref, { locale: "" }, asReader())).map(
          row => row.locale
        )
      ).toContain("en");
    });

    it("opens a history its read rule admits in one language alone, as REST's version routes do", async () => {
      // Listed, named or not, and read in English, the language the rule
      // admits; the French versions stay out, as the rule refuses them.
      const all = await versions.list(englishOnly, {}, { as: "system" });
      const english = all.find(row => row.locale === "en");
      const french = all.find(row => row.locale === "fr");
      expect(english, "an English version is stored").toBeDefined();
      expect(french, "a French version is stored").toBeDefined();
      expect(
        (await versions.list(englishOnly, {}, asReader())).map(
          row => row.locale
        )
      ).toEqual(["en"]);
      expect(
        (await versions.list(englishOnly, { locale: "en" }, asReader())).map(
          row => row.locale
        )
      ).toEqual(["en"]);
      expect(
        (await versions.get(englishOnly, english!.versionNo, asReader())).locale
      ).toBe("en");
      await expect(
        versions.get(englishOnly, french!.versionNo, asReader())
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    it("refuses a recovery point its read rule admits in one language alone, as REST's autosave read does", async () => {
      // REST's autosave read answers the caller's latest whatever its
      // language, so it is told every language, which this rule refuses.
      await expect(
        versions.getAutosave(englishOnly, readerId, asReader())
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it("refuses a list naming a language the reader may not read, as REST's list does", async () => {
      await expect(
        versions.list(ref, { limit: 2, locale: "fr" }, asReader())
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });
  }
);
