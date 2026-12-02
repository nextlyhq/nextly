/**
 * The addresses the content route pre-renders are listed only once any
 * start-up pass over the store has finished, so a build run while the passes
 * are still claiming or moving entries never lists a store they have not
 * settled. Boot is not held for the passes: the listing joins one in flight.
 */
import { describe, expect, it, vi } from "vitest";

import type { Claims } from "./claim-store";
import { contentAddressService } from "./content-addresses";

/** A store holding one entry's address, recording when it is read. */
function store() {
  const listEntries = vi.fn(async () => ({
    data: [
      {
        id: "c1",
        claimKey: "k1",
        kind: "address",
        locale: "en",
        path: "/blog/hello",
        holderCollection: "posts",
        holderId: "1",
      },
    ],
    pagination: { total: 1 },
  }));
  const claims = {
    services: { ownCollections: { listEntries }, collections: {} },
    slug: "claims",
    dialect: "sqlite",
  } as unknown as Claims;
  return { claims, listEntries };
}

/** A promise and the function that settles it. */
function deferred(): { promise: Promise<void>; settle: () => void } {
  let settle = (): void => undefined;
  const promise = new Promise<void>(resolve => {
    settle = resolve;
  });
  return { promise, settle };
}

describe("the addresses listed for pre-rendering", () => {
  it("wait for a start-up pass in flight, and read the store only after it", async () => {
    const { claims, listEntries } = store();
    const pass = deferred();
    let running: Promise<void> | null = pass.promise;
    const service = contentAddressService({
      claims,
      defaultLocale: () => "en",
      collections: [],
      holders: ["pages", "posts"],
      entryHolders: async () => ["posts"],
      storesAddress: async () => false,
      startup: () => running,
    });

    let listed: { paths: string[][] } | undefined;
    const listing = service.addresses(undefined, { limit: 10 }).then(result => {
      listed = result;
    });
    // Let every ready continuation run: the listing is still waiting.
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(listed).toBeUndefined();
    expect(listEntries).not.toHaveBeenCalled();

    pass.settle();
    running = null;
    await listing;
    expect(listed?.paths).toEqual([["blog", "hello"]]);
    expect(listEntries).toHaveBeenCalledTimes(1);
  });

  it("are read at once when no pass is running", async () => {
    const { claims } = store();
    const service = contentAddressService({
      claims,
      defaultLocale: () => "en",
      collections: [],
      holders: ["pages", "posts"],
      entryHolders: async () => ["posts"],
      storesAddress: async () => false,
      startup: () => null,
    });
    expect((await service.addresses("en", { limit: 10 })).paths).toEqual([
      ["blog", "hello"],
    ]);
  });

  it("are the entries' alone, so the pages' addresses never take a share of the limit", async () => {
    const listEntries = vi.fn(async () => ({
      data: [
        {
          id: "c0",
          claimKey: "k0",
          kind: "address",
          locale: "en",
          path: "/about",
          holderCollection: "pages",
          holderId: "p1",
        },
        {
          id: "c1",
          claimKey: "k1",
          kind: "address",
          locale: "en",
          path: "/blog/hello",
          holderCollection: "posts",
          holderId: "1",
        },
      ],
      pagination: { total: 1 },
    }));
    const service = contentAddressService({
      claims: {
        services: { ownCollections: { listEntries }, collections: {} },
        slug: "claims",
        dialect: "sqlite",
      } as unknown as Claims,
      defaultLocale: () => "en",
      collections: [],
      holders: ["pages", "posts"],
      entryHolders: async () => ["posts"],
      storesAddress: async () => false,
    });
    expect((await service.addresses("en", { limit: 1 })).paths).toEqual([
      ["blog", "hello"],
    ]);
    // Narrowed in the read itself, so the limit counts entries only.
    expect(listEntries).toHaveBeenCalledWith(
      "claims",
      expect.objectContaining({
        where: expect.objectContaining({
          holderCollection: { in: ["posts"] },
        }),
        pagination: { limit: 1, page: 1 },
      })
    );
  });

  it("are none, and read nothing, when no collection is served under an address", async () => {
    const { claims, listEntries } = store();
    const service = contentAddressService({
      claims,
      defaultLocale: () => "en",
      collections: [],
      holders: ["pages"],
      entryHolders: async () => [],
      storesAddress: async () => false,
    });
    expect(await service.addresses("en", { limit: 10 })).toEqual({
      paths: [],
      total: 0,
    });
    expect(listEntries).not.toHaveBeenCalled();
  });
});

describe("the paths entries are served at", () => {
  /** A store holding `rows`, answering each read with every row it holds. */
  function holding(rows: Record<string, unknown>[], homeInCode = false) {
    const listEntries = vi.fn(async () => ({
      data: rows,
      pagination: { total: rows.length },
    }));
    const service = contentAddressService({
      claims: {
        services: { ownCollections: { listEntries }, collections: {} },
        slug: "claims",
        dialect: "sqlite",
      } as unknown as Claims,
      defaultLocale: () => "en",
      collections: [],
      holders: ["pages", "posts"],
      entryHolders: async () => ["posts"],
      storesAddress: async () => false,
      startup: () => null,
      homeInCode,
    });
    return { service, listEntries };
  }

  const row = (id: string, holderId: string, path: string, locale = "en") => ({
    id,
    claimKey: `k-${id}`,
    kind: "address",
    locale,
    path,
    holderCollection: "pages",
    holderId,
  });

  it("are read for many entries in one read, each matched again exactly", async () => {
    const { service, listEntries } = holding([
      row("c1", "p1", "/about"),
      row("c2", "p2", "/team"),
      // Another language's, and one nobody asked for: neither answers.
      row("c3", "p3", "/de/kontakt", "de"),
      row("c4", "p9", "/elsewhere"),
    ]);
    const paths = await service.pathsHeldBy("en", "pages", [
      "p1",
      "p2",
      "p3",
      "p1",
    ]);
    expect([...paths]).toEqual([
      ["p1", "/about"],
      ["p2", "/team"],
      ["p3", null],
    ]);
    expect(listEntries).toHaveBeenCalledTimes(1);
    expect(listEntries).toHaveBeenCalledWith(
      "claims",
      expect.objectContaining({
        where: {
          kind: { equals: "address" },
          holderCollection: { equals: "pages" },
          holderId: { in: ["p1", "p2", "p3"] },
          locale: { equals: "en" },
        },
        // Each holder's own address and, for the homepage, the root.
        pagination: { limit: 6, page: 1 },
      })
    );
  });

  it("are read in pages the store can answer whole, so every entry of a long batch gets its path", async () => {
    // A store that answers as the query service does: the ids asked, at
    // most the page size asked, and never more than it serves in one page.
    const rows = Array.from({ length: 150 }, (_, at) =>
      row(`c${String(at)}`, `p${String(at)}`, `/page-${String(at)}`)
    );
    const listEntries = vi.fn(
      async (
        _slug: string,
        query: {
          where: { holderId: { in?: string[]; equals?: string } };
          pagination: { limit: number };
        }
      ) => {
        const asked = query.where.holderId.in ?? [query.where.holderId.equals];
        const matched = rows.filter(found => asked.includes(found.holderId));
        return {
          data: matched.slice(0, Math.min(query.pagination.limit, 100)),
          pagination: { total: matched.length },
        };
      }
    );
    const service = contentAddressService({
      claims: {
        services: { ownCollections: { listEntries }, collections: {} },
        slug: "claims",
        dialect: "sqlite",
      } as unknown as Claims,
      defaultLocale: () => "en",
      collections: [],
      holders: ["pages"],
      entryHolders: async () => [],
      storesAddress: async () => false,
      startup: () => null,
    });
    const paths = await service.pathsHeldBy(
      "en",
      "pages",
      rows.map(found => found.holderId)
    );
    expect([...paths.values()].filter(path => path === null)).toEqual([]);
    expect(paths.get("p149")).toBe("/page-149");
    expect(listEntries).toHaveBeenCalledTimes(2);
  });

  it("answers one entry's path through the same read, by its id alone", async () => {
    const { service, listEntries } = holding([row("c1", "p1", "/about")]);
    expect(await service.pathHeldBy(undefined, "pages", "p1")).toBe("/about");
    expect(listEntries).toHaveBeenCalledWith(
      "claims",
      expect.objectContaining({
        where: {
          kind: { equals: "address" },
          holderCollection: { equals: "pages" },
          holderId: { equals: "p1" },
          locale: { equals: "en" },
        },
        pagination: { limit: 2, page: 1 },
      })
    );
  });

  it("answers the root for the homepage, whichever address the read returns first", async () => {
    const { service } = holding([
      row("c1", "p1", "/home"),
      row("c2", "p1", "/"),
      row("c3", "p2", "/about"),
    ]);
    const paths = await service.pathsHeldBy("en", "pages", ["p1", "p2"]);
    expect([...paths]).toEqual([
      ["p1", "/"],
      ["p2", "/about"],
    ]);
  });

  it("answers a former homepage's own address where the site's code serves /", async () => {
    const { service } = holding(
      [row("c1", "p1", "/home"), row("c2", "p1", "/")],
      true
    );
    const paths = await service.pathsHeldBy("en", "pages", ["p1"]);
    expect([...paths]).toEqual([["p1", "/home"]]);
  });

  it("reads nothing for a collection the site serves no addresses for", async () => {
    const { service, listEntries } = holding([row("c1", "p1", "/about")]);
    const paths = await service.pathsHeldBy("en", "notes", ["n1"]);
    expect([...paths]).toEqual([["n1", null]]);
    expect(listEntries).not.toHaveBeenCalled();
  });
});
