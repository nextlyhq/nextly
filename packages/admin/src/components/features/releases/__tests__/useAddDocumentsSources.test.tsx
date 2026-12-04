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
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createTestQueryClient } from "@admin/__tests__/utils";

import { ALL_SCOPES, type ScopeChip } from "../add-documents";
import { useAddDocumentsSources } from "../useAddDocumentsSources";

const { state, find, getDocument } = vi.hoisted(() => ({
  state: { granted: [] as string[] },
  find: vi.fn(),
  getDocument: vi.fn(),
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
    list: () =>
      Promise.resolve([{ slug: "home", label: "Homepage", status: true }]),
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
