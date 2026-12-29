/**
 * Which statements a count leaves out for being sent once per interval: exactly those reads, in
 * each dialect's spelling, and nothing that differs from one in its key, its columns or its verb.
 * A rule that matched on the table alone would hide a read or a write the count is there to see.
 */
import { describe, expect, it } from "vitest";

import { isTimedRead } from "./timed-reads";

const EPOCH =
  'select "revision", "generation" from "nextly_rbac_epoch" where "nextly_rbac_epoch"."id" = ? limit ?';
const META =
  'select "value" from "nextly_meta" where "nextly_meta"."key" = ? limit ?';

describe("isTimedRead", () => {
  it.each([
    ["SQLite", (text: string) => text],
    ["MySQL", (text: string) => text.replaceAll('"', "`")],
    [
      "PostgreSQL",
      (text: string) => text.replace("?", "$1").replace("?", "$2"),
    ],
  ])("knows each timed read as %s is sent it", (_dialect, spelled) => {
    expect(isTimedRead({ text: spelled(EPOCH), values: ["global", 1] })).toBe(
      true
    );
    expect(
      isTimedRead({ text: spelled(META), values: ["schema_version", 1] })
    ).toBe(true);
  });

  it.each([
    ["another key of the same table", META, ["site.stamp", 1]],
    ["another row", EPOCH, ["other", 1]],
    ["a read of more", EPOCH.replace('"revision"', "*"), ["global", 1]],
    [
      "a write",
      'update "nextly_rbac_epoch" set "revision" = ? where "id" = ?',
      [2, "global"],
    ],
    ["no values", EPOCH, []],
  ])("counts %s", (_what, text, values) => {
    expect(isTimedRead({ text, values })).toBe(false);
  });
});
