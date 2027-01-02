import { DrizzleQueryError } from "drizzle-orm/errors";
import { describe, expect, it } from "vitest";

import { toCliError } from "../../../../cli/errors";
import { snapshotFolderUnreadableError } from "../stop-errors";

const failed = new DrizzleQueryError(
  "select body from notes where id = ?",
  ["words of a note"],
  new Error("disk I/O error")
);

describe("a failure `nextly repair-columns` quotes", () => {
  it("names the statement and the reason, without the statement's values", () => {
    const { what, why, next } = toCliError(
      snapshotFolderUnreadableError("meta", failed)
    );
    const said = [what, why, next].join("\n");
    expect(said).toContain("Failed query: select body from notes");
    expect(said).toContain("disk I/O error");
    expect(said).not.toContain("words of a note");
  });
});
