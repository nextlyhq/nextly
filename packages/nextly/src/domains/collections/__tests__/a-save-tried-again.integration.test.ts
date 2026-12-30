/**
 * A save that is tried again starts from what the entry holds.
 *
 * A save whose version number another save took first is rolled back and made
 * again. By then the other save has changed the entry, so the second try reads
 * it afresh and may come to another answer: a save the first try held as a
 * pending change may now be written, and one that changed a shared value may
 * find it already so. Nothing the first try found may reach the second: not
 * the pending change it replaced, and not a filter only its own shared change
 * was judged by.
 *
 * The first try is lost here by throwing the conflict once it has done all its
 * work, and the other save's changes are made at the start of the second try's
 * transaction, before the save reads anything.
 *
 * @module domains/collections/__tests__/a-save-tried-again.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { clearRuleFilterReports } from "../../../auth/access/rule-answer";
import { defineCollection, text } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { CollectionsHandler } from "../../../services/collections-handler";
import type { CollectionEntryService } from "../../../services/collections/collection-entry-service";
import type { AccessControlContext } from "../../../shared/types/access";
import { VersionConflictError } from "../../versions/version-conflict";
import { VersionsRepository } from "../../versions/versions-repository";

type Doc = Record<string, unknown>;

/** Holds a published entry's edits as pending changes. */
const MEMOS = "triedagain_memos";
/** No Draft/Published: a save is live at once in every language that shows it. */
const NOTICES = "triedagain_notices";
const EDITOR = "triedagain-editor";

let current: TestNextly | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await current?.destroy();
  current = undefined;
  clearRuleFilterReports();
});

const entriesOf = (t: TestNextly): CollectionEntryService =>
  (
    t.getService("collectionsHandler") as unknown as CollectionsHandler
  ).getEntryService() as CollectionEntryService;

const idOf = (result: { data: unknown }): string =>
  String((result.data as Doc).id);

/**
 * Loses the next write's first try to a version conflict, and makes
 * `otherSave`'s changes before its second. Answers how many tries were made.
 */
function loseTheFirstTry(
  t: TestNextly,
  otherSave: (tx: TransactionContext) => Promise<void>
): () => number {
  const adapter = t.adapter as unknown as {
    transaction: (
      work: (tx: TransactionContext) => Promise<unknown>,
      options?: unknown
    ) => Promise<unknown>;
  };
  const transaction = adapter.transaction.bind(adapter);
  let tries = 0;
  vi.spyOn(adapter, "transaction").mockImplementationOnce((work, options) =>
    transaction(async tx => {
      tries += 1;
      if (tries === 1) {
        await work(tx);
        throw new VersionConflictError();
      }
      await otherSave(tx);
      return work(tx);
    }, options)
  );
  return () => tries;
}

describe.each(getConfiguredTestDialects())(
  "a save that is tried again (%s)",
  dialect => {
    it("tells the hooks after it the entry it replaced, not the pending change its first try replaced", async () => {
      const heard: Doc[] = [];
      current = await createTestNextly({
        dialect,
        collections: [
          defineCollection({
            slug: MEMOS,
            status: true,
            versions: { drafts: true },
            hooks: {
              // Config `afterChange` maps to the runtime `afterUpdate` phase.
              afterChange: [
                ({ originalData }) => {
                  const { title, _isWorkingDraft } = (originalData ??
                    {}) as Doc;
                  heard.push({ title, pending: _isWorkingDraft === true });
                },
              ],
            },
            fields: [text({ name: "title" }), text({ name: "body" })],
          }),
        ],
      });
      const entries = entriesOf(current);
      const asSystem = { collectionName: MEMOS, overrideAccess: true };
      const entryId = idOf(
        await entries.createEntry(asSystem, {
          title: "live",
          body: "first",
          status: "published",
        })
      );
      await entries.updateEntry(
        { ...asSystem, entryId },
        { title: "waiting", _overwrite: true }
      );
      heard.length = 0;

      // Taken down with its pending change discarded, so the save is written.
      const tries = loseTheFirstTry(current, async tx => {
        const ref = {
          scopeKind: "collection" as const,
          scopeSlug: MEMOS,
          entryId,
        };
        const versions = new VersionsRepository(tx);
        for (const locale of await versions.listWorkingDraftLocales(ref)) {
          await versions.deleteWorkingDraft(ref, locale);
        }
        await tx.update(
          `dc_${MEMOS}`,
          { status: "draft" },
          { and: [{ column: "id", op: "=", value: entryId }] }
        );
      });
      const saved = await entries.updateEntry(
        { ...asSystem, entryId },
        { body: "second", _overwrite: true }
      );

      expect(saved.success, saved.message).toBe(true);
      expect(tries()).toBe(2);
      expect(heard).toEqual([{ title: "live", pending: false }]);
    });

    describe("where a change of what every language shows is allowed only in the north", () => {
      /** An office in the north, and an editor's save of its English name and its phone number. */
      async function office() {
        current = await createTestNextly({
          dialect,
          localization: { locales: ["en", "de"], defaultLocale: "en" },
          collections: [
            defineCollection({
              slug: NOTICES,
              versions: true,
              localized: true,
              access: {
                read: () => true,
                // One language's text anywhere; what every language shows, only in the north.
                update: ({ locales }: AccessControlContext) =>
                  (locales?.length ?? 0) > 1
                    ? ({ region: { equals: "north" } } as unknown as boolean)
                    : true,
              },
              fields: [
                text({ name: "heading", localized: true }),
                text({ name: "phone", localized: false }),
                text({ name: "region", localized: false }),
              ],
            }),
          ],
        });
        await userWhoMay(current, EDITOR, "read", [NOTICES]);
        await grantTo(current, EDITOR, "update", [NOTICES]);
        const entries = entriesOf(current);
        const asSystem = { collectionName: NOTICES, overrideAccess: true };
        const entryId = idOf(
          await entries.createEntry(
            { ...asSystem, locale: "en" },
            { title: "Office", heading: "Office", phone: "1", region: "north" }
          )
        );
        return {
          t: current,
          /** Another save's change of the office's own row. */
          change: (values: Doc) => async (tx: TransactionContext) => {
            await tx.update(`dc_${NOTICES}`, values, {
              and: [{ column: "id", op: "=", value: entryId }],
            });
          },
          save: () =>
            entries.updateEntry(
              {
                collectionName: NOTICES,
                entryId,
                locale: "en",
                user: { id: EDITOR },
                overrideAccess: false,
              },
              { heading: "New office", phone: "2", _overwrite: true }
            ),
          stored: async () => {
            const read = await entries.getEntry({
              ...asSystem,
              entryId,
              locale: "en",
            });
            const { heading, phone, region } = read.data as Doc;
            return { heading, phone, region };
          },
        };
      }

      it("is not held to that where its second try changes one language's text alone", async () => {
        const { t, change, save, stored } = await office();

        // Someone saved the same phone number, and moved the office south.
        const tries = loseTheFirstTry(
          t,
          change({ phone: "2", region: "south" })
        );
        const saved = await save();

        expect(saved.success, saved.message).toBe(true);
        expect(tries()).toBe(2);
        expect(await stored()).toEqual({
          heading: "New office",
          phone: "2",
          region: "south",
        });
      });

      it("is refused where its second try still changes what every language shows", async () => {
        const { t, change, save, stored } = await office();

        // Someone moved the office south, and the phone number is this save's to change.
        const tries = loseTheFirstTry(t, change({ region: "south" }));
        const saved = await save();

        expect(saved.success).toBe(false);
        expect(saved.statusCode).toBe(403);
        expect(tries()).toBe(2);
        // The second try rolled back whole, and the change made in it with it.
        expect(await stored()).toEqual({
          heading: "Office",
          phone: "1",
          region: "north",
        });
      });
    });
  }
);
