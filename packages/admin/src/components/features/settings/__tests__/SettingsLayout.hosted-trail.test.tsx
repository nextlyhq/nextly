/**
 * The trail of a page a plugin hosts in Settings leads its Settings step to
 * where the rail's Settings entry lands this reader: a reader whose only
 * grant is the hosted page's permission is led to a page they can open, never
 * to General settings, which would turn them away. The narrow bar's way back
 * is that same step.
 */
import { screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "@admin/__tests__/utils";
import type { AdminBranding } from "@admin/types/branding";

let granted: readonly string[] = [];

vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({
    hasPermission: (slug: string) => granted.includes(slug),
  }),
}));
vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: (): AdminBranding => ({
    plugins: [
      {
        name: "@acme/ai",
        collections: [],
        settingsGroups: [{ id: "ai", label: "AI", after: "people" }],
        settingsPages: [
          {
            group: "ai",
            path: "models",
            label: "Models",
            component: "@acme/ai/admin#Models",
            requiredPermission: "manage-ai",
          },
        ],
      },
    ],
  }),
}));

import { HostedSettingsTrail } from "../SettingsLayout";

afterEach(() => {
  granted = [];
});

/** Where the trail's Settings step leads. */
function settingsHref(): string | null {
  const trail = screen.getByRole("navigation", { name: "Breadcrumb" });
  return within(trail)
    .getByRole("link", { name: "Settings" })
    .getAttribute("href");
}

describe("a hosted page's trail", () => {
  it("leads a reader holding only the hosted page's permission to a page they can open", () => {
    granted = ["manage-ai"];
    renderWithProviders(<HostedSettingsTrail group="AI" label="Models" />);

    expect(settingsHref()).toBe("/admin/settings/ai/models");
  });

  it("leads a reader who may read settings to General, as the rail does", () => {
    granted = ["manage-ai", "read-settings"];
    renderWithProviders(<HostedSettingsTrail group="AI" label="Models" />);

    expect(settingsHref()).toBe("/admin/settings");
  });
});
