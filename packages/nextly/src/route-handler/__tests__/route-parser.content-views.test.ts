/**
 * The Content panel's Views route: a read of one View's page or of the
 * numbers, under `/content-views/<name>`. Another verb, the bare resource or a
 * longer path is another route and is not answered as this one; a name that
 * is no View reaches the handler, which refuses it as not found.
 *
 * @module route-handler/__tests__/route-parser.content-views.test
 */
import { describe, expect, it } from "vitest";

import { parseRestRoute } from "../route-parser";

describe("parsing the Content panel's Views route", () => {
  it.each(["counts", "drafts", "scheduled", "recent"])(
    "routes GET /content-views/%s to the Views' read",
    name => {
      expect(parseRestRoute(["content-views", name], "GET")).toMatchObject({
        service: "contentViews",
        method: "readContentViews",
      });
    }
  );

  it.each([
    [["content-views"], "GET"],
    [["content-views", "drafts", "more"], "GET"],
    [["content-views", "drafts"], "POST"],
    [["content-views", "drafts"], "PATCH"],
    [["content-views", "drafts"], "DELETE"],
  ] as const)("does not route %j %s to it", (path, verb) => {
    expect(parseRestRoute([...path], verb).service).not.toBe("contentViews");
  });
});
