/**
 * The approval page's routes reach their own handlers by exact path and verb,
 * and only theirs: the request id is read from the path, another verb or a
 * longer path is not taken for a route, and the command door's bearer routes
 * under `/command/approvals` never parse as the page's, so a bearer can't
 * reach a decision by its path.
 */
import { describe, expect, it } from "vitest";

import { parseRestRoute } from "../route-parser";

const requestId = "0b6f3c1e-2d4a-4f5b-9c8d-7e6f5a4b3c2d";

describe("the approval page's routes", () => {
  it("reads a request by GET and decides it by POST, each with the path's id", () => {
    expect(parseRestRoute(["approvals", requestId], "GET")).toEqual({
      service: "approvalPage",
      operation: "single",
      method: "readApproval",
      routeParams: { requestId },
    });
    expect(
      parseRestRoute(["approvals", requestId, "decision"], "POST")
    ).toEqual({
      service: "approvalPage",
      operation: "update",
      method: "decideApproval",
      routeParams: { requestId },
    });
  });

  it("lets the path's id win over a query parameter of the same name", () => {
    const parsed = parseRestRoute(
      ["approvals", requestId, "decision"],
      "POST",
      new URLSearchParams({ requestId: "another" })
    );
    expect(parsed.routeParams?.requestId).toBe(requestId);
  });

  it.each([
    ["POST", ["approvals", requestId]],
    ["GET", ["approvals", requestId, "decision"]],
    ["DELETE", ["approvals", requestId]],
    ["GET", ["approvals"]],
    ["POST", ["approvals", requestId, "decision", "again"]],
    ["POST", ["approvals", requestId, "approve"]],
  ])("is no route of the page for %s /%s", (verb, params) => {
    expect(parseRestRoute([...params], verb).service).not.toBe("approvalPage");
  });

  it("never parses the command door's requester routes as the page's", () => {
    for (const [verb, params] of [
      ["GET", ["command", "approvals", requestId]],
      ["POST", ["command", "approvals", requestId, "withdraw"]],
      ["POST", ["command", "approvals", requestId, "decision"]],
    ] as const) {
      expect(parseRestRoute([...params], verb).service).not.toBe(
        "approvalPage"
      );
    }
  });
});
