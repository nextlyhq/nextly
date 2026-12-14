/**
 * A run's counts in the order they are shown.
 *
 * PostgreSQL's `jsonb` and MySQL's JSON give an object's keys back shorter
 * first, so counts stored as `{ entries, media }` come back as
 * `{ media, entries }`. The input here is in that stored order, so a reader
 * that kept the object's own order would show it.
 */
import { describe, expect, it } from "vitest";

import { progressLine } from "../../../../cli/data-run-local";
import { countsByName, type RunCounts } from "../run-kinds";

const asStored: RunCounts = {
  media: { done: 1, total: 3 },
  entries: { done: 10, total: 30 },
  pages: { done: 2, total: null },
};

describe("a run's counts", () => {
  it("come in name order, whatever order the database gave them in", () => {
    expect(countsByName(asStored).map(([name]) => name)).toEqual([
      "entries",
      "media",
      "pages",
    ]);
  });

  it("show in name order on a progress line", () => {
    expect(
      progressLine({ stage: "copying", state: "running", counts: asStored })
    ).toBe("copying: entries 10 of 30, media 1 of 3, pages 2");
  });
});
