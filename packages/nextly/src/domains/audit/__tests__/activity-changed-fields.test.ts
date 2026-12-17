/**
 * The fields an update's activity row names as changed leave out the columns
 * the write sets by itself: the timestamps every save or a first publish
 * stamps, and the other columns no request may write. Asked per kind of
 * document, as the columns are declared: a Single has no owner column, so a
 * Single's own `createdBy` is a field a person edits and is still named.
 *
 * The activity service stands in for the database; the integration suite
 * covers the row as a real save stores it on each dialect.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const registered = vi.hoisted(() => ({
  service: undefined as
    | { logActivityInTx: (db: unknown, input: unknown) => Promise<void> }
    | undefined,
}));

vi.mock("../../../di/container", () => ({
  container: {
    get: (name: string) =>
      name === "activityLogService" ? registered.service : undefined,
  },
}));

import type { ActivityWriteDb } from "../../../services/dashboard/activity-log-service";
import {
  recordMutationActivity,
  recordSingleActivity,
} from "../record-activity";
import { forgetRecordedSystemWrites } from "../system-run";

const logged: Array<{ metadata?: { changedFields?: unknown } }> = [];
const tx = {} as ActivityWriteDb;
const actor = { type: "user" as const, id: "user-7" };

beforeEach(() => {
  forgetRecordedSystemWrites();
  logged.length = 0;
  registered.service = {
    logActivityInTx: async (_db, input) => {
      logged.push(input as (typeof logged)[number]);
    },
  };
});

const before = new Date("2026-01-01T00:00:00.000Z");
const after = new Date("2026-01-02T00:00:00.000Z");

/** Two documents differing in `title` and in every stamp a write sets. */
function stampedSave(extra: {
  previous?: Record<string, unknown>;
  data?: Record<string, unknown>;
}) {
  return {
    previous: {
      id: "doc-1",
      title: "old",
      createdAt: before,
      updatedAt: before,
      firstPublishedAt: null,
      ...extra.previous,
    },
    data: {
      id: "doc-1",
      title: "new",
      createdAt: after,
      updatedAt: after,
      firstPublishedAt: after,
      ...extra.data,
    },
  };
}

describe("the fields an update's activity row names as changed", () => {
  it("names an entry's edited field and none of the stamps its write set", async () => {
    await recordMutationActivity(() => tx, {
      action: "update",
      collection: "posts",
      entryId: "doc-1",
      actor,
      ...stampedSave({
        previous: { created_at: before, updated_at: before },
        data: { created_at: after, updated_at: after },
      }),
    });
    expect(logged.map(row => row.metadata?.changedFields)).toEqual([["title"]]);
  });

  it("names a Single's edited field and none of the stamps its save set", async () => {
    await recordSingleActivity(() => tx, {
      slug: "site-settings",
      entryId: "doc-1",
      label: "Site Settings",
      actor,
      ...stampedSave({}),
    });
    expect(logged.map(row => row.metadata?.changedFields)).toEqual([["title"]]);
  });

  it("still names a Single's own createdBy, which no column of a Single claims", async () => {
    await recordSingleActivity(() => tx, {
      slug: "credits",
      entryId: "doc-1",
      label: "Credits",
      actor,
      ...stampedSave({
        previous: { createdBy: "Ada" },
        data: { createdBy: "Grace" },
      }),
    });
    expect(logged.map(row => row.metadata?.changedFields)).toEqual([
      ["createdBy", "title"],
    ]);
  });

  it("names nothing for a save that changed only the stamps", async () => {
    await recordSingleActivity(() => tx, {
      slug: "site-settings",
      entryId: "doc-1",
      label: "Site Settings",
      actor,
      ...stampedSave({ data: { title: "old" } }),
    });
    expect(logged).toHaveLength(1);
    expect(logged[0].metadata?.changedFields).toBeUndefined();
  });
});
