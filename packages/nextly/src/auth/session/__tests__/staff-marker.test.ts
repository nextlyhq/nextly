/**
 * The "staff signed in" marker on its own: its cookie, its lifetime, and that
 * it is a credential for nothing but itself.
 */
import { decodeJwt } from "jose";
import { describe, expect, it } from "vitest";

import { signAccessToken } from "../../jwt/sign";
import { verifyAccessToken } from "../../jwt/verify";
import { signPreviewToken } from "../../preview/preview-token";
import {
  STAFF_MARKER_COOKIE,
  STAFF_MARKER_COOKIE_DEVELOPMENT,
  clearStaffMarkerCookies,
  staffMarkerCookie,
  verifyStaffMarker,
} from "../staff-marker";

const SECRET = "test-secret-must-be-at-least-32-characters-long!!";

/** An access token as sign-in signs one. */
function accessToken(ttlSeconds = 900): Promise<string> {
  return signAccessToken(
    {
      sub: "user-1",
      email: "staff@example.com",
      name: "Staff Member",
      image: null,
      roleIds: ["role-1"],
      nx_sev: 3,
    },
    SECRET,
    ttlSeconds
  );
}

/** The cookie's value and attributes, from its Set-Cookie header. */
function parsed(header: string) {
  const [pair, ...attributes] = header.split("; ");
  const at = pair.indexOf("=");
  return {
    name: pair.slice(0, at),
    value: decodeURIComponent(pair.slice(at + 1)),
    attributes,
  };
}

describe("the marker's cookie", () => {
  it("is __Host- over HTTPS: Secure, HttpOnly, on the whole site, no Domain", async () => {
    const header = await staffMarkerCookie(await accessToken(), {
      secret: SECRET,
      isProduction: true,
    });
    const cookie = parsed(String(header));
    expect(cookie.name).toBe(STAFF_MARKER_COOKIE);
    expect(cookie.attributes).toEqual(
      expect.arrayContaining(["HttpOnly", "Secure", "SameSite=Lax", "Path=/"])
    );
    expect(cookie.attributes.some(a => a.startsWith("Domain="))).toBe(false);
  });

  it("has its development name over plain HTTP, where __Host- can't be set", async () => {
    const header = await staffMarkerCookie(await accessToken(), {
      secret: SECRET,
      isProduction: false,
    });
    const cookie = parsed(String(header));
    expect(cookie.name).toBe(STAFF_MARKER_COOKIE_DEVELOPMENT);
    expect(cookie.attributes).not.toContain("Secure");
    expect(cookie.attributes).toContain("HttpOnly");
  });

  it("lasts no longer than the access token it is issued with", async () => {
    const token = await accessToken(600);
    const header = await staffMarkerCookie(token, {
      secret: SECRET,
      isProduction: true,
    });
    const cookie = parsed(String(header));
    const marker = decodeJwt(cookie.value);
    expect(marker.exp).toBe(decodeJwt(token).exp);
    const maxAge = Number(
      cookie.attributes.find(a => a.startsWith("Max-Age="))?.slice(8)
    );
    expect(maxAge).toBeGreaterThan(590);
    expect(maxAge).toBeLessThanOrEqual(600);
  });

  it("is cleared under both names, the __Host- one with Secure, as a browser requires", () => {
    const [secure, development] = clearStaffMarkerCookies();
    expect(secure).toMatch(new RegExp(`^${STAFF_MARKER_COOKIE}=;`));
    expect(secure).toContain("Max-Age=0");
    expect(secure).toContain("Secure");
    expect(secure).toContain("Path=/");
    expect(development).toMatch(
      new RegExp(`^${STAFF_MARKER_COOKIE_DEVELOPMENT}=;`)
    );
    expect(development).toContain("Max-Age=0");
  });
});

describe("the marker as a credential", () => {
  async function marker(): Promise<string> {
    const header = await staffMarkerCookie(await accessToken(), {
      secret: SECRET,
      isProduction: true,
    });
    return parsed(String(header)).value;
  }

  it("names the account, its name and its session's epoch", async () => {
    expect(await verifyStaffMarker(await marker(), SECRET)).toEqual({
      userId: "user-1",
      name: "Staff Member",
      sessionEpoch: 3,
    });
  });

  it("is refused as a session", async () => {
    const result = await verifyAccessToken(await marker(), SECRET);
    expect(result.valid).toBe(false);
  });

  it("refuses a session token presented as a marker", async () => {
    expect(await verifyStaffMarker(await accessToken(), SECRET)).toBeNull();
  });

  it("refuses a preview token presented as a marker", async () => {
    const { token } = await signPreviewToken(
      { collection: "posts", entryId: "1" },
      SECRET,
      { minter: "user-1", generation: 0 }
    );
    expect(await verifyStaffMarker(token, SECRET)).toBeNull();
  });

  it("refuses a marker signed with another site's secret", async () => {
    expect(
      await verifyStaffMarker(
        await marker(),
        "another-secret-that-is-at-least-32-characters!!"
      )
    ).toBeNull();
  });
});
