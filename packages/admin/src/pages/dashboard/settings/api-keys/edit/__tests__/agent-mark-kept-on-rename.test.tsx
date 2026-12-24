// @vitest-environment jsdom
/**
 * The edit page sends a key's agent mark only when this admin moved the
 * switch. The property that separates a correct page from a plausible broken
 * one: the page's cache can bring another admin's change to the mark while
 * this form holds an unsaved rename, and the form keeps the switch as it
 * loaded it then. A page that compares the switch with the refreshed cache
 * would send that stale value with the rename and undo the other admin's
 * change; a page that sends only what this admin moved sends no mark.
 */
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen, waitFor } from "@admin/__tests__/utils";
import type { ApiKeyMeta } from "@admin/services/apiKeyApi";

const KEY_ID = "3f2a1c90-6b7d-4e8f-9a01-23456789abcd";

const { cache, mutate, navigateTo } = vi.hoisted(() => ({
  cache: { key: null as ApiKeyMeta | null },
  mutate: vi.fn(),
  navigateTo: vi.fn(),
}));

vi.mock("@admin/hooks/queries/useApiKeys", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/queries/useApiKeys")>()),
  useApiKeys: () => ({
    data: { data: cache.key ? [cache.key] : [] },
    isLoading: false,
    isError: false,
    error: null,
  }),
  useUpdateApiKey: () => ({ mutate, isPending: false }),
}));

vi.mock("@admin/hooks/useRouter", () => ({
  useRouter: () => ({
    route: { params: { id: KEY_ID } },
    outside: false,
    pathname: `/admin/settings/api-keys/edit/${KEY_ID}`,
  }),
}));

vi.mock("@admin/lib/navigation", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/lib/navigation")>()),
  navigateTo,
}));

import EditApiKeyPage from "../[id]";

const KEY: ApiKeyMeta = {
  id: KEY_ID,
  name: "Drafting agent",
  description: null,
  keyPrefix: "nx_live_abcdefgh",
  tokenType: "full-access",
  role: null,
  // A key that ends: one that never ends can't be marked as an agent's.
  expiresAt: "2027-01-21T10:00:00.000Z",
  lastUsedAt: null,
  isActive: true,
  forAgent: false,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  owner: null,
};

beforeEach(() => {
  cache.key = KEY;
  mutate.mockReset();
});

/** What the page asked the server to change. */
function sent(): Record<string, unknown> {
  expect(mutate).toHaveBeenCalledTimes(1);
  return (mutate.mock.calls[0][0] as { data: Record<string, unknown> }).data;
}

describe("the API key edit page's agent mark", () => {
  it("sends no mark with a rename after another admin's change to the mark reaches the cache", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<EditApiKeyPage />);
    const name = await screen.findByDisplayValue("Drafting agent");
    await user.clear(name);
    await user.type(name, "Drafting agent, renamed");

    // Another admin marks the key; the page's list is read again.
    cache.key = { ...KEY, forAgent: true };
    rerender(<EditApiKeyPage />);
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(mutate).toHaveBeenCalled());
    expect(sent()).toEqual({
      name: "Drafting agent, renamed",
      description: null,
    });
  });

  it("sends the mark when this admin moved the switch", async () => {
    const user = userEvent.setup();
    render(<EditApiKeyPage />);
    await user.click(
      await screen.findByRole("switch", { name: "Agent's key" })
    );
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(mutate).toHaveBeenCalled());
    expect(sent()).toEqual({
      name: "Drafting agent",
      description: null,
      forAgent: true,
    });
  });
});
