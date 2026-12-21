/**
 * The `afterChange` hooks of a Single beside a save held as a pending change.
 *
 * They are handed the live document, as it stands after the save, and never the pending change:
 * webhooks and caches hang on them, and nothing of it is live yet. What they were handed is not
 * the save's answer, which is the pending change whatever they do with theirs.
 */
import { afterEach, describe, expect, it } from "vitest";

import { defineSingle, repeater, text } from "../../../config";
import { resetHookRegistry } from "../../../hooks/hook-registry";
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
const valuesOf = (tag: string): Doc => ({
  intro: `intro ${tag}`,
  items: [{ id: "r1", heading: `row ${tag}` }],
});

describeEachDialect("the hooks of a Single's held save", dialect => {
  let t: TestNextly | undefined;

  afterEach(async () => {
    await t?.destroy();
    t = undefined;
    resetHookRegistry();
  });

  describe.each(STORAGE_MODES)("$name", ({ perLanguageStorage }) => {
    /** A live Single whose hook hears what it is handed, then runs `hook` on it. */
    async function boot(hook: (data: Doc) => Doc | undefined) {
      const heard: { data: Doc; original: Doc }[] = [];
      t = await createTestNextly({
        dialect,
        perLanguageStorage,
        singles: [
          defineSingle({
            slug: SLUG,
            localized: true,
            status: true,
            versions: { drafts: true },
            hooks: {
              afterChange: [
                ({ data, originalData }) => {
                  heard.push({
                    data: structuredClone(data) as Doc,
                    original: structuredClone(originalData) as Doc,
                  });
                  return hook(data as Doc);
                },
              ],
            },
            fields: [
              text({ name: "intro" }),
              repeater({ name: "items", fields: [text({ name: "heading" })] }),
            ],
          }),
        ],
        localization: { locales: ["en"], defaultLocale: "en" },
      } as never);
      const singles = t.getService("singleEntryService");
      const save = async (data: Doc): Promise<Doc> => {
        const saved = await singles.update(
          SLUG,
          { ...data, _overwrite: true },
          { locale: "en", overrideAccess: true }
        );
        expect(saved.success).toBe(true);
        return saved.data as Doc;
      };
      await save({ ...valuesOf("live"), status: "published" });
      heard.length = 0;
      return { save, heard };
    }

    it("are handed the live document, for the first held save and the next", async () => {
      const { save, heard } = await boot(() => undefined);

      await save(valuesOf("held"));
      await save(valuesOf("held again"));

      expect(heard).toHaveLength(2);
      for (const { data, original } of heard) {
        expect(data.intro).toBe("intro live");
        expect(data._isWorkingDraft).toBeUndefined();
        expect(original).toMatchObject({ status: "published" });
        expect(JSON.stringify([data, original])).not.toContain("held");
      }
    });

    it("leave the answer the pending change, whatever they change or return", async () => {
      const { save } = await boot(data => {
        data.intro = "intro by the hook";
        return { ...data, items: [] };
      });

      const answered = await save(valuesOf("held"));

      expect(answered).toMatchObject({
        ...valuesOf("held"),
        _isWorkingDraft: true,
      });
    });
  });
});
