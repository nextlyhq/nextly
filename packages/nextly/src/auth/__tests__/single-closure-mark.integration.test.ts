/**
 * A Single never takes a collection's closure mark, on every dialect this
 * process can reach.
 *
 * Closing to super-admin is a collection's. A collection closed from the
 * admin keeps its mark stored after it is removed, and a Single can later
 * take its slug. The entity reader (`canReadEntity`, behind the dashboard's
 * cards, the activity log and every reader that asks whether an entity may be
 * read) used to apply that stale mark to the Single, refusing it to its
 * owners. It now applies a mark to a collection alone, as the access gate
 * always has, and so does the history of a deleted document.
 *
 * What the removed collection left behind stays out of sight: its rows,
 * stating a collection under a slug a Single now holds, are judged by nothing
 * the Single answers to, so the dashboard's Team activity card shows them to
 * no one, owners included; and its deleted documents' history is read by no
 * one, neither the owner past its mark nor the Single's readers.
 *
 * The controls: a collection carrying the same stored mark is still refused
 * to the owner, so the reader still reads marks at all; and where the content
 * registry cannot say what the slug is now, the mark stands.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  superAdminUser,
  userWhoMay,
} from "../../__tests__/fixtures/permission-holders";
import { defineCollection, defineSingle, text } from "../../config";
import { rest } from "../../domains/audit/__tests__/security-rows-fixture";
import { mayReadDeletedDocument } from "../../domains/content-events/deleted-document-access";
import { writeStoredClosedMark } from "../../domains/meta/closed-to-super-admin-marks";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../plugins/test-nextly";
import { noteStoredClosedMark } from "../access/closed-to-super-admin";
import { canReadEntity, readAccessCaller } from "../entity-read-access";

/** The content registry made unable to answer, on demand. */
const registry = vi.hoisted(() => ({ unanswered: false }));

vi.mock("../../services/lib/registered-content-slugs", async importOriginal => {
  const actual =
    await importOriginal<
      typeof import("../../services/lib/registered-content-slugs")
    >();
  return {
    ...actual,
    registeredContentSnapshot: async () =>
      registry.unanswered
        ? { kinds: new Map(), degraded: true }
        : actual.registeredContentSnapshot(),
  };
});

const HOME = "scm-home";
const NOTES = "scm_notes";

let current: TestNextly | undefined;

afterEach(async () => {
  registry.unanswered = false;
  noteStoredClosedMark(HOME, false);
  noteStoredClosedMark(NOTES, false);
  await current?.destroy();
  current = undefined;
});

/** An install with a Single and a collection, both slugs carrying a stored mark. */
async function boot(dialect: TestDialect) {
  const t = await createTestNextly({
    dialect,
    seedPublic: true,
    collections: [
      defineCollection({ slug: NOTES, fields: [text({ name: "title" })] }),
    ],
    singles: [
      defineSingle({ slug: HOME, fields: [text({ name: "headline" })] }),
    ],
  });
  current = t;
  const owner = await superAdminUser(t, "scm-owner");
  const access = readAccessCaller({ user: { id: owner, roles: [] } });
  return { t, owner, access };
}

/**
 * A collection of the Single's slug was closed from the admin and then
 * removed: its stored mark outlived it. The collection beside it is closed
 * the same way.
 */
async function markBoth(t: TestNextly): Promise<void> {
  await t.adapter.transaction(async tx => {
    for (const slug of [HOME, NOTES]) {
      await writeStoredClosedMark(
        t.getService("metaService"),
        tx.getDrizzle(),
        slug,
        true
      );
    }
  });
  noteStoredClosedMark(HOME, true);
  noteStoredClosedMark(NOTES, true);
}

describe.each(getConfiguredTestDialects())(
  "a collection's closure mark on a Single's slug (%s)",
  dialect => {
    it("is not applied to the Single, and still is to a collection", async () => {
      const { t, access } = await boot(dialect);
      // Both readable by their owner before any mark.
      expect(await canReadEntity(HOME, access)).toBe(true);
      expect(await canReadEntity(NOTES, access)).toBe(true);

      await markBoth(t);

      expect(await canReadEntity(HOME, access)).toBe(true);
      expect(await canReadEntity(NOTES, access)).toBe(false);
    });

    it("stands where the content registry cannot say what the slug is now", async () => {
      const { t, access } = await boot(dialect);
      const reader = await userWhoMay(t, "scm-degraded-reader", "read", [HOME]);
      const readerAccess = readAccessCaller({
        user: { id: reader, roles: [] },
      });
      // The control: the Single's reader reads its deleted documents' history
      // while the registry answers.
      expect(
        await mayReadDeletedDocument(
          { kind: "single", slug: HOME },
          readerAccess
        )
      ).toBe(true);
      await markBoth(t);
      registry.unanswered = true;
      // Nothing says the slug is a Single, so the mark is not lifted.
      expect(await canReadEntity(HOME, access)).toBe(false);
      // Nor can it be ruled out that the slug was another kind's, so no
      // deleted document's history under it is read.
      expect(
        await mayReadDeletedDocument({ kind: "single", slug: HOME }, access)
      ).toBe(false);
      // Not even to the Single's reader, whom no mark refuses.
      expect(
        await mayReadDeletedDocument(
          { kind: "single", slug: HOME },
          readerAccess
        )
      ).toBe(false);
    });

    it("is not applied to a Single's deleted-document history, and still is to a collection's", async () => {
      const { t, access } = await boot(dialect);
      const single = { kind: "single" as const, slug: HOME };
      const collection = { kind: "collection" as const, slug: NOTES };
      expect(await mayReadDeletedDocument(single, access)).toBe(true);
      expect(await mayReadDeletedDocument(collection, access)).toBe(true);

      await markBoth(t);

      expect(await mayReadDeletedDocument(single, access)).toBe(true);
      expect(await mayReadDeletedDocument(collection, access)).toBe(false);
    });

    it("keeps a removed collection's deleted documents' history closed under the Single that took its slug", async () => {
      const { t, access } = await boot(dialect);
      const reader = await userWhoMay(t, "scm-history-reader", "read", [HOME]);
      const readerAccess = readAccessCaller({
        user: { id: reader, roles: [] },
      });
      const single = { kind: "single" as const, slug: HOME };
      const removed = { kind: "collection" as const, slug: HOME };
      // Without any mark, the Single's reader reads the Single's history and
      // never the removed collection's.
      expect(await mayReadDeletedDocument(single, readerAccess)).toBe(true);
      expect(await mayReadDeletedDocument(removed, readerAccess)).toBe(false);

      await markBoth(t);

      // The control: the owner reads the Single's history under the mark.
      expect(await mayReadDeletedDocument(single, access)).toBe(true);
      // The removed collection's history stays closed to the owner and to the
      // Single's reader alike.
      expect(await mayReadDeletedDocument(removed, access)).toBe(false);
      expect(await mayReadDeletedDocument(removed, readerAccess)).toBe(false);
    });

    it("keeps the removed collection's rows off the Team activity card, for owners and the Single's readers alike", async () => {
      const { t, owner } = await boot(dialect);
      const reader = await userWhoMay(t, "scm-reader", "read", [HOME]);
      // The Single, saved: its own row, the control.
      const saved = await t
        .getService("singleEntryService")
        .update(
          HOME,
          { headline: "Hello", _overwrite: true },
          { overrideAccess: true, actor: { type: "user", id: owner } }
        );
      expect(saved.success, JSON.stringify(saved)).toBe(true);
      // What the removed collection left under the slug: a row stating it is
      // a collection's, and one from before rows stated their kind, both
      // naming no document.
      const service = t.getService("activityLogService");
      for (const [title, subjectKind] of [
        ["removed-collection-row", "collection"],
        ["removed-legacy-row", null],
      ] as const) {
        await service.logActivity({
          actorType: "user",
          userId: owner,
          action: "update",
          collection: HOME,
          subjectKind,
          entryTitle: title,
          metadata: { changedFields: ["salary"] },
        });
      }
      await markBoth(t);

      for (const userId of [owner, reader]) {
        const response = await rest({ session: userId }, "GET", [
          "dashboard",
          "activity",
        ]);
        expect(response.status).toBe(200);
        const { activities } = (await response.json()) as {
          activities: { collection: string; subjectKind: string | null }[];
        };
        const underHome = activities.filter(a => a.collection === HOME);
        // The Single's own row is shown; the removed collection's are not.
        expect(
          underHome.map(a => a.subjectKind),
          userId
        ).toEqual(["single"]);
      }
    });
  }
);
