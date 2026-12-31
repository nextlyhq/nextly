/**
 * The save hook's part while the start-up pass runs: it takes the page's
 * lock so the two take turns, and it finds the pages in a paginated list's
 * way by the addresses they are served at, across every batch of pages.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { HOME_ROOT_HELD_ON_SAVE } from "../home-page/words";

import {
  claimAddress,
  lockHolder,
  reconcileHolder,
  type Claims,
  type Tx,
} from "./claim-store";
import {
  registerPageAddressClaims,
  type PageClaimsDeps,
} from "./page-claims-hook";

vi.mock("./claim-store", () => ({
  claimAddress: vi.fn(async () => undefined),
  lockHolder: vi.fn(async () => undefined),
  reconcileHolder: vi.fn(async () => true),
  releaseClaims: vi.fn(async () => undefined),
  // No page here is the homepage: none holds the root in any language.
  rootLocalesHeld: vi.fn(async () => []),
  rootLocalesOf: vi.fn((rows: { locale: string }[]) =>
    rows.map(row => row.locale)
  ),
  sharePending: vi.fn(),
}));

const TX = {} as Tx;

/** A page document holding one list split into pages. */
const PAGINATED = {
  formatVersion: 1,
  kind: "page",
  nodes: [
    {
      id: "list",
      type: "core/collection-loop",
      version: 1,
      props: { collection: "pages", limit: 10, paginate: true },
      slots: { children: [], empty: [] },
    },
  ],
};

/** The hook as registered with `deps`, ready to be handed a write. */
function hookWith(
  deps: Partial<PageClaimsDeps>
): (write: Record<string, unknown>) => Promise<void> {
  let handler: ((write: never) => Promise<void>) | undefined;
  registerPageAddressClaims(
    { onInTransaction: (_slug, registered) => void (handler = registered) },
    {
      pages: "pages",
      claims: {} as Claims,
      locales: () => ["en"],
      readPage: async () => null,
      backfillDone: () => false,
      publishedPages: async function* () {
        yield* [];
      },
      ...deps,
    }
  );
  return write =>
    (handler ?? (async () => undefined))({
      operation: "update",
      transaction: TX,
      ...write,
    } as never);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("registerPageAddressClaims while the start-up pass runs", () => {
  it("claims a page in a list's way by the address it is served at, in a later batch", async () => {
    const save = hookWith({
      pathTemplate: "/{slug}/{title}",
      async *publishedPages(tx) {
        // Walked on the save's own transaction: one holding the pool's last
        // connection never gets a second.
        if (tx !== TX) throw new Error("pages walked off the save");
        // Its slug starts with the list's, but it is served at
        // /news/page/2/old, outside the list's later pages.
        yield [
          { id: "x", slug: "news/page/2", title: "old", status: "published" },
        ];
        // Its slug does not, but it is served at /news/latest/page/2.
        yield [
          {
            id: "b",
            slug: "news/latest/page",
            title: "2",
            status: "published",
          },
        ];
      },
    });
    await save({
      id: "list-page",
      data: {
        slug: "news",
        title: "latest",
        status: "published",
        content: PAGINATED,
      },
    });
    expect(vi.mocked(claimAddress).mock.calls.map(call => call[2])).toEqual([
      expect.objectContaining({
        address: { locale: "en", segments: ["news", "latest", "page", "2"] },
        holder: { collection: "pages", id: "b" },
      }),
    ]);
  });

  it("takes the page's lock before it reconciles, and none once the pass is done", async () => {
    const data = { slug: "about", status: "published", content: PAGINATED };
    await hookWith({})({ id: "p", data });
    expect(vi.mocked(lockHolder).mock.calls[0]?.[2]).toEqual({
      collection: "pages",
      id: "p",
    });
    expect(vi.mocked(lockHolder).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(reconcileHolder).mock.invocationCallOrder[0] ?? 0
    );

    vi.clearAllMocks();
    const walked = vi.fn();
    await hookWith({
      backfillDone: () => true,
      async *publishedPages() {
        walked();
        yield* [];
      },
    })({ id: "p", data });
    expect(lockHolder).not.toHaveBeenCalled();
    expect(walked).not.toHaveBeenCalled();
    expect(reconcileHolder).toHaveBeenCalledTimes(1);
  });
});

describe("registerPageAddressClaims and the homepage's address record", () => {
  const home = { slug: "home", title: "Home", status: "published" };

  /** Reconcile handing the desired claims the root `held` in each language. */
  function holdingRoots(held: string[]) {
    vi.mocked(reconcileHolder).mockImplementationOnce(
      async (_claims, _tx, _holder, desired) => {
        if (typeof desired === "function") {
          desired(held.map(locale => ({ locale })) as never);
        }
        return true;
      }
    );
  }

  it("tells it what the homepage holds once a save gives it a language's root", async () => {
    const recheck = vi.fn(async () => true);
    const save = hookWith({
      backfillDone: () => true,
      locales: () => ["en", "de"],
      recheck,
    });
    holdingRoots(["en"]);
    await save({ id: "h", data: home });
    expect(recheck).toHaveBeenCalledWith(TX, ["h"]);
  });

  it("tells it nothing where the homepage holds every root, or a page holds none", async () => {
    const recheck = vi.fn(async () => true);
    const save = hookWith({
      backfillDone: () => true,
      locales: () => ["en", "de"],
      recheck,
    });
    holdingRoots(["en", "de"]);
    await save({ id: "h", data: home });
    holdingRoots([]);
    await save({ id: "p", data: { ...home, slug: "about" } });
    expect(recheck).not.toHaveBeenCalled();
  });

  it("refuses the save where the record refuses the root", async () => {
    const save = hookWith({
      backfillDone: () => true,
      locales: () => ["en", "de"],
      recheck: vi.fn(async () => false),
    });
    holdingRoots(["en"]);
    await expect(save({ id: "h", data: home })).rejects.toThrow(
      HOME_ROOT_HELD_ON_SAVE
    );
  });
});
