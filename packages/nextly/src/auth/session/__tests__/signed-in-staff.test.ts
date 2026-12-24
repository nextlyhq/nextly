/**
 * What a page is told about a signed-in staff member, and where one who isn't
 * signed in is sent. The account's standing and roles are the database's to
 * answer; `signed-in-staff.integration.test.ts` reads them for real, and here
 * they are stood in for, to hold what this module does with each answer.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const SECRET = vi.hoisted(() => {
  const secret = "test-secret-must-be-at-least-32-characters-long!!";
  process.env.NEXTLY_SECRET = secret;
  return secret;
});

const standing = vi.hoisted(() => ({ current: true }));
const roles = vi.hoisted(() => ({
  read: vi.fn(async (_userId: string) => ["editor"]),
}));
const cookieStore = vi.hoisted(() => ({ values: new Map<string, string>() }));
const redirected = vi.hoisted(() => ({ to: [] as string[] }));

vi.mock("../session-standing", () => ({
  sessionTokenIsCurrent: vi.fn(async () => standing.current),
}));
vi.mock("../../../services/lib/permissions", () => ({
  listRoleSlugsForUserStrict: roles.read,
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      cookieStore.values.has(name)
        ? { name, value: cookieStore.values.get(name) }
        : undefined,
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    redirected.to.push(to);
    throw new Error("NEXT_REDIRECT");
  },
}));

import { signAccessToken } from "../../jwt/sign";
import {
  getSignedInStaff,
  redirectToStaffSignIn,
  signedInStaffFrom,
  staffSignInPath,
} from "../signed-in-staff";
import {
  STAFF_MARKER_COOKIE_DEVELOPMENT,
  staffMarkerCookie,
} from "../staff-marker";

async function marker(): Promise<string> {
  const token = await signAccessToken(
    {
      sub: "user-1",
      email: "staff@example.com",
      name: "Staff Member",
      image: null,
      roleIds: ["role-1"],
      nx_sev: 0,
    },
    SECRET
  );
  const header = String(
    await staffMarkerCookie(token, { secret: SECRET, isProduction: false })
  );
  const pair = header.split("; ")[0];
  return decodeURIComponent(pair.slice(pair.indexOf("=") + 1));
}

beforeEach(() => {
  standing.current = true;
  roles.read.mockClear();
  cookieStore.values.clear();
  redirected.to = [];
});

describe("signedInStaffFrom", () => {
  it("tells who is signed in: id, name and role slugs", async () => {
    expect(await signedInStaffFrom(await marker(), SECRET)).toEqual({
      id: "user-1",
      name: "Staff Member",
      roles: ["editor"],
    });
    expect(roles.read).toHaveBeenCalledWith("user-1");
  });

  it("answers no one when no marker is sent", async () => {
    expect(await signedInStaffFrom(null, SECRET)).toBeNull();
    expect(await signedInStaffFrom("", SECRET)).toBeNull();
  });

  it("answers no one for a marker that isn't one", async () => {
    expect(await signedInStaffFrom("not-a-token", SECRET)).toBeNull();
  });

  it("answers no one once the account may no longer use its session", async () => {
    standing.current = false;
    expect(await signedInStaffFrom(await marker(), SECRET)).toBeNull();
    // Judged before the roles are read, which a refused account never needs.
    expect(roles.read).not.toHaveBeenCalled();
  });

  it("throws when the roles can't be read, rather than answering no roles", async () => {
    roles.read.mockRejectedValueOnce(new Error("database unavailable"));
    await expect(signedInStaffFrom(await marker(), SECRET)).rejects.toThrow(
      "database unavailable"
    );
  });
});

describe("getSignedInStaff", () => {
  it("reads the marker from the request's cookies, by the name this site sets", async () => {
    cookieStore.values.set(STAFF_MARKER_COOKIE_DEVELOPMENT, await marker());
    expect(await getSignedInStaff()).toEqual({
      id: "user-1",
      name: "Staff Member",
      roles: ["editor"],
    });
  });

  it("answers no one when the request carries no marker", async () => {
    expect(await getSignedInStaff()).toBeNull();
  });
});

describe("the way to sign in", () => {
  it("returns to a path on this site", () => {
    expect(staffSignInPath("/members/area?tab=1")).toBe(
      "/admin/login?next=%2Fmembers%2Farea%3Ftab%3D1"
    );
  });

  it.each([
    ["another site", "https://evil.example/members"],
    ["a protocol-relative address", "//evil.example/members"],
    ["a backslash authority", "/\\evil.example"],
    ["a relative path", "members"],
    ["a control character", "/members\n/x"],
  ])("drops a return to %s", (_what, returnTo) => {
    expect(staffSignInPath(returnTo)).toBe("/admin/login");
  });

  it("asks for no return when given none", () => {
    expect(staffSignInPath()).toBe("/admin/login");
  });

  it("sends the visitor there with Next.js's redirect", async () => {
    await expect(
      redirectToStaffSignIn({ returnTo: "/members" })
    ).rejects.toThrow("NEXT_REDIRECT");
    expect(redirected.to).toEqual(["/admin/login?next=%2Fmembers"]);
  });
});
