/**
 * The collections and Singles lists the admin reads answer each item's
 * `admin.group` as its one Content menu group: `group` as written, else the
 * deprecated `sidebarGroup` named through the site's custom groups.
 *
 * Observed on the dispatchers' own answers, so a list that stopped asking the
 * resolver would fail here, not only the resolver's own tests.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../helpers/di", () => ({
  getSingleRegistryFromDI: vi.fn(),
  getSingleEntryServiceFromDI: vi.fn(),
  getSingleMetadataServiceFromDI: vi.fn(),
  getComponentRegistryFromDI: vi.fn(),
  getFieldGroupMetadataServiceFromDI: vi.fn(),
  getAdapterFromDI: vi.fn().mockReturnValue(undefined),
  getLoggerFromDI: vi.fn(),
  getCollectionsHandlerFromDI: vi.fn(),
}));

// The site's settings name the custom group "blog" "Blog & News".
vi.mock("../../../di/container", () => ({
  container: {
    has: (name: string) => name === "generalSettingsService",
    get: () => ({
      getSettings: async () => ({}),
      getCustomSidebarGroups: () => [{ slug: "blog", name: "Blog & News" }],
    }),
  },
}));

vi.mock("../../../route-handler/handler-config", () => ({
  getHandlerConfig: () => ({ plugins: [] }),
}));

vi.mock("../../../services/lib/readable-slug-allowlist", () => ({
  readableSlugAllowlist: vi.fn().mockResolvedValue(undefined),
}));

// The removed-from-code mark reads the database; these lists hand rows back
// as they came.
vi.mock("../../helpers/removed-from-code-marks", () => ({
  withRemovedFromCodeMarks: async (_kind: string, items: unknown[]) => items,
}));

import type { ServiceContainer } from "../../../services";
import {
  getSingleEntryServiceFromDI,
  getSingleMetadataServiceFromDI,
  getSingleRegistryFromDI,
} from "../../helpers/di";
import { asCaller, sessionCaller } from "../../__tests__/request-caller";
import { dispatchCollections } from "../collection-dispatcher";
import { dispatchSingles } from "../single-dispatcher";

type Listed = { items: { slug: string; admin?: Record<string, unknown> }[] };

beforeEach(() => {
  vi.clearAllMocks();
});

describe("listCollections answers each collection's Content menu group", () => {
  it("as group, else sidebarGroup by its custom group's name, group winning", async () => {
    const listCollections = vi.fn().mockResolvedValue({
      success: true,
      statusCode: 200,
      message: "ok",
      data: [
        { slug: "posts", admin: { group: "Blog" } },
        { slug: "news", admin: { sidebarGroup: "blog" } },
        { slug: "offers", admin: { group: "Marketing", sidebarGroup: "blog" } },
        { slug: "pages", admin: {} },
      ],
      meta: { total: 4, page: 1, limit: 10, totalPages: 1 },
    });
    const response = (await asCaller(sessionCaller({ userId: "u1" }), () =>
      dispatchCollections(
        { collections: { listCollections } } as unknown as ServiceContainer,
        "listCollections",
        { page: "1", limit: "10" },
        undefined
      )
    )) as Response;
    const body = (await response.json()) as Listed;

    expect(body.items.map(item => [item.slug, item.admin?.group])).toEqual([
      ["posts", "Blog"],
      ["news", "Blog & News"],
      ["offers", "Marketing"],
      ["pages", undefined],
    ]);
  });
});

describe("listSingles answers each Single's Content menu group", () => {
  it("as group, else sidebarGroup by its custom group's name", async () => {
    vi.mocked(getSingleRegistryFromDI).mockReturnValue({
      listSingles: vi.fn().mockResolvedValue({
        data: [
          { slug: "header", fields: [], admin: { group: "Site" } },
          { slug: "footer", fields: [], admin: { sidebarGroup: "blog" } },
        ],
        total: 2,
      }),
    } as unknown as ReturnType<typeof getSingleRegistryFromDI>);
    vi.mocked(getSingleEntryServiceFromDI).mockReturnValue(
      {} as unknown as ReturnType<typeof getSingleEntryServiceFromDI>
    );
    vi.mocked(getSingleMetadataServiceFromDI).mockReturnValue(
      {} as unknown as ReturnType<typeof getSingleMetadataServiceFromDI>
    );

    const response = (await asCaller(sessionCaller({ userId: "u1" }), () =>
      dispatchSingles("listSingles", { limit: "10" }, undefined)
    )) as Response;
    const body = (await response.json()) as Listed;

    expect(body.items.map(item => [item.slug, item.admin?.group])).toEqual([
      ["header", "Site"],
      ["footer", "Blog & News"],
    ]);
  });
});
