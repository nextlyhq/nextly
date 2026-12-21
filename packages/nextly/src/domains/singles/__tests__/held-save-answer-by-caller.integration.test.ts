/**
 * A held save of a Single answers each caller what their own read of the pending change gives.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import {
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  repeater,
  text,
} from "../../../config";
import {
  describeEachDialect,
  STORAGE_MODES,
} from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

type Doc = Record<string, unknown>;

const SLUG = "offers";

const forAda = {
  read: ({ user }: { user?: unknown }) =>
    (user as { id?: string } | null | undefined)?.id === "ada",
};
const note = () => text({ name: "note", access: forAda });

const value = (tag: string): Doc => ({
  intro: `intro-${tag}`,
  note: `note-${tag}`,
  items: [{ id: "r1", heading: `row-${tag}`, note: `note-row-${tag}` }],
  card: { heading: `card-${tag}`, note: `note-card-${tag}` },
});

describeEachDialect("the answer of a Single's held save", dialect => {
  let t: TestNextly | undefined;

  afterEach(async () => {
    await t?.destroy();
    t = undefined;
  });

  describe.each(STORAGE_MODES)("$name", ({ perLanguageStorage }) => {
    async function boot() {
      t = await createTestNextly({
        dialect,
        perLanguageStorage,
        fieldGroups: [
          defineFieldGroup({
            slug: "card",
            fields: [text({ name: "heading" }), note()],
          }),
        ],
        singles: [
          defineSingle({
            slug: SLUG,
            localized: true,
            status: true,
            versions: { drafts: true },
            fields: [
              text({ name: "intro" }),
              note(),
              repeater({
                name: "items",
                fields: [text({ name: "heading" }), note()],
              }),
              fieldGroup({ name: "card", component: "card" }),
            ],
          }),
        ],
        localization: { locales: ["en"], defaultLocale: "en" },
      });
      const singles = t.getService("singleEntryService");
      for (const id of ["ada", "bea"]) {
        await userWhoMay(t, id, "update", [SLUG]);
        await grantTo(t, id, "read", [SLUG]);
      }
      const save = async (data: Doc, caller: Doc) => {
        const saved = await singles.update(
          SLUG,
          { ...data, _overwrite: true },
          { locale: "en", ...caller }
        );
        expect(saved.success).toBe(true);
        return saved.data as Doc;
      };
      const edited = async (caller: Doc) =>
        (
          await singles.get(SLUG, {
            locale: "en",
            fallbackLocale: false,
            status: "all",
            includeWorkingDraft: true,
            ...caller,
          })
        ).data as Doc;
      const trusted = { overrideAccess: true };
      await save({ ...value("live"), status: "published" }, trusted);
      await save(value("held"), trusted);
      return { save, edited };
    }

    it.each([
      { id: "bea", reads: false },
      { id: "ada", reads: true },
    ])("is what $id's own read gives", async ({ id, reads }) => {
      const { save, edited } = await boot();
      const caller = { user: { id }, routeAuthorized: true };

      const answered = await save({ intro: "intro-mine" }, caller);

      expect(answered).toMatchObject({
        intro: "intro-mine",
        items: [{ id: "r1", heading: "row-held" }],
        card: { heading: "card-held" },
      });
      const found = JSON.stringify(answered).match(/note-[\w-]+/g) ?? [];
      expect(found.sort()).toEqual(
        reads ? ["note-card-held", "note-held", "note-row-held"] : []
      );
      // The same caller's read, of the same change.
      const read = await edited({ user: { id } });
      const inRead = JSON.stringify(read).match(/note-[\w-]+/g) ?? [];
      expect(inRead.sort()).toEqual(found.sort());
    });
  });
});
