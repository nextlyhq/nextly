/**
 * The command line's sign-in routes reach their handlers by exact path and
 * verb: the path's own parts become the route's params, a query parameter
 * cannot stand in for them, and a longer path or another verb is not
 * mistaken for a route.
 */
import { describe, expect, it } from "vitest";

import { parseRestRoute } from "../route-parser";

const requestId = "ncr_0123456789abcdef0123456789abcdef";

describe("the command line's sign-in routes", () => {
  it.each([
    ["POST", ["cli-sign-in", "browser"], "startBrowserSignIn", {}],
    [
      "GET",
      ["cli-sign-in", "browser", requestId],
      "describeBrowserSignIn",
      { requestId },
    ],
    [
      "POST",
      ["cli-sign-in", "browser", requestId, "approve"],
      "approveBrowserSignIn",
      { requestId },
    ],
    [
      "POST",
      ["cli-sign-in", "browser", requestId, "deny"],
      "denyBrowserSignIn",
      { requestId },
    ],
    [
      "POST",
      ["cli-sign-in", "browser", requestId, "token"],
      "exchangeBrowserSignIn",
      { requestId },
    ],
    ["POST", ["cli-sign-in", "phone"], "startPhoneSignIn", {}],
    ["POST", ["cli-sign-in", "phone", "find"], "findPhoneSignIn", {}],
    ["POST", ["cli-sign-in", "phone", "approve"], "approvePhoneSignIn", {}],
    ["POST", ["cli-sign-in", "phone", "deny"], "denyPhoneSignIn", {}],
    ["POST", ["cli-sign-in", "phone", "token"], "pollPhoneSignIn", {}],
    ["POST", ["cli-sign-in", "sign-out"], "signOutCli", {}],
    ["POST", ["cli-sign-in", "renew"], "renewCliSignIn", {}],
    ["GET", ["cli-sign-ins"], "listCliSignIns", {}],
    [
      "DELETE",
      ["cli-sign-ins", "ncc_1"],
      "revokeCliSignIn",
      { credentialId: "ncc_1" },
    ],
  ] as const)("%s /%s reaches %s", (verb, path, method, params) => {
    const parsed = parseRestRoute([...path], verb);
    expect(parsed).toMatchObject({ service: "cliSignIn", method });
    expect(parsed.routeParams).toEqual(params);
  });

  it("takes the request id from the path, never from a query parameter of the same name", () => {
    const parsed = parseRestRoute(
      ["cli-sign-in", "browser", requestId, "approve"],
      "POST",
      new URLSearchParams({ requestId: "ncr_from_the_query" })
    );
    expect(parsed.routeParams?.requestId).toBe(requestId);
  });

  it.each([
    ["a longer path", "POST", ["cli-sign-in", "phone", "token", "extra"]],
    ["another verb", "GET", ["cli-sign-in", "phone", "token"]],
    ["an unknown step", "POST", ["cli-sign-in", "browser", requestId, "skip"]],
    ["an empty id", "DELETE", ["cli-sign-ins", ""]],
  ] as const)("matches nothing for %s", (_case, verb, path) => {
    expect(parseRestRoute([...path], verb).service).not.toBe("cliSignIn");
  });
});
