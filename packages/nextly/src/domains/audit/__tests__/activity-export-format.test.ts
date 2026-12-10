/**
 * `nextly-activity/1` is the read's own row: the schema names exactly the
 * fields the read's item has, at every level, so a field added to the item
 * without the format fails to compile here, and a row the schema does not
 * describe fails to parse.
 *
 * The schema is held to a snapshot of its JSON Schema, so any change to the
 * format shows in review beside the version it must or must not bump. The
 * integration suite holds every row of an every-kind log to the schema
 * (`activity-log-export.integration.test.ts`).
 *
 * @module domains/audit/__tests__/activity-export-format.test
 */
import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";

import {
  ACTIVITY_EXPORT_FORMAT,
  activityExportFileSchema,
  activityExportRowSchema,
  type ActivityExportRow,
} from "../activity-export-format";
import type { ActivityLogItem } from "../activity-log-read";

describe("the nextly-activity/1 row", () => {
  it("names exactly the read item's fields, at every level", () => {
    expectTypeOf<keyof ActivityExportRow>().toEqualTypeOf<
      keyof ActivityLogItem
    >();
    // The actor and the target whole: every field and what it may hold,
    // each target shape included.
    expectTypeOf<ActivityExportRow["actor"]>().toEqualTypeOf<
      ActivityLogItem["actor"]
    >();
    expectTypeOf<ActivityExportRow["target"]>().toEqualTypeOf<
      ActivityLogItem["target"]
    >();
  });

  it("refuses a row carrying a field the format does not name", () => {
    const row = {
      id: "activity:1",
      record: "activity",
      at: "2026-12-07T11:20:51.000+05:00",
      type: { id: "content", label: "Content" },
      kind: { id: "collection", label: "Collection entry" },
      what: { action: "update", event: "saved" },
      actor: {
        kind: "person",
        variant: "named",
        source: "people",
        words: "Ada Lovelace",
      },
      target: { kind: "entry", slug: "posts", id: "p1", exists: true },
    };
    // The control: the row as the read gives it parses.
    expect(activityExportRowSchema.safeParse(row).success).toBe(true);
    expect(
      activityExportRowSchema.safeParse({ ...row, email: "ada@example.test" })
        .success
    ).toBe(false);
    expect(
      activityExportRowSchema.safeParse({
        ...row,
        actor: { ...row.actor, email: "ada@example.test" },
      }).success
    ).toBe(false);
  });

  it("takes a whole file only with its format first-named and its complete mark", () => {
    const file = {
      format: ACTIVITY_EXPORT_FORMAT,
      exportedAt: "2026-12-07T11:31:07.000+05:00",
      filters: { types: [], sources: [], plugin: [] },
      owner: false,
      rows: [],
      incomplete: false,
      complete: true,
    };
    expect(activityExportFileSchema.safeParse(file).success).toBe(true);
    const { complete: _complete, ...cut } = file;
    expect(activityExportFileSchema.safeParse(cut).success).toBe(false);
    expect(
      activityExportFileSchema.safeParse({
        ...file,
        format: "nextly-activity/2",
      }).success
    ).toBe(false);
  });

  // A `.snap` file, which the formatter leaves alone: it is compared byte for
  // byte.
  it("is the snapshot: a change shows here, with the version it bumps or keeps", async () => {
    await expect(
      `${JSON.stringify(z.toJSONSchema(activityExportFileSchema), null, 2)}\n`
    ).toMatchFileSnapshot("./__snapshots__/nextly-activity-1.schema.snap");
  });
});
