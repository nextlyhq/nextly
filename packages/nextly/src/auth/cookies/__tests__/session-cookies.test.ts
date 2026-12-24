/**
 * Every way a session's access token is cleared also clears the "staff
 * signed in" marker issued with it, so a page never goes on reading a marker
 * whose session the browser has dropped.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  STAFF_MARKER_COOKIE,
  STAFF_MARKER_COOKIE_DEVELOPMENT,
} from "../../session/staff-marker";
import { COOKIE_NAMES } from "../cookie-config";
import { clearSessionCookieSet } from "../session-cookies";

const src = path.resolve(__dirname, "..", "..", "..");

describe("clearing a session", () => {
  it("clears the access token and the marker together", () => {
    const names = clearSessionCookieSet().map(header => header.split("=")[0]);
    expect(names).toEqual([
      COOKIE_NAMES.accessToken,
      STAFF_MARKER_COOKIE,
      STAFF_MARKER_COOKIE_DEVELOPMENT,
    ]);
  });

  it("goes through that one clear everywhere: nothing else clears the access token alone", () => {
    // Read from source, so a new path that ends a session the old way fails
    // here rather than leaving its marker behind.
    const callers = readdirSync(src, { recursive: true })
      .map(file => String(file))
      .filter(
        file =>
          file.endsWith(".ts") &&
          !file.includes("__tests__") &&
          !file.endsWith(".test.ts")
      )
      .filter(file =>
        readFileSync(path.join(src, file), "utf8").includes(
          "clearAccessTokenCookie("
        )
      )
      .map(file => file.split(path.sep).join("/"))
      .sort();
    expect(callers).toEqual([
      "auth/cookies/access-token-cookie.ts",
      "auth/cookies/session-cookies.ts",
    ]);
  });
});
