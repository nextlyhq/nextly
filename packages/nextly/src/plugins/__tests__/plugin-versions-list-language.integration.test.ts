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
        ],
      });
      await seedPermissions(t);
      ownerId = await account(t, "owner@example.com");
      readerId = await account(t, "reader@example.com", [
        await role(t, "history-list-readers", [`read-${FRENCH_UNREADABLE}`]),
      ]);
      const handler = t.getService("collectionsHandler") as unknown as Handler;
      const created = await handler.createEntry(
        {
          collectionName: FRENCH_UNREADABLE,
          locale: "en",
          overrideAccess: true,
          user: { id: ownerId },
        },
        { title: "English", status: "published" }
      );
      ref = {
        scopeKind: "collection",
        scopeSlug: FRENCH_UNREADABLE,
        entryId: created.data!.id,
      };
      for (const title of ["French 1", "French 2", "French 3"]) {
        await handler.updateEntry(
          {
            collectionName: FRENCH_UNREADABLE,
            entryId: ref.entryId,
            locale: "fr",
            overrideAccess: true,
            user: { id: ownerId },
          },
          { title, status: "published", _overwrite: true }
        );
      }
    });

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

    it("answers nothing for a language the reader may not read, named alone", async () => {
      expect(
        await versions.list(ref, { limit: 2, locale: "fr" }, asReader())
      ).toEqual([]);
    });
  }
);
