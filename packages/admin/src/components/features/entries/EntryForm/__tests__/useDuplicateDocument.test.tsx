/**
 * Duplicate on a saved entry: offered only to someone who may create entries
 * of its collection, as the route's own gate asks; it asks the server for
 * its copy as a draft (the server clears the slug and marks the title), and
 * opens the copy where a click on it opens it. A refused copy says why.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { can, duplicate, navigate, toast } = vi.hoisted(() => ({
  can: vi.fn((_permission: string) => true),
  duplicate: vi.fn(),
  navigate: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@admin/hooks/useCan", () => ({
  useCan: (permission: string) => can(permission),
}));
vi.mock("@admin/services/entryApi", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/services/entryApi")>()),
  entryApi: { duplicate },
}));
vi.mock("@admin/lib/navigation", () => ({ navigateTo: navigate }));
vi.mock("@admin/lib/navigation/useDocumentAddress", () => ({
  useDocumentAddress: () => (document: { slug: string; id: string }) =>
    `/admin/opened/${document.slug}/${document.id}`,
}));
vi.mock("@admin/components/ui", () => ({ toast }));

import { parseApiError } from "@admin/lib/api/parseApiError";

import { useDuplicateDocument } from "../useDuplicateDocument";

const PAGES = { name: "pages", status: true };

/** The admin's query cache, watched for what a copy makes stale. */
let queryClient: QueryClient;
function withCache({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  queryClient = new QueryClient();
  can.mockImplementation(() => true);
  duplicate.mockResolvedValue({ id: "copy-1" });
});

describe("useDuplicateDocument", () => {
  it("is offered to someone who may create entries of the collection", () => {
    const { result } = renderHook(() => useDuplicateDocument(PAGES, "p1"), {
      wrapper: withCache,
    });
    expect(result.current.onDuplicate).toBeTypeOf("function");
    expect(can).toHaveBeenCalledWith("create-pages");
  });

  it("is not offered without create, nor before the entry is saved", () => {
    can.mockImplementation(permission => permission !== "create-pages");
    expect(
      renderHook(() => useDuplicateDocument(PAGES, "p1"), {
        wrapper: withCache,
      }).result.current
    ).toEqual({});
    can.mockImplementation(() => true);
    expect(
      renderHook(() => useDuplicateDocument(PAGES, ""), { wrapper: withCache })
        .result.current
    ).toEqual({});
  });

  it("asks the server for a draft copy, opens it where it opens, and answers with it", async () => {
    const { result } = renderHook(() => useDuplicateDocument(PAGES, "p1"), {
      wrapper: withCache,
    });
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.onDuplicate?.();
    });
    expect(navigate).toHaveBeenCalledWith("/admin/opened/pages/copy-1");
    expect(duplicate).toHaveBeenCalledWith("pages", "p1", { status: "draft" });
    expect(outcome).toEqual({ ok: true, item: { id: "copy-1" } });
  });

  it("makes the collection's lists and counts stale, so the list shows the copy", async () => {
    const stale = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(() => useDuplicateDocument(PAGES, "p1"), {
      wrapper: withCache,
    });
    await act(async () => {
      await result.current.onDuplicate?.();
    });
    const keys = stale.mock.calls.map(([filters]) => filters?.queryKey);
    expect(keys).toContainEqual(["entries", "list", "pages"]);
    expect(keys).toContainEqual(["dashboard"]);
  });

  it("sends no status for a collection without a lifecycle", async () => {
    const { result } = renderHook(
      () => useDuplicateDocument({ name: "notes" }, "n1"),
      { wrapper: withCache }
    );
    await act(async () => {
      await result.current.onDuplicate?.();
    });
    expect(duplicate).toHaveBeenCalledWith("notes", "n1", undefined);
  });

  it("says why a refused copy wasn't made, opens nothing, and answers that it failed", async () => {
    duplicate.mockRejectedValue(new Error("You can't create pages."));
    const { result } = renderHook(() => useDuplicateDocument(PAGES, "p1"), {
      wrapper: withCache,
    });
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.onDuplicate?.();
    });
    expect(toast.error).toHaveBeenCalledWith("Couldn't duplicate", {
      description: "You can't create pages.",
    });
    expect(navigate).not.toHaveBeenCalled();
    expect(outcome).toEqual({
      ok: false,
      reason: "failed",
      message: "You can't create pages.",
      reported: true,
    });
  });

  it("says which field refused a copy, not only that validation failed", async () => {
    const reason =
      'The collection "events" already has a template named "Event page (Copy)". Give this one another name.';
    duplicate.mockRejectedValue(
      parseApiError(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Validation failed.",
            data: {
              errors: [
                { path: "title", code: "TEMPLATE_NAME_TAKEN", message: reason },
              ],
            },
          },
        },
        400
      )
    );
    const { result } = renderHook(() => useDuplicateDocument(PAGES, "p1"), {
      wrapper: withCache,
    });
    await act(async () => {
      await result.current.onDuplicate?.();
    });
    expect(toast.error).toHaveBeenCalledWith("Couldn't duplicate", {
      description: reason,
    });
  });
});
