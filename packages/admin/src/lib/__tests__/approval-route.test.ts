/**
 * The approval page's address resolves to its page, signed in and drawn on
 * its own, outside the admin's frame, while every other private screen keeps
 * the frame: the route table's declaration is what decides it, carried
 * through the resolver as a click asks it.
 */
import { describe, expect, it } from "vitest";

import { resolveRoute } from "@admin/lib/routing";

describe("the approval page's route", () => {
  it("is a signed-in screen drawn on its own, with the request's id", () => {
    const resolved = resolveRoute("/admin/approvals/req-1", "");
    expect(resolved.routeType).toBe("private");
    expect(resolved.frame).toBe("solo");
    expect(resolved.params).toEqual({ id: "req-1" });
    // Asked of the person, not of a permission: the server shows a request
    // only to the person it is for.
    expect(resolved.requiredPermission).toBeUndefined();
  });

  it.each([
    "/admin",
    "/admin/cli-sign-in",
    "/admin/inbox",
    "/admin/releases/r1",
  ])("keeps the admin's frame for %s", path => {
    expect(resolveRoute(path, "").frame).toBeUndefined();
  });
});
