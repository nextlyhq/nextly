/**
 * A person's Inbox tab pages in index order.
 *
 * A tab's list filters by the person, the tab's intent and whether the item
 * is Done, and then orders by {@link NOTICE_PAGE_ORDER}. An index that stops
 * short of the order's last column leaves the database to sort every matching
 * row before it can apply a page's limit.
 */
import { describe, expect, it } from "vitest";

import { NOTICES_INDEXES } from "../../../schemas/_internal/core-indexes";
import { NOTICE_PAGE_ORDER } from "../notices-service";

const order = NOTICE_PAGE_ORDER.map(entry => entry.column);
const indexColumns = NOTICES_INDEXES.map(index => [...index.columns]);

describe("the notices inbox indexes", () => {
  it("page by when an item was last written, ties by id", () => {
    expect(order).toEqual(["updatedAt", "id"]);
  });

  it("cover a tab's list in the order it pages", () => {
    expect(indexColumns).toContainEqual([
      "userId",
      "intent",
      "doneAt",
      ...order,
    ]);
  });

  it("cover a person's open alerts", () => {
    expect(indexColumns).toContainEqual(["userId", "intent", "resolvedAt"]);
  });

  it("cover a person's unread count", () => {
    expect(
      indexColumns.some(
        columns => columns[0] === "userId" && columns[1] === "readAt"
      )
    ).toBe(true);
  });
});
