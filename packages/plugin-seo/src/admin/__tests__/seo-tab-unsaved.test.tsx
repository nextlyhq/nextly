// @vitest-environment jsdom
/**
 * What the SEO tab reads in place of the form's value: what it is told
 * where it is drawn elsewhere, else, in the page editor's Details, the
 * blocks the canvas holds and the form does not yet.
 */
import "./dom-setup";

import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const view = vi.hoisted(() => ({
  unsaved: null as { path: string; value: unknown } | null,
}));

vi.mock("@nextlyhq/plugin-sdk/admin", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/plugin-sdk/admin")>()),
  useDocumentViewUnsaved: () => view.unsaved,
}));

const { useUnsavedOf } = await import("../SeoTab");

afterEach(() => {
  view.unsaved = null;
});

describe("the SEO tab's unsaved value", () => {
  it("reads the canvas's blocks in the page editor's Details", () => {
    view.unsaved = { path: "content", value: { nodes: ["on the canvas"] } };
    const { result } = renderHook(() => useUnsavedOf({}));
    expect(result.current).toEqual(view.unsaved);
  });

  it("prefers what it is told where it is drawn elsewhere", () => {
    view.unsaved = { path: "content", value: "from the view" };
    const told = { path: "content", value: "told" };
    const { result } = renderHook(() => useUnsavedOf({ unsaved: told }));
    expect(result.current).toBe(told);
  });

  it("reads nothing on the edit page, where the form holds it all", () => {
    const { result } = renderHook(() => useUnsavedOf({}));
    expect(result.current).toBeUndefined();
  });
});
