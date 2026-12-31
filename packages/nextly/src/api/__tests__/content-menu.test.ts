/**
 * `GET /api/admin-meta/content-menu`: refused with 401 before anything is read
 * for a caller who is not signed in; for a signed-in reader, the reader's
 * content types as `{ collections, singles }`, asked for with the caller
 * `readAccessCaller` builds, and kept out of shared caches.
 *
 * @module api/__tests__/content-menu.test
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { requireAuthentication, readContentMenu, getCachedNextly } = vi.hoisted(
  () => ({
    requireAuthentication: vi.fn(),
    readContentMenu: vi.fn(),
    getCachedNextly: vi.fn(),
  })
);

vi.mock("../../auth/middleware", () => ({
  requireAuthentication,
  isErrorResponse: (value: unknown) =>
    typeof value === "object" &&
    value !== null &&
    "statusCode" in value &&
    "error" in value,
}));
// The real headers and `readAccessCaller`; only the role lookup behind
// `readCaller` is the test's.
vi.mock("../authenticated-read", async importOriginal => ({
  ...(await importOriginal<typeof import("../authenticated-read")>()),
  readCaller: async (auth: { userId: string }) => ({
    user: { id: auth.userId, roles: ["editor"] },
  }),
}));
vi.mock("../../init", () => ({ getCachedNextly }));
vi.mock("../../domains/content-menu/content-menu", () => ({
  readContentMenu,
}));

const { getContentMenu } = await import("../content-menu");

function request() {
  return new Request("http://localhost/api/admin-meta/content-menu");
}

beforeEach(() => {
  vi.clearAllMocks();
  requireAuthentication.mockResolvedValue({ userId: "reader" });
  getCachedNextly.mockResolvedValue({});
  readContentMenu.mockResolvedValue({
    collections: [{ slug: "posts", name: "posts" }],
    singles: [{ slug: "homepage" }],
  });
});

describe("GET /api/admin-meta/content-menu", () => {
  it("refuses a caller who is not signed in, before reading anything", async () => {
    requireAuthentication.mockResolvedValueOnce({
      statusCode: 401,
      error: "Authentication required",
    });

    const response = await getContentMenu(request());

    expect(response.status).toBe(401);
    expect(getCachedNextly).not.toHaveBeenCalled();
    expect(readContentMenu).not.toHaveBeenCalled();
  });

  it("answers the reader's content types as { collections, singles }, privately", async () => {
    const response = await getContentMenu(request());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      collections: [{ slug: "posts", name: "posts" }],
      singles: [{ slug: "homepage" }],
    });
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("asks for the content types with the caller readAccessCaller builds", async () => {
    await getContentMenu(request());

    expect(readContentMenu).toHaveBeenCalledWith({
      userId: "reader",
      authMethod: "session",
      permissions: [],
      roles: ["editor"],
    });
  });
});
