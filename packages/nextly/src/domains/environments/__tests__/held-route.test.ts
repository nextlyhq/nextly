/**
 * The held banner's route: `/api/environment/held` and nothing under it, its
 * handler named whatever the verb so it can refuse one it does not serve;
 * and a caller who is not signed in is refused before anything is read.
 */
import { describe, expect, it, vi } from "vitest";

const reads = vi.hoisted(() => ({ environment: 0 }));

vi.mock("../current", () => ({
  currentSiteEnvironment: async () => {
    reads.environment += 1;
    throw new Error("read before the caller was known");
  },
}));
// No session and no key: the refusal authentication answers with.
vi.mock("../../../auth/middleware", () => ({
  requireAuthentication: async () => ({
    success: false,
    statusCode: 401,
    message: "Authentication required",
    error: "Unauthorized",
    data: null,
    code: "AUTH_REQUIRED",
  }),
  isErrorResponse: (value: object) => "statusCode" in value,
}));

import { getHeldSite } from "../../../api/environment-held";
import { parseRestRoute } from "../../../route-handler/route-parser";

describe("the held banner's route", () => {
  it.each(["GET", "POST"])(
    "parses %s /environment/held to its handler",
    method => {
      expect(parseRestRoute(["environment", "held"], method)).toMatchObject({
        service: "environment",
        method: "getHeldSite",
      });
    }
  );

  it.each([
    [["environment"]],
    [["environment", "held", "more"]],
    [["environment", "stamp"]],
  ])("leaves %j to whatever else answers it", path => {
    expect(parseRestRoute(path, "GET")).not.toMatchObject({
      service: "environment",
    });
  });

  it("refuses a caller who is not signed in, and reads nothing", async () => {
    const response = await getHeldSite(
      new Request("http://localhost/api/environment/held")
    );
    expect(response.status).toBe(401);
    expect(reads.environment).toBe(0);
  });
});
