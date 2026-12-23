// @vitest-environment jsdom
/**
 * The API keys page's way into the Activity log: each key's row offers its
 * own activity to a reader who may open the log, and to no one else.
 *
 * @module pages/dashboard/settings/api-keys/index.test
 */
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen } from "@admin/__tests__/utils";
import type { ApiKeyMeta } from "@admin/services/apiKeyApi";

const KEY: ApiKeyMeta = {
  id: "abcdefgh123456",
  name: "Till sync",
  description: null,
  keyPrefix: "nx_live_abcdef",
  tokenType: "read-only",
  role: null,
  owner: null,
  expiresAt: null,
  lastUsedAt: null,
  isActive: true,
  forAgent: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

// The grants the reader holds, set per case; the list itself is a fixture.
const { access, navigateTo } = vi.hoisted(() => ({
  access: { held: [] as string[] },
  navigateTo: vi.fn(),
}));
vi.mock("@admin/hooks/useCurrentUserPermissions", async importOriginal => {
  const actual =
    await importOriginal<
      typeof import("@admin/hooks/useCurrentUserPermissions")
    >();
  return {
    ...actual,
    useCurrentUserPermissions: () => ({
      ...actual.useCurrentUserPermissions(),
      hasPermission: (slug: string) => access.held.includes(slug),
    }),
  };
});
vi.mock("@admin/hooks/queries/useApiKeys", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/queries/useApiKeys")>()),
  useApiKeys: () => ({
    data: { data: [KEY] },
    isLoading: false,
    isError: false,
    error: null,
  }),
}));
vi.mock("@admin/lib/navigation", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/lib/navigation")>()),
  navigateTo,
}));

import ApiKeysPage from ".";

beforeEach(() => {
  access.held = [];
  navigateTo.mockClear();
});

/** Opens the key's row menu, answering the items it offers. */
async function rowMenuItems(): Promise<string[]> {
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  await user.click(
    screen.getAllByRole("button", { name: /actions/i })[0] as HTMLElement
  );
  return (await screen.findAllByRole("menuitem")).map(
    item => item.textContent ?? ""
  );
}

describe("the API keys page's way into the Activity log", () => {
  it("offers a holder of “View activity log” each key's activity, filtered to that key", async () => {
    access.held = ["read-api-keys", "update-api-keys", "read-activity-log"];
    render(<ApiKeysPage />);
    expect(await rowMenuItems()).toContain("Activity of Till sync");
    const item = screen.getByRole("menuitem", {
      name: "Activity of Till sync",
    });
    expect(item).toHaveAttribute(
      "href",
      `/admin/settings/activity-log?who=key%3A${KEY.id}`
    );
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.click(item);
    expect(navigateTo).toHaveBeenCalledWith(
      `/admin/settings/activity-log?who=key%3A${KEY.id}`
    );
  });

  it("offers it to no one without the grant, the key's other actions unchanged", async () => {
    access.held = ["read-api-keys", "update-api-keys"];
    render(<ApiKeysPage />);
    const items = await rowMenuItems();
    // The positive control: the menu opened with the key's other action.
    expect(items).toContain("Edit");
    expect(items.some(item => item.startsWith("Activity"))).toBe(false);
  });
});
