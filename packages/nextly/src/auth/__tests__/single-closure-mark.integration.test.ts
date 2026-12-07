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
 * always has.
 *
 * The control: a collection carrying the same stored mark is still refused
 * to the owner, so the reader still reads marks at all.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import { superAdminUser } from "../../__tests__/fixtures/permission-holders";
import { defineCollection, defineSingle, text } from "../../config";
import { writeStoredClosedMark } from "../../domains/meta/closed-to-super-admin-marks";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../plugins/test-nextly";
import { noteStoredClosedMark } from "../access/closed-to-super-admin";
import { canReadEntity, readAccessCaller } from "../entity-read-access";

const HOME = "scm-home";
const NOTES = "scm_notes";

let current: TestNextly | undefined;

afterEach(async () => {
  noteStoredClosedMark(HOME, false);
  noteStoredClosedMark(NOTES, false);
  await current?.destroy();
  current = undefined;
});

describe.each(getConfiguredTestDialects())(
  "a collection's closure mark on a Single's slug (%s)",
  dialect => {
    it("is not applied to the Single, and still is to a collection", async () => {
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

      // Both readable by their owner before any mark.
      expect(await canReadEntity(HOME, access)).toBe(true);
      expect(await canReadEntity(NOTES, access)).toBe(true);

      // A collection of the Single's slug was closed from the admin and then
      // removed: its stored mark outlived it. The collection beside it is
      // closed the same way.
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

      expect(await canReadEntity(HOME, access)).toBe(true);
      expect(await canReadEntity(NOTES, access)).toBe(false);
    });
  }
);
