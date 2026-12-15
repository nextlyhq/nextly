/**
 * Plugin pages register after admin-meta loads — later than `useRouter`'s
 * one-time initial `resolveRoute`. A deep link / hard refresh to a plugin page
 * therefore 404'd until this hook emitted a `locationchange` so the router
 * re-resolves against the just-registered routes. Admin-meta also refetches
 * periodically, so these tests pin both halves of the emit: it fires when the
 * registered route set actually changes (added or removed), and stays quiet
 * when an unrelated branding field changed.
 */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearPluginPages,
  registerPluginPages,
} from "@admin/lib/plugins/plugin-route-registry";
import type { PluginMetadata } from "@admin/types/branding";

import { usePluginPageRegistration } from "./usePluginPageRegistration";

// The registry internals have their own tests; here we
// only care about the routing side-effect (the locationchange emit). The real
// `pluginPagePath` is kept, since the signature is built from the route it
// derives and normalization is part of what these tests cover.
vi.mock("@admin/lib/plugins/plugin-route-registry", async importActual => ({
  ...(await importActual<
    typeof import("@admin/lib/plugins/plugin-route-registry")
  >()),
  registerPluginPages: vi.fn(),
  clearPluginPages: vi.fn(),
}));
function locationChangeCount(
  spy: ReturnType<typeof vi.spyOn<typeof window, "dispatchEvent">>
): number {
  return spy.mock.calls.filter(
    ([event]) => event instanceof Event && event.type === "locationchange"
  ).length;
}

/** A fresh object each call, so rerenders get a new identity, same content. */
function pluginWithPage(path = "/reports"): PluginMetadata {
  return {
    name: "acme",
    collections: [],
    pages: [{ path, component: "@acme/x/admin#Reports" }],
  };
}

/** A plugin whose single page carries the given component/permission pair. */
function pluginWithPageFields(
  component: string,
  requiredPermission: string | string[]
): PluginMetadata {
  return {
    name: "acme",
    collections: [],
    pages: [{ path: "/reports", component, requiredPermission }],
  };
}

function renderWith(plugins: PluginMetadata[] | undefined) {
  return renderHook(
    ({ plugins: p }: { plugins: PluginMetadata[] | undefined }) =>
      usePluginPageRegistration(p, p !== undefined),
    { initialProps: { plugins } }
  );
}

describe("usePluginPageRegistration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("registers pages and emits locationchange so a deep link re-resolves", () => {
    const spy = vi.spyOn(window, "dispatchEvent");

    renderWith([pluginWithPage()]);

    expect(registerPluginPages).toHaveBeenCalledWith("acme", [
      {
        path: "/reports",
        component: "@acme/x/admin#Reports",
        requiredPermission: undefined,
        // Resolved at registration, where the plugin's slug is known. This
        // fixture declares no section and its plugin no placement, so the
        // page lights no rail entry.
        section: "none",
      },
    ]);
    expect(locationChangeCount(spy)).toBe(1);
    spy.mockRestore();
  });

  it("does not emit locationchange when no plugin contributes pages", () => {
    const spy = vi.spyOn(window, "dispatchEvent");

    renderWith([
      { name: "acme", collections: [], menu: [{ label: "X", to: "/x" }] },
    ]);

    expect(clearPluginPages).toHaveBeenCalled();
    expect(locationChangeCount(spy)).toBe(0);
    spy.mockRestore();
  });

  /**
   * A page's place decides the rail entry lit while it is open, so moving the
   * page, by its own section or its plugin's placement, must re-resolve the
   * open route as a new page would. A signature without the place stays the
   * same and leaves the old entry lit.
   */
  it("re-emits when a page's place changes, though its address does not", () => {
    const spy = vi.spyOn(window, "dispatchEvent");
    const placed = (placement: string): PluginMetadata => ({
      ...pluginWithPage(),
      placement,
    });
    const { rerender } = renderWith([placed("settings")]);
    expect(locationChangeCount(spy)).toBe(1);

    rerender({ plugins: [placed("settings")] });
    expect(locationChangeCount(spy)).toBe(1);

    rerender({ plugins: [placed("standalone")] });
    expect(locationChangeCount(spy)).toBe(2);
    spy.mockRestore();
  });

  it("does not re-emit when admin-meta changes but the plugin routes are identical", () => {
    const spy = vi.spyOn(window, "dispatchEvent");
    const { rerender } = renderWith([pluginWithPage()]);
    expect(locationChangeCount(spy)).toBe(1);

    // A periodic admin-meta refetch that changed some unrelated field hands
    // down a new array identity carrying the same pages: no re-resolution.
    rerender({ plugins: [pluginWithPage()] });

    expect(locationChangeCount(spy)).toBe(1);
    spy.mockRestore();
  });

  it("emits locationchange when a plugin's pages go away so the stale route stops resolving", () => {
    const spy = vi.spyOn(window, "dispatchEvent");
    const { rerender } = renderWith([pluginWithPage()]);
    expect(locationChangeCount(spy)).toBe(1);

    // The plugin is still present but no longer contributes pages.
    rerender({ plugins: [{ name: "acme", collections: [] }] });

    expect(locationChangeCount(spy)).toBe(2);
    spy.mockRestore();
  });

  it("treats slash-equivalent page paths as one route and stays quiet", () => {
    const spy = vi.spyOn(window, "dispatchEvent");
    const { rerender } = renderWith([pluginWithPage("/reports")]);
    expect(locationChangeCount(spy)).toBe(1);

    // The registry strips leading slashes, so this registers the same route.
    rerender({ plugins: [pluginWithPage("reports")] });

    expect(locationChangeCount(spy)).toBe(1);
    spy.mockRestore();
  });

  it("distinguishes routes whose component and permission share the delimiter", () => {
    const spy = vi.spyOn(window, "dispatchEvent");
    const { rerender } = renderWith([pluginWithPageFields("a:b", "c")]);
    expect(locationChangeCount(spy)).toBe(1);

    // A flat `component:permission` join would flatten both of these to the
    // same string; it is a real route change and must re-resolve.
    rerender({ plugins: [pluginWithPageFields("a", "b:c")] });

    expect(locationChangeCount(spy)).toBe(2);
    spy.mockRestore();
  });

  it("re-emits when a page's list of permissions changes, and not when it stays", () => {
    const spy = vi.spyOn(window, "dispatchEvent");
    const { rerender } = renderWith([
      pluginWithPageFields("@acme/x/admin#Reports", ["read-reports"]),
    ]);
    expect(registerPluginPages).toHaveBeenLastCalledWith("acme", [
      expect.objectContaining({ requiredPermission: ["read-reports"] }),
    ]);
    const before = locationChangeCount(spy);
    rerender({
      plugins: [
        pluginWithPageFields("@acme/x/admin#Reports", ["read-reports"]),
      ],
    });
    expect(locationChangeCount(spy)).toBe(before);
    rerender({
      plugins: [
        pluginWithPageFields("@acme/x/admin#Reports", [
          "read-reports",
          "manage-reports",
        ]),
      ],
    });
    expect(locationChangeCount(spy)).toBe(before + 1);
    spy.mockRestore();
  });

  it("emits locationchange when plugins go away entirely", () => {
    const spy = vi.spyOn(window, "dispatchEvent");
    const { rerender } = renderWith([pluginWithPage()]);
    expect(locationChangeCount(spy)).toBe(1);

    rerender({ plugins: undefined });

    expect(locationChangeCount(spy)).toBe(2);
    spy.mockRestore();
  });

  it("emits locationchange when a document view registers, and when it goes away", () => {
    // A document view is a route the resolver only finds once registered, so
    // a deep link to one 404s unless its arrival re-resolves the current path.
    const spy = vi.spyOn(window, "dispatchEvent");
    const withView: PluginMetadata = {
      name: "acme",
      collections: [],
      documentViews: [
        { slug: "pages", path: "builder", component: "@acme/x/admin#B" },
      ],
    };
    const { rerender } = renderWith([withView]);
    expect(locationChangeCount(spy)).toBe(1);

    rerender({ plugins: [{ ...withView }] });
    expect(locationChangeCount(spy)).toBe(1);

    rerender({ plugins: [{ name: "acme", collections: [] }] });
    expect(locationChangeCount(spy)).toBe(2);
    spy.mockRestore();
  });
});
