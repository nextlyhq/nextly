/**
 * A plugin's page declared to be drawn on its own (`frame: "solo"`) is routed
 * so, signed in and asking its permission, while its plugin's other pages keep
 * the admin's frame. And a page whose declaration changes is resolved again,
 * so the open page takes the frame or loses it.
 */
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { usePluginPageRegistration } from "@admin/hooks/usePluginPageRegistration";
import {
  clearPluginPages,
  setPluginPagesKnown,
} from "@admin/lib/plugins/plugin-route-registry";
import { resolveRoute } from "@admin/lib/routing";
import type { PluginMetadata } from "@admin/types/branding";

const ASK = "/admin/plugins/acme/ask";

const acme = (frame?: "solo"): PluginMetadata => ({
  name: "acme",
  collections: [],
  pages: [
    {
      path: "ask",
      component: "@acme/x/admin#Ask",
      requiredPermission: "use-acme",
      ...(frame === undefined ? {} : { frame }),
    },
    { path: "list", component: "@acme/x/admin#List" },
  ],
});

afterEach(() => {
  clearPluginPages();
  setPluginPagesKnown(false);
});

describe("a plugin page drawn on its own", () => {
  it("is routed outside the admin's frame, still private and guarded, its sibling inside", () => {
    renderHook(() => usePluginPageRegistration([acme("solo")], true));
    expect(resolveRoute(ASK, "")).toMatchObject({
      frame: "solo",
      routeType: "private",
      requiredPermission: "use-acme",
    });
    expect(resolveRoute("/admin/plugins/acme/list", "").frame).toBeUndefined();
  });

  it("is resolved again when the plugin starts or stops declaring it", () => {
    const { rerender } = renderHook(
      ({ plugins }: { plugins: PluginMetadata[] }) =>
        usePluginPageRegistration(plugins, true),
      { initialProps: { plugins: [acme()] } }
    );
    expect(resolveRoute(ASK, "").frame).toBeUndefined();

    const moved = vi.fn();
    window.addEventListener("locationchange", moved);
    try {
      rerender({ plugins: [acme("solo")] });
      expect(resolveRoute(ASK, "").frame).toBe("solo");
      expect(moved).toHaveBeenCalledTimes(1);
      // The control: the same declaration again moves nothing.
      rerender({ plugins: [acme("solo")] });
      expect(moved).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener("locationchange", moved);
    }
  });
});
