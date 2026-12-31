/**
 * The list routes an app mounts (`nextly/api/collections-schema`,
 * `nextly/api/singles`) answer each item's `admin.group` as its one Content
 * menu group, the same answer the admin's own lists give: `group` as written,
 * else the deprecated `sidebarGroup` named through the site's custom groups.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const listCollections = vi.fn();
const listSingles = vi.fn();

vi.mock("../../init", () => ({
  getCachedNextly: vi.fn().mockResolvedValue({}),
}));

vi.mock("../../di", () => ({
  getService: (name: string) =>
    name === "collectionRegistryService"
      ? { listCollections }
      : { listSingles },
}));

// The site's settings name the custom group "blog" "Blog & News".
vi.mock("../../di/container", () => ({
  container: {
    has: (name: string) => name === "generalSettingsService",
    get: () => ({
      getSettings: async () => ({}),
      getCustomSidebarGroups: () => [{ slug: "blog", name: "Blog & News" }],
    }),
  },
}));

vi.mock("../route-auth", () => ({
  requireRouteAuthentication: vi.fn().mockResolvedValue({ userId: "u-1" }),
  requireRouteAnyPermission: vi.fn().mockResolvedValue(undefined),
  requireRouteAllPermissions: vi.fn().mockResolvedValue(undefined),
}));

// Every listed collection readable, and no plugin reshaping the nav list:
// neither is under test here.
vi.mock("../../auth/access/route-gate-adapters", () => ({
  schemaListed: async (_auth: unknown, rows: unknown[]) => rows,
}));
vi.mock("../../auth/code-access", () => ({ getRBACService: () => ({}) }));
vi.mock("../../filters", () => ({
  FilterSeams: { AdminNav: "admin.nav" },
  getFilterRegistry: () => ({
    applyFilters: async (_seam: string, items: unknown[]) => items,
  }),
}));

// Identity passthrough: the timezone formatter is not under test here.
vi.mock("../../lib/date-formatting", () => ({
  withTimezoneFormatting: (response: Response) => response,
}));

import { GET as listCollectionsRoute } from "../collections-schema";
import { GET as listSinglesRoute } from "../singles";

type Listed = { items: { slug: string; admin?: { group?: string } }[] };

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET nextly/api/collections-schema", () => {
  it("answers each collection's Content menu group", async () => {
    listCollections.mockResolvedValue({
      data: [
        { slug: "posts", admin: { group: "Blog" } },
        { slug: "news", admin: { sidebarGroup: "blog" } },
        { slug: "offers", admin: { group: "Marketing", sidebarGroup: "blog" } },
      ],
    });

    const response = await listCollectionsRoute(
      new Request("http://localhost/api/collections/schema")
    );
    const body = (await response.json()) as Listed;

    expect(body.items.map(item => [item.slug, item.admin?.group])).toEqual([
      ["posts", "Blog"],
      ["news", "Blog & News"],
      ["offers", "Marketing"],
    ]);
  });
});

describe("GET nextly/api/singles", () => {
  it("answers each Single's Content menu group", async () => {
    listSingles.mockResolvedValue({
      data: [
        { slug: "header", admin: { group: "Site" } },
        { slug: "footer", admin: { sidebarGroup: "blog" } },
      ],
      total: 2,
    });

    const response = await listSinglesRoute(
      new Request("http://localhost/api/singles")
    );
    const body = (await response.json()) as Listed;

    expect(body.items.map(item => [item.slug, item.admin?.group])).toEqual([
      ["header", "Site"],
      ["footer", "Blog & News"],
    ]);
  });
});
