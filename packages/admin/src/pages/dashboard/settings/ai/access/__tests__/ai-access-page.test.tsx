/**
 * The page Settings › AI › Access: its heading and trail, the Activity log a
 * link for whoever may open it and plain words for anyone else, and, while AI
 * is turned off, its one line, with nothing asked of the server.
 */
import { render, screen, within } from "@admin/__tests__/utils";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AdminBranding } from "@admin/types/branding";

const { read, reader } = vi.hoisted(() => ({
  read: vi.fn(),
  reader: { granted: [] as string[], aiTurnedOff: false },
}));

vi.mock("@admin/services/aiAccessApi", () => ({
  getAIAccess: read,
  changeAIAccess: vi.fn(),
  getWhoMayConnect: vi.fn(() => new Promise(() => undefined)),
  changeWhoMayConnect: vi.fn(),
}));
vi.mock("@admin/hooks/queries/useAuthSession", () => ({
  useAuthSession: () => ({ data: { isAuthenticated: true } }),
}));
vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({
    hasPermission: (slug: string) => reader.granted.includes(slug),
    isLoading: false,
  }),
}));
vi.mock("@admin/context/providers/BrandingProvider", async importActual => ({
  ...(await importActual<
    typeof import("@admin/context/providers/BrandingProvider")
  >()),
  useBranding: (): AdminBranding => ({
    plugins: [],
    aiTurnedOff: reader.aiTurnedOff,
  }),
}));

import AIAccessPage from "../index";

const LINE = "AI is turned off where this site is deployed.";

beforeEach(() => {
  read.mockReset().mockResolvedValue({ level: "drafts", turnedOff: false });
  reader.granted = [];
  reader.aiTurnedOff = false;
});

describe("the AI access page", () => {
  it("is headed AI access, under Settings, AI, Access, its Settings step a page this reader can open", async () => {
    render(<AIAccessPage />);
    expect(
      screen.getByRole("heading", { level: 1, name: "AI access" })
    ).toBeTruthy();
    const trail = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(
      within(trail)
        .getAllByRole("listitem")
        .map(item => item.textContent?.trim())
    ).toEqual(["Settings", "AI", "Access"]);
    // General settings would turn away a reader who holds nothing.
    expect(
      within(trail).getByRole("link", { name: "Settings" }).getAttribute("href")
    ).toBe("/admin/settings/ai/access");
    expect(await screen.findByText("Drafts")).toBeTruthy();
  });

  it("links the Activity log, filtered to agents, for a reader who may open it", () => {
    reader.granted = ["read-activity-log"];
    render(<AIAccessPage />);
    expect(
      screen.getByRole("link", { name: "Activity log" }).getAttribute("href")
    ).toBe("/admin/settings/activity-log?source=agents");
  });

  it("names the Activity log without a link for a reader who may not", () => {
    render(<AIAccessPage />);
    expect(screen.getByText(/Everything they do is in the/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Activity log" })).toBeNull();
  });

  it("holds one line while AI is turned off, and asks for no level", () => {
    reader.aiTurnedOff = true;
    reader.granted = ["manage-ai-access"];
    render(<AIAccessPage />);
    expect(
      screen.getByRole("heading", { level: 1, name: "AI access" })
    ).toBeTruthy();
    expect(screen.getByText(LINE)).toBeTruthy();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByText(/Everything they do/)).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });
});
