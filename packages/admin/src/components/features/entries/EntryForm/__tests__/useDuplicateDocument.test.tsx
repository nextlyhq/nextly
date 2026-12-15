/**
 * Duplicate on a saved entry: offered only to someone who may create entries
 * of its collection, as the route's own gate asks; it asks the server for
 * its copy as a draft (the server clears the slug and marks the title), and
 * opens the copy where a click on it opens it. A refused copy says why.
 */
import { act, renderHook } from "@testing-library/react";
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
vi.mock("@admin/services/entryApi", () => ({ entryApi: { duplicate } }));
vi.mock("@admin/lib/navigation", () => ({ navigateTo: navigate }));
vi.mock("@admin/lib/navigation/useDocumentAddress", () => ({
  useDocumentAddress: () => (document: { slug: string; id: string }) =>
    `/admin/opened/${document.slug}/${document.id}`,
}));
vi.mock("@admin/components/ui", () => ({ toast }));

import { useDuplicateDocument } from "../useDuplicateDocument";

const PAGES = { name: "pages", status: true };

beforeEach(() => {
  vi.clearAllMocks();
  can.mockImplementation(() => true);
  duplicate.mockResolvedValue({ id: "copy-1" });
});

describe("useDuplicateDocument", () => {
  it("is offered to someone who may create entries of the collection", () => {
    const { result } = renderHook(() => useDuplicateDocument(PAGES, "p1"));
    expect(result.current.onDuplicate).toBeTypeOf("function");
    expect(can).toHaveBeenCalledWith("create-pages");
  });

  it("is not offered without create, nor before the entry is saved", () => {
    can.mockImplementation(permission => permission !== "create-pages");
    expect(
      renderHook(() => useDuplicateDocument(PAGES, "p1")).result.current
    ).toEqual({});
    can.mockImplementation(() => true);
    expect(
      renderHook(() => useDuplicateDocument(PAGES, "")).result.current
    ).toEqual({});
  });

  it("asks the server for a draft copy, opens it where it opens, and answers with it", async () => {
    const { result } = renderHook(() => useDuplicateDocument(PAGES, "p1"));
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.onDuplicate?.();
    });
    expect(navigate).toHaveBeenCalledWith("/admin/opened/pages/copy-1");
    expect(duplicate).toHaveBeenCalledWith("pages", "p1", { status: "draft" });
    expect(outcome).toEqual({ ok: true, item: { id: "copy-1" } });
  });

  it("sends no status for a collection without a lifecycle", async () => {
    const { result } = renderHook(() =>
      useDuplicateDocument({ name: "notes" }, "n1")
    );
    await act(async () => {
      await result.current.onDuplicate?.();
    });
    expect(duplicate).toHaveBeenCalledWith("notes", "n1", undefined);
  });

  it("says why a refused copy wasn't made, opens nothing, and answers that it failed", async () => {
    duplicate.mockRejectedValue(new Error("You can't create pages."));
    const { result } = renderHook(() => useDuplicateDocument(PAGES, "p1"));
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
});
