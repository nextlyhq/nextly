/**
 * A list that skipped its total knows no last page, so its page is the one asked for: past the end, it is
 * empty and still says there are pages before it, which is the way back from a last page whose only entry
 * was just deleted. A counted list is brought back to its last page, as it always was.
 */
import { describe, expect, it } from "vitest";

import { buildPaginatedResponse } from "../pagination";

describe("buildPaginatedResponse with a skipped total", () => {
  it("keeps the page asked for where it is empty, with the pages before it", () => {
    expect(
      buildPaginatedResponse([], {
        total: 0,
        page: 4,
        limit: 25,
        totalSkipped: true,
      })
    ).toMatchObject({
      page: 4,
      pagingCounter: 76,
      hasPrevPage: true,
      prevPage: 3,
      hasNextPage: false,
      nextPage: null,
      totalDocs: 0,
      totalSkipped: true,
    });
  });

  it("says nothing comes before an empty first page", () => {
    expect(
      buildPaginatedResponse([], {
        total: 0,
        page: 1,
        limit: 25,
        totalSkipped: true,
      })
    ).toMatchObject({
      page: 1,
      hasPrevPage: false,
      prevPage: null,
      hasNextPage: false,
    });
  });

  it("offers the next page where the row past the page came back", () => {
    expect(
      buildPaginatedResponse([1, 2], {
        total: 5,
        page: 2,
        limit: 2,
        totalSkipped: true,
      })
    ).toMatchObject({ page: 2, hasPrevPage: true, hasNextPage: true });
  });

  // The control: a total that was counted names the last page, and a page past it is that one.
  it("brings a counted list past its end back to its last page, with no marker", () => {
    const counted = buildPaginatedResponse([], {
      total: 50,
      page: 4,
      limit: 25,
    });
    expect(counted).toMatchObject({ page: 2, hasPrevPage: true });
    expect(counted).not.toHaveProperty("totalSkipped");
  });
});
