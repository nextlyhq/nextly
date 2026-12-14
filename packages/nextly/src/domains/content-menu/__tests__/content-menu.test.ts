/**
 * The reader's content types are the registry's rows under two conditions:
 * the slugs the SHARED read resolver allows this caller, and none of the slugs
 * the configuration declares internal. Collections are read across every page;
 * both kinds carry the "removed from code" mark the lists apply.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { services, allowlist, mark } = vi.hoisted(() => ({
  services: new Map<string, unknown>(),
  allowlist: vi.fn(),
  mark: vi.fn(),
}));

// The container is the seam the dispatcher's lists reach their services
// through; stood in so each case decides what the registry answers.
vi.mock("../../../di", () => ({
  getService: (name: string) => services.get(name),
}));
// The one read decision every list asks: mocked so a case can allow any slugs
// without the RBAC stack, and observed so it is seen to be asked. A case makes
// a registry unreadable by answering `UNREACHABLE` for its kind.
vi.mock("../../../services/lib/readable-slug-allowlist", () => ({
  readableSlugsOfKind: async (caller: unknown, kind: string) => {
    const slugs = (await allowlist(caller, kind)) as string[] | "unreachable";
    return slugs === "unreachable"
      ? { slugs: [], reachable: false }
      : { slugs, reachable: true };
  },
}));
vi.mock("../../../dispatcher/helpers/removed-from-code-marks", () => ({
  withRemovedFromCodeMarks: mark,
}));

import { readContentMenu } from "../content-menu";

const caller = { userId: "editor-1", authMethod: "session", permissions: [] };

/** The list options a registry read is handed. */
interface ListOptions {
  page?: number;
  limit?: number;
  offset?: number;
  slugAllowlist?: string[];
  slugDenylist?: string[];
}

const listCollections = vi.fn<(options: ListOptions) => Promise<unknown>>();
const listSingles = vi.fn<(options: ListOptions) => Promise<unknown>>();

/** A collections page as the metadata service answers it. */
function collectionsPage(
  slugs: string[],
  meta: { page: number; totalPages: number; limit: number }
) {
  return {
    success: true,
    statusCode: 200,
    message: "Collections fetched successfully",
    data: slugs.map(slug => ({ slug, name: slug })),
    meta: { total: slugs.length, ...meta },
  };
}

function withConfig(config: object) {
  services.set("config", config);
}

beforeEach(() => {
  vi.clearAllMocks();
  services.clear();
  services.set("collectionsHandler", { listCollections });
  services.set("singleRegistryService", { listSingles });
  withConfig({});
  allowlist.mockImplementation(async (_caller: unknown, kind: string) =>
    kind === "collection" ? ["posts", "form-sends"] : ["homepage"]
  );
  listCollections.mockResolvedValue(
    collectionsPage(["posts"], { page: 1, totalPages: 1, limit: 100 })
  );
  listSingles.mockResolvedValue({ data: [{ slug: "homepage" }], total: 1 });
  // Marks each row, so the answer shows it passed through the mark.
  mark.mockImplementation(
    async (kind: string, rows: Record<string, unknown>[]) =>
      rows.map(row => ({ ...row, markedAs: kind }))
  );
});

describe("readContentMenu", () => {
  it("hands the configuration's internal slugs to each registry read as its denylist", async () => {
    withConfig({
      collections: [{ slug: "posts" }],
      singles: [{ slug: "sync-state", internal: true }],
      plugins: [
        {
          name: "@acme/forms",
          renameMap: { "form-uploads": "site-uploads" },
          contributes: {
            collections: [
              { slug: "form-sends", internal: true },
              { slug: "form-uploads", internal: true },
            ],
          },
        },
      ],
    });

    await readContentMenu(caller as never);

    expect(listCollections).toHaveBeenCalledWith(
      expect.objectContaining({
        slugDenylist: ["form-sends", "site-uploads"],
      })
    );
    expect(listSingles).toHaveBeenCalledWith(
      expect.objectContaining({ slugDenylist: ["sync-state"] })
    );
  });

  it("scopes each read by the shared resolver's allowlist for this caller", async () => {
    await readContentMenu(caller as never);

    expect(allowlist).toHaveBeenCalledWith(caller, "collection");
    expect(allowlist).toHaveBeenCalledWith(caller, "single");
    expect(listCollections).toHaveBeenCalledWith(
      expect.objectContaining({ slugAllowlist: ["posts", "form-sends"] })
    );
    expect(listSingles).toHaveBeenCalledWith(
      expect.objectContaining({ slugAllowlist: ["homepage"] })
    );
  });

  it("reads every page of collections, and the Singles in one unpaged read", async () => {
    const full = Array.from({ length: 100 }, (_, i) => `c${i}`);
    listCollections
      .mockResolvedValueOnce(
        collectionsPage(full, { page: 1, totalPages: 2, limit: 100 })
      )
      .mockResolvedValueOnce(
        collectionsPage(["last"], { page: 2, totalPages: 2, limit: 100 })
      );

    const menu = await readContentMenu(caller as never);

    expect(listCollections).toHaveBeenCalledTimes(2);
    expect(listCollections.mock.calls.map(([options]) => options.page)).toEqual(
      [1, 2]
    );
    expect(menu.collections.map(row => row.slug)).toEqual([...full, "last"]);
    // No limit or offset: the registry answers every row.
    const [singleOptions] = listSingles.mock.calls[0];
    expect(singleOptions).not.toHaveProperty("limit");
    expect(singleOptions).not.toHaveProperty("offset");
  });

  it("answers both kinds with the removed-from-code mark applied", async () => {
    const menu = await readContentMenu(caller as never);

    expect(menu).toEqual({
      collections: [{ slug: "posts", name: "posts", markedAs: "collection" }],
      singles: [{ slug: "homepage", markedAs: "single" }],
      // Arranged from the same rows: with no groups set, the fallback headings.
      groups: [
        { kind: "collections", items: [{ kind: "collection", slug: "posts" }] },
        { kind: "singles", items: [{ kind: "single", slug: "homepage" }] },
      ],
    });
  });

  it("fails as the list fails when the collections read fails", async () => {
    listCollections.mockResolvedValue({
      success: false,
      statusCode: 500,
      message: "Failed to fetch collections",
      data: null,
    });

    await expect(readContentMenu(caller as never)).rejects.toThrow();
  });

  it.each(["collection", "single"])(
    "fails, rather than answering no content, when the %s registry cannot be read",
    async unreadable => {
      allowlist.mockImplementation(async (_caller: unknown, kind: string) =>
        kind === unreadable
          ? "unreachable"
          : kind === "collection"
            ? ["posts"]
            : ["homepage"]
      );
      await expect(readContentMenu(caller as never)).rejects.toMatchObject({
        code: "SERVICE_UNAVAILABLE",
      });
    }
  );
});

describe("readContentMenu's groups", () => {
  it("arranges only what the reader may read, so a group of types they cannot read is not answered", async () => {
    // A reader allowed three collections: the registry answers those alone,
    // and the Shop group, whose types they may not read, never appears.
    withConfig({
      collections: [
        { slug: "posts" },
        { slug: "authors" },
        { slug: "pages" },
        { slug: "products" },
      ],
      singles: [{ slug: "homepage" }],
    });
    allowlist.mockImplementation(async (_caller: unknown, kind: string) =>
      kind === "collection" ? ["posts", "authors", "pages"] : []
    );
    listCollections.mockResolvedValue({
      ...collectionsPage([], { page: 1, totalPages: 1, limit: 100 }),
      data: [
        { slug: "authors", name: "authors", admin: { group: "Blog" } },
        { slug: "pages", name: "pages" },
        { slug: "posts", name: "posts", admin: { group: "Blog" } },
      ],
    });
    listSingles.mockResolvedValue({ data: [], total: 0 });

    const menu = await readContentMenu(caller as never);

    expect(menu.groups).toEqual([
      {
        kind: "group",
        key: "blog",
        name: "Blog",
        items: [
          { kind: "collection", slug: "posts" },
          { kind: "collection", slug: "authors" },
        ],
      },
      { kind: "collections", items: [{ kind: "collection", slug: "pages" }] },
    ]);
  });

  it("groups a type that names its group only through the deprecated sidebarGroup, as the list routes do", async () => {
    withConfig({ collections: [{ slug: "posts" }, { slug: "pages" }] });
    listCollections.mockResolvedValue({
      ...collectionsPage([], { page: 1, totalPages: 1, limit: 100 }),
      data: [
        { slug: "pages", name: "pages" },
        { slug: "posts", name: "posts", admin: { sidebarGroup: "blog" } },
      ],
    });
    listSingles.mockResolvedValue({ data: [], total: 0 });

    const menu = await readContentMenu(caller as never);

    // With no site names for its custom groups, the slug is shown with a
    // capital first letter, as a missing name has always meant.
    expect(menu.groups).toEqual([
      {
        kind: "group",
        key: "blog",
        name: "Blog",
        items: [{ kind: "collection", slug: "posts" }],
      },
      { kind: "collections", items: [{ kind: "collection", slug: "pages" }] },
    ]);
  });

  it("leaves out the plugin collections its own place lists when the site places the plugin in its own rail item", async () => {
    withConfig({
      collections: [{ slug: "posts" }],
      plugins: [{ name: "@acme/shop", admin: { placement: "collections" } }],
      admin: { pluginOverrides: { "acme-shop": { placement: "standalone" } } },
    });
    listCollections.mockResolvedValue({
      ...collectionsPage([], { page: 1, totalPages: 1, limit: 100 }),
      data: [
        { slug: "posts", name: "posts" },
        {
          slug: "products",
          name: "products",
          source: "plugin:@acme/shop",
          admin: { isPlugin: true },
        },
      ],
    });
    listSingles.mockResolvedValue({ data: [], total: 0 });

    const menu = await readContentMenu(caller as never);

    expect(menu.groups).toEqual([
      { kind: "collections", items: [{ kind: "collection", slug: "posts" }] },
    ]);
  });

  // A plugin placed nowhere, or in the retired Plugins place, keeps its
  // collections out of Content: they are listed in no menu, by choice or
  // with a development warning, never moved under Collections instead.
  it.each(["none", "plugins"])(
    "leaves out the plugin collections of a plugin placed %s",
    async placement => {
      withConfig({
        collections: [{ slug: "posts" }],
        plugins: [{ name: "@acme/forms", admin: { placement } }],
      });
      listCollections.mockResolvedValue({
        ...collectionsPage([], { page: 1, totalPages: 1, limit: 100 }),
        data: [
          { slug: "posts", name: "posts" },
          {
            slug: "forms",
            name: "forms",
            source: "plugin:@acme/forms",
            admin: { isPlugin: true },
          },
        ],
      });
      listSingles.mockResolvedValue({ data: [], total: 0 });

      const menu = await readContentMenu(caller as never);

      expect(menu.groups).toEqual([
        {
          kind: "collections",
          items: [{ kind: "collection", slug: "posts" }],
        },
      ]);
    }
  );
});
