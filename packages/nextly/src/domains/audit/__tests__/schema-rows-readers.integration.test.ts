/**
 * A content type named `schema` hands its readers nothing of the Schema
 * Builder's rows, which share the name: those rows are read by owners alone,
 * in the activity log and in the dashboard's feed alike.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import {
  superAdminUser,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { runWithRequestCaller } from "../../../auth/caller-scope";
import { defineCollection, text } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { canRead } from "../../../services/dashboard/readable-resources";
import { resolveReadableResources } from "../../../services/dashboard/resolve-readable-resources";
import { recordSchemaSave } from "../../schema/builder-save/schema-activity";
import {
  resolveActivityViewer,
  visibleActivityRows,
  type ActivityLogRow,
} from "../activity-log-access";

import { readerOf, session } from "./activity-log-viewers";

let handle: TestNextly | undefined;
afterEach(async () => {
  await handle?.destroy();
  handle = undefined;
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  handle = await createTestNextly({
    ...(dialect === "sqlite" ? {} : { dialect }),
    collections: [
      defineCollection({ slug: "schema", fields: [text({ name: "title" })] }),
    ],
  });
  return handle;
}

describe.each(getConfiguredTestDialects())(
  "the Schema Builder's rows beside a content type named schema (%s)",
  dialect => {
    it("shows them to owners alone, whoever may read the content type", async () => {
      const t = await boot(dialect);
      const owner = await superAdminUser(t, "schema-owner");
      const reader = await userWhoMay(t, "schema-reader", "read", [
        "activity-log",
        "schema",
      ]);
      // One Builder save, recorded as the owner's request.
      await runWithRequestCaller(
        { userId: owner, actor: { type: "user", id: owner } },
        () =>
          recordSchemaSave(t.adapter as never, {
            slug: "posts",
            change: "create",
            previous: null,
            entity: {
              slug: "posts",
              labels: { singular: "Post", plural: "Posts" },
              fields: [{ name: "title", type: "text" }],
            } as never,
          })
      );
      const rows: ActivityLogRow[] = (
        await t.adapter.select<Record<string, unknown>>("activity_log")
      ).map(row => ({ source: "activity", row }));
      const builderRows = (shown: readonly ActivityLogRow[]) =>
        shown.filter(
          entry =>
            entry.row.collection === "schema" &&
            entry.row.subjectKind === "settings"
        );
      const seen = async (userId: string) =>
        builderRows(
          (
            await visibleActivityRows(
              rows,
              await resolveActivityViewer(session(userId), readerOf(userId))
            )
          ).rows
        );
      // The row is there to be shown, and the owner is shown it.
      expect(builderRows(rows)).toHaveLength(1);
      expect(await seen(owner)).toHaveLength(1);
      // A reader of the content type named schema is not.
      expect(await seen(reader)).toEqual([]);

      // The dashboard's feed, which filters by the name alone, the same.
      expect(
        canRead(await resolveReadableResources(readerOf(owner)), "schema")
      ).toBe(true);
      expect(
        canRead(await resolveReadableResources(readerOf(reader)), "schema")
      ).toBe(false);
    });
  }
);
