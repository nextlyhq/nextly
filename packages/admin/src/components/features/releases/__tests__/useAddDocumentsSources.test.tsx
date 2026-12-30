/**
 * The documents the Add documents picker lists: the scopes a reader may act
 * on (so a collection they may not publish or unpublish has no chip), what a
 * chip narrows the reads to, and which listed published documents hold
 * unpublished changes, asked of the listed rows alone.
 *
 * The admin's reads are stubbed at their clients, so what is asserted is the
 * reads the hook makes and what it makes of their answers.
 *
 * @module components/features/releases/__tests__/useAddDocumentsSources.test
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createTestQueryClient } from "@admin/__tests__/utils";

import { ALL_SCOPES, type ScopeChip } from "../add-documents";
import { useAddDocumentsSources } from "../useAddDocumentsSources";

const { state, find, getDocument, listSingles } = vi.hoisted(() => ({
  state: { granted: [] as string[] },
  find: vi.fn(),
  getDocument: vi.fn(),
  listSingles: vi.fn(),
}));

vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({
    can: (permission: string) => state.granted.includes(permission),
  }),
}));

vi.mock("@admin/hooks/queries/useCollections", () => ({
  useEveryNavCollection: () => ({
    data: [
      { name: "posts", labels: { plural: "Posts" }, status: true },
      { name: "pages", labels: { plural: "Pages" }, status: true },
      { name: "secrets", labels: { plural: "Secrets" }, status: true },
      // No lifecycle: a release cannot publish it, so it is never listed.
      { name: "tags", labels: { plural: "Tags" }, status: false },
    ],
    isPending: false,
    isError: false,
  }),
}));

vi.mock("@admin/services/singleApi", () => ({
  singleApi: {
    list: () => listSingles(),
    getDocument: (...args: unknown[]) => getDocument(...args),
  },
}));

vi.mock("@admin/services/entryApi", () => ({
  entryApi: { find: (...args: unknown[]) => find(...args) },
}));

/** A page of rows, as a collection's read answers it. */
const page = (items: Array<Record<string, unknown>>, hasNext = false) => ({
  items,
  meta: { hasNext },
});

/** Whether a read asked for the rows holding unpublished changes. */
const asksPending = (params: { where?: Record<string, unknown> }) =>
  params.where?._pendingChange === true;

beforeEach(() => {
  find.mockReset();
  getDocument.mockReset();
  listSingles.mockReset();
  listSingles.mockResolvedValue([
    { slug: "home", label: "Homepage", status: true },
  ]);
  state.granted = [
    "publish-posts",
    "unpublish-posts",
    "publish-pages",
    "publish-home",
  ];
  getDocument.mockResolvedValue({ id: "h1", status: "published" });
  find.mockImplementation(
    (slug: string, params: { where?: Record<string, unknown> }) => {
      if (slug === "posts") {
        if (asksPending(params) && params.where?.id) {
          // Of the listed rows, only p2 holds changes.
          return Promise.resolve(page([{ id: "p2" }]));
        }
        return Promise.resolve(
          page([
            { id: "p1", title: "Live and quiet", status: "published" },
            { id: "p2", title: "Live with edits", status: "published" },
            { id: "p3", title: "Not yet out", status: "draft" },
          ])
        );
      }
      if (slug === "pages") {
        if (asksPending(params)) return Promise.resolve(page([]));
        return Promise.resolve(
          page([{ id: "g1", title: "About", status: "published" }])
        );
      }
      return Promise.resolve(page([]));
    }
  );
});

function sources(scope: ScopeChip, pendingOnly = false) {
  const client = createTestQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(
    () => useAddDocumentsSources({ search: "", scope, pendingOnly }, true),
    { wrapper }
  );
}

/** The picker opened on every scope, over a cache the test can refresh or open it on again. */
function opened(client = createTestQueryClient()) {
  const picker = renderHook(
    () =>
      useAddDocumentsSources(
        { search: "", scope: ALL_SCOPES, pendingOnly: false },
        true
      ),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    }
  );
  return { ...picker, client };
}

/** The collections a read of rows went to, each once, leaving out the changes check. */
const listedFrom = () => [
  ...new Set(
    find.mock.calls
      .filter(([, params]) => !asksPending(params as never))
      .map(([slug]) => slug as string)
  ),
];

describe("the scopes the picker offers", () => {
  it("lists only scopes with a lifecycle that the reader may publish or unpublish", async () => {
    const { result } = sources(ALL_SCOPES);
    await waitFor(() => expect(result.current.isPending).toBe(false));
    expect(result.current.scopes.map(scope => scope.slug)).toEqual([
      "posts",
      "pages",
      "home",
    ]);
    // Secrets, which the reader may neither publish nor unpublish, is not read.
    expect(listedFrom().sort()).toEqual(["pages", "posts"]);
  });
});

describe("what a chip narrows the reads to", () => {
  it("reads only the chosen collection", async () => {
    const { result } = sources({ kind: "collection", slug: "pages" });
    await waitFor(() => expect(result.current.isPending).toBe(false));
    expect(listedFrom()).toEqual(["pages"]);
    expect(getDocument).not.toHaveBeenCalled();
    expect(result.current.documents.map(doc => doc.title)).toEqual(["About"]);
  });

  it("reads only the Singles under Singles", async () => {
    const { result } = sources({ kind: "singles" });
    await waitFor(() => expect(result.current.isPending).toBe(false));
    expect(find).not.toHaveBeenCalled();
    expect(result.current.documents.map(doc => doc.title)).toEqual([
      "Homepage",
    ]);
  });
});

describe("a collection or Single that could not be read", () => {
  // As a collection or Single whose table is not there yet is answered.
  const notMigrated = Object.assign(new Error("not migrated"), { status: 409 });
  const forbidden = Object.assign(new Error("forbidden"), { status: 403 });

  /** The reads as they answer, with those of `slugs` failing as `error`. */
  function failing(error: Error, ...slugs: string[]) {
    const listed = find.getMockImplementation()!;
    find.mockImplementation((slug: string, params: unknown) =>
      slugs.includes(slug) ? Promise.reject(error) : listed(slug, params)
    );
    if (slugs.includes("home")) {
      getDocument.mockRejectedValue(error);
    }
  }

  it.each([
    [
      "pages",
      "Pages",
      ["Live and quiet", "Live with edits", "Not yet out", "Homepage"],
    ],
    [
      "home",
      "Homepage",
      ["Live and quiet", "Live with edits", "Not yet out", "About"],
    ],
  ])("is named, and the rest are listed: %s", async (slug, label, titles) => {
    failing(notMigrated, slug);
    const { result } = sources(ALL_SCOPES);
    await waitFor(() => expect(result.current.isPending).toBe(false));
    expect(result.current.unread).toEqual([label]);
    expect(result.current.isError).toBe(false);
    expect(result.current.documents.map(doc => doc.title)).toEqual(titles);
  });

  it("is named where the reader may not read it: its chip already names it", async () => {
    failing(forbidden, "pages");
    const { result } = sources(ALL_SCOPES);
    await waitFor(() => expect(result.current.isPending).toBe(false));
    expect(result.current.scopes.map(scope => scope.label)).toContain("Pages");
    expect(result.current.unread).toEqual(["Pages"]);
    expect(result.current.isError).toBe(false);
  });

  it("is not named while its documents are still listed, as after a failed refresh", async () => {
    const { result, client } = opened();
    await waitFor(() => expect(result.current.isPending).toBe(false));
    const titles = result.current.documents.map(doc => doc.title);
    expect(titles).toContain("About");

    failing(notMigrated, "posts", "pages", "home");
    listSingles.mockRejectedValue(new Error("out of reach"));
    const pages = ["release-picker", "collection", "pages"];
    await act(async () => {
      await client.refetchQueries({ queryKey: ["release-picker"] });
      // The answers reach the picker on the next turn, not with the promise.
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    // The control: the refresh ran, and failed.
    expect(
      client.getQueryCache().find({ queryKey: pages, exact: false })?.state
        .status
    ).toBe("error");
    expect(result.current.documents.map(doc => doc.title)).toEqual(titles);
    expect(result.current.unread).toEqual([]);
    expect(result.current.isError).toBe(false);
  });

  it("is named and lists nothing once a refresh is refused, whatever was read before", async () => {
    const { result, client } = opened();
    await waitFor(() => expect(result.current.isPending).toBe(false));
    expect(result.current.documents.map(doc => doc.title)).toContain("About");

    failing(forbidden, "pages", "home");
    await act(async () => {
      await client.refetchQueries({ queryKey: ["release-picker"] });
      // The answers reach the picker on the next turn, not with the promise.
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(result.current.documents.map(doc => doc.title)).toEqual([
      "Live and quiet",
      "Live with edits",
      "Not yet out",
    ]);
    expect(result.current.unread).toEqual(["Pages", "Homepage"]);
    expect(result.current.changesUnknown).toBe(false);
  });

  it.each([
    ["failed", notMigrated],
    ["refused", forbidden],
  ])("fails the list where every read in scope %s", async (_, error) => {
    failing(error, "posts", "pages", "home");
    const { result } = sources(ALL_SCOPES);
    await waitFor(() => expect(result.current.isPending).toBe(false));
    expect(result.current.isError).toBe(true);
  });

  it("is none where every read answered", async () => {
    const { result } = sources(ALL_SCOPES);
    await waitFor(() => expect(result.current.isPending).toBe(false));
    expect(result.current.unread).toEqual([]);
    expect(result.current.isError).toBe(false);
  });
});

describe("a collection the site lists and does not serve", () => {
  const notFound = Object.assign(new Error("Not found."), { status: 404 });

  /** The picker opened on every scope, with a way to choose a chip and to search. */
  function picker(missing: string) {
    const listed = find.getMockImplementation()!;
    find.mockImplementation((slug: string, params: unknown) =>
      slug === missing ? Promise.reject(notFound) : listed(slug, params)
    );
    if (missing === "home") getDocument.mockRejectedValue(notFound);
    const client = createTestQueryClient();
    return renderHook(
      ({ scope, search }: { scope: ScopeChip; search: string }) =>
        useAddDocumentsSources({ search, scope, pendingOnly: false }, true),
      {
        initialProps: { scope: ALL_SCOPES, search: "" },
        wrapper: ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      }
    );
  }

  it.each([
    ["a collection", "pages", ["posts", "home"]],
    ["a Single", "home", ["posts", "pages"]],
  ])("is neither offered nor named: %s", async (_, missing, slugs) => {
    const { result } = picker(missing);
    await waitFor(() => expect(result.current.isPending).toBe(false));
    expect(result.current.scopes.map(scope => scope.slug)).toEqual(slugs);
    expect(result.current.unread).toEqual([]);
    expect(result.current.isError).toBe(false);
    expect(result.current.documents.length).toBeGreaterThan(0);
  });

  it("stays left out while a search or a chip narrows the list, and is not read again", async () => {
    const { result, rerender } = picker("pages");
    await waitFor(() => expect(result.current.isPending).toBe(false));
    find.mockClear();
    act(() =>
      rerender({ scope: { kind: "collection", slug: "posts" }, search: "x" })
    );
    await waitFor(() => expect(result.current.isPending).toBe(false));
    act(() => rerender({ scope: ALL_SCOPES, search: "y" }));
    await waitFor(() => expect(result.current.isPending).toBe(false));
    expect(listedFrom()).toEqual(["posts"]);
    expect(result.current.scopes.map(scope => scope.slug)).toEqual([
      "posts",
      "home",
    ]);
  });

  it("gives the list back to every scope where it was the chosen chip", async () => {
    const { result, rerender } = picker("pages");
    act(() =>
      rerender({ scope: { kind: "collection", slug: "pages" }, search: "" })
    );
    await waitFor(() => expect(result.current.isPending).toBe(false));
    await waitFor(() => expect(result.current.scope).toEqual(ALL_SCOPES));
    await waitFor(() =>
      expect(result.current.documents.map(doc => doc.title)).toEqual([
        "Live and quiet",
        "Live with edits",
        "Not yet out",
        "Homepage",
      ])
    );
  });

  it("is asked again the next time the picker opens, even where it had answered before", async () => {
    const first = opened();
    await waitFor(() => expect(first.result.current.isPending).toBe(false));
    const listed = find.getMockImplementation()!;
    find.mockImplementation((slug: string, params: unknown) =>
      slug === "pages" ? Promise.reject(notFound) : listed(slug, params)
    );
    await act(async () => {
      await first.client.refetchQueries({ queryKey: ["release-picker"] });
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(first.result.current.scopes.map(scope => scope.slug)).toEqual([
      "posts",
      "home",
    ]);
    first.unmount();

    find.mockImplementation(listed);
    const { result } = opened(first.client);
    await waitFor(() =>
      expect(result.current.documents.map(doc => doc.title)).toContain("About")
    );
    expect(result.current.scopes.map(scope => scope.slug)).toEqual([
      "posts",
      "pages",
      "home",
    ]);
  });
});

describe("which listed documents hold unpublished changes", () => {
  it("asks of the listed rows alone, and marks those it names", async () => {
    const { result } = sources({ kind: "collection", slug: "posts" });
    await waitFor(() =>
      expect(
        result.current.documents.find(doc => doc.entryId === "p2")
          ?.pendingChange
      ).toBe(true)
    );
    const check = find.mock.calls.find(([, params]) =>
      asksPending(params as never)
    );
    expect(check?.[1]).toMatchObject({
      where: { _pendingChange: true, id: { in: ["p1", "p2", "p3"] } },
      select: { id: true },
    });
    const byId = Object.fromEntries(
      result.current.documents.map(doc => [doc.entryId, doc.pendingChange])
    );
    expect(byId).toEqual({ p1: false, p2: true, p3: false });
  });

  it("knows nothing of a row's changes until its check answers", async () => {
    let answer: (value: unknown) => void = () => undefined;
    const held = new Promise(resolve => {
      answer = resolve;
    });
    const listed = find.getMockImplementation()!;
    find.mockImplementation(
      (slug: string, params: { where?: Record<string, unknown> }) =>
        asksPending(params) ? held : listed(slug, params)
    );
    const { result } = sources({ kind: "collection", slug: "posts" });
    await waitFor(() => expect(result.current.documents).toHaveLength(3));
    expect(result.current.isPending).toBe(false);
    expect(result.current.documents.map(doc => doc.pendingChange)).toEqual([
      null,
      null,
      null,
    ]);

    answer(page([{ id: "p1" }]));
    await waitFor(() =>
      expect(result.current.documents[0]?.pendingChange).toBe(true)
    );
    expect(result.current.changesUnknown).toBe(false);
  });

  it("says its check failed, and leaves the rows' changes unknown, without failing the list", async () => {
    const listed = find.getMockImplementation()!;
    find.mockImplementation(
      (slug: string, params: { where?: Record<string, unknown> }) =>
        asksPending(params)
          ? Promise.reject(new Error("check failed"))
          : listed(slug, params)
    );
    const { result } = sources({ kind: "collection", slug: "posts" });
    await waitFor(() => expect(result.current.changesUnknown).toBe(true));
    expect(result.current.isError).toBe(false);
    expect(result.current.documents.map(doc => doc.pendingChange)).toEqual([
      null,
      null,
      null,
    ]);
  });

  it("makes no second read with Has unpublished changes on: every row listed holds some", async () => {
    const { result } = sources({ kind: "collection", slug: "posts" }, true);
    await waitFor(() => expect(result.current.isPending).toBe(false));
    expect(find).toHaveBeenCalledTimes(1);
    expect(
      result.current.documents.every(doc => doc.pendingChange === true)
    ).toBe(true);
  });

  it("says nothing of a Single's changes, which its read does not carry", async () => {
    const { result } = sources({ kind: "singles" });
    await waitFor(() => expect(result.current.isPending).toBe(false));
    expect(result.current.documents[0]?.pendingChange).toBeUndefined();
  });
});
