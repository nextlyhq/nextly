/**
 * The general settings form validates what it holds before it saves. The
 * page draws only the locale choices; the stored site and logo addresses and
 * the admin email ride along in the form, and a save that carries one the
 * schema refuses sends nothing.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { stored, mutate } = vi.hoisted(() => ({
  // Replaced per case, before the page renders: the same object on every
  // render, as a query cache returns it.
  stored: { current: {} as Record<string, string> },
  mutate: vi.fn(),
}));

vi.mock("@admin/context/providers/BrandingProvider", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/context/providers/BrandingProvider")
  >()),
  useBranding: () => ({ contributions: undefined }),
}));
vi.mock("@admin/hooks/queries/useGeneralSettings", () => ({
  useGeneralSettings: () => ({ data: stored.current, isLoading: false }),
  useUpdateGeneralSettings: () => ({ mutate, isPending: false }),
}));
vi.mock("@admin/hooks/queries/useUsageData", () => ({
  useUsageData: () => ({
    data: { enabled: true, lockedBy: null, changedAt: null, via: null },
    isPending: false,
    isError: false,
  }),
  useUpdateUsageData: () => ({
    mutate: vi.fn(),
    isPending: false,
    variables: undefined,
  }),
}));
vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({ hasPermission: () => true }),
}));
vi.mock("@admin/hooks/useDashboardUser", () => ({
  useDashboardUser: () => ({
    user: { id: "11111111-1111-4111-8111-111111111111" },
  }),
}));
vi.mock("@admin/components/ui", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import SettingsGeneralPage from ".";

const locale = { timezone: "UTC", dateFormat: "MM/DD/YYYY", timeFormat: "12h" };

beforeEach(() => {
  mutate.mockReset();
});

function save() {
  render(<SettingsGeneralPage />);
  fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
}

describe("saving general settings", () => {
  it("saves settings whose stored addresses are valid", async () => {
    stored.current = {
      ...locale,
      siteUrl: "https://example.com",
      adminEmail: "admin@example.com",
    };
    save();

    await vi.waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
    expect(mutate.mock.calls[0]?.[0]).toMatchObject({
      siteUrl: "https://example.com",
      adminEmail: "admin@example.com",
    });
  });

  it("sends nothing while the stored site address is not an http(s) one", async () => {
    stored.current = { ...locale, siteUrl: "ftp://example.com" };
    save();

    // Give a save every chance to happen.
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(mutate).not.toHaveBeenCalled();
  });
});
