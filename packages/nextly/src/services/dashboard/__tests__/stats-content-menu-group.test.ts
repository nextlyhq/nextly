/**
 * The dashboard's per-collection figures carry each collection's Content menu
 * group as the admin's lists answer it: `admin.group`, else the deprecated
 * `sidebarGroup` alias named through the site's custom groups. So
 * `GET /api/dashboard/stats` and the Content menu never disagree about where a
 * collection is listed.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { count } = vi.hoisted(() => ({ count: vi.fn() }));
vi.mock("../../../direct-api/nextly", () => ({
  requireNextly: () => ({ count }),
}));

const { containerGet, containerHas } = vi.hoisted(() => ({
  containerGet: vi.fn(),
  containerHas: vi.fn(),
}));
vi.mock("../../../di/container", () => ({
  container: { get: containerGet, has: containerHas },
}));

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import type { Logger } from "../../shared";
import { DashboardService } from "../dashboard-service";
import { allResources, type ReadCaller } from "../readable-resources";

const COLLECTIONS = [
  {
    slug: "posts",
    tableName: "posts",
    labels: { plural: "Posts" },
    admin: { group: "Marketing", sidebarGroup: "blog" },
  },
  {
    slug: "news",
    tableName: "news",
    labels: { plural: "News" },
    admin: { sidebarGroup: "blog" },
  },
  { slug: "pages", tableName: "pages", labels: { plural: "Pages" } },
];

const CALLER: ReadCaller = { user: { id: "admin", roles: ["admin"] } };

function makeService(): DashboardService {
  const adapter = {
    getCapabilities: () => ({ dialect: "sqlite" }),
    executeQuery: vi.fn().mockResolvedValue([{ count: 0 }]),
  } as unknown as DrizzleAdapter;
  const logger: Logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
  return new DashboardService(adapter, logger);
}

beforeEach(() => {
  vi.clearAllMocks();
  containerHas.mockImplementation(
    (name: string) => name === "generalSettingsService"
  );
  containerGet.mockImplementation((name: string) => {
    if (name === "collectionRegistryService") {
      return {
        getAllCollectionsForRead: vi.fn().mockResolvedValue(COLLECTIONS),
      };
    }
    if (name === "singleRegistryService") {
      return { getAllSinglesForRead: vi.fn().mockResolvedValue([]) };
    }
    // The site's settings name the custom group "blog" "Blog & News".
    if (name === "generalSettingsService") {
      return {
        getSettings: async () => ({}),
        getCustomSidebarGroups: () => [{ slug: "blog", name: "Blog & News" }],
      };
    }
    throw new Error(`unexpected container.get("${name}")`);
  });
  count.mockResolvedValue({ total: 1 });
});

describe("the dashboard's per-collection groups", () => {
  it("answer each collection's Content menu group, the alias named as the lists name it", async () => {
    const stats = await makeService().getStats({
      scope: allResources(),
      caller: CALLER,
    });

    expect(
      Object.fromEntries(
        stats.collectionCounts.map(row => [row.slug, row.group])
      )
    ).toEqual({ posts: "Marketing", news: "Blog & News", pages: null });
  });
});
