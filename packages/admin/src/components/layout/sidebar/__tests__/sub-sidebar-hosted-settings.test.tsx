/**
 * The Settings panel draws the pages plugins host in Settings as it draws
 * core's: under their group's heading, in the group's place, as links in the
 * panel's one menu list style, highlighted while open, and only for a reader
 * the page would open for. The phone's drawer draws this same panel.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AdminBranding, PluginMetadata } from "@admin/types/branding";

let branding: AdminBranding = { plugins: [] } as AdminBranding;

vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: () => branding,
}));
vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({
    hasPermission: () => true,
    capabilities: {
      canViewCollections: true,
      canManageSettings: true,
      isSuperAdmin: true,
      collections: {},
    },
  }),
}));

vi.mock("@admin/hooks/queries/useCollections", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/hooks/queries/useCollections")
  >()),
  useCollections: () => ({
    data: { items: [] },
    isLoading: false,
    isError: false,
  }),
}));

import { SidebarProvider } from "@admin/components/layout/sidebar";

import { SubSidebarContent } from "../SubSidebarContent";

afterEach(() => {
  cleanup();
  branding = { plugins: [] } as AdminBranding;
});

const aiPlugin: PluginMetadata = {
  name: "@acme/ai",
  enabled: true,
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
    {
      group: "ai",
      path: "usage",
      label: "Usage",
      component: "@acme/ai/admin#Usage",
      requiredPermission: "manage-ai",
      order: 200,
    },
  ],
};

function renderPanel(options: {
  hasPermission?: (slug: string) => boolean;
  activeHref?: string;
}) {
  const { hasPermission = () => true, activeHref } = options;
  return render(
    <SidebarProvider defaultOpen>
      <SubSidebarContent
        selectedMain="settings"
        standaloneLabel=""
        hasCollectionsSection
        hasSinglesSection
        pluginSearch=""
        onPluginSearchChange={() => undefined}
        isActive={href =>
          href !== undefined && activeHref?.startsWith(href) === true
        }
        hasPermission={hasPermission}
        // Both capabilities, as before the panel took one access answer; not
        // an owner, so the owners-only destination is not in its list.
        navAccess={{
          hasPermission,
          canAccessApiKeys: true,
          canAccessWebhooks: true,
          isSuperAdmin: false,
        }}
        pluginCollectionsForSection={[]}
        showBuilder
      />
    </SidebarProvider>
  );
}

/** The panel's group headings, top to bottom. */
function headings(): string[] {
  return [...document.querySelectorAll("p.uppercase")].map(
    heading => heading.textContent ?? ""
  );
}

/** A group's block: its heading's parent. */
function group(label: string): HTMLElement {
  return screen.getByText(label, { selector: "p" })
    .parentElement as HTMLElement;
}

describe("the Settings panel", () => {
  it("is a navigation landmark of its own name, holding every destination", () => {
    branding = { plugins: [aiPlugin] } as AdminBranding;
    renderPanel({});

    const panel = screen.getByRole("navigation", { name: "Settings" });
    expect(within(panel).getAllByRole("link")).toEqual(
      screen.getAllByRole("link")
    );
    for (const name of ["General", "Environments", "Models"]) {
      expect(within(panel).getByRole("link", { name })).toBeDefined();
    }
  });
});

describe("a page a plugin hosts in Settings, in the Settings panel", () => {
  it("is listed under its group's heading, in the place the group names", () => {
    branding = { plugins: [aiPlugin] } as AdminBranding;
    renderPanel({});

    expect(headings()).toEqual(["Site", "People", "AI", "Developers"]);
    const links = within(group("AI")).getAllByRole("link");
    expect(
      links.map(link => [link.textContent, link.getAttribute("href")])
    ).toEqual([
      ["Models", "/admin/settings/ai/models"],
      ["Usage", "/admin/settings/ai/usage"],
    ]);
  });

  it("is drawn as core's destinations are, and highlighted while its page is open", () => {
    branding = { plugins: [aiPlugin] } as AdminBranding;
    renderPanel({ activeHref: "/admin/settings/ai/models" });

    const models = within(group("AI")).getByRole("link", { name: "Models" });
    const roles = within(group("People")).getByRole("link", { name: "Roles" });
    // The same menu button, so it reads and behaves as core's items do.
    expect(models.getAttribute("data-sidebar")).toBe(
      roles.getAttribute("data-sidebar")
    );
    expect(models.getAttribute("data-active")).toBe("true");
    expect(roles.getAttribute("data-active")).not.toBe("true");
  });

  it("is not offered, nor its group headed, to a reader its page would refuse", () => {
    branding = { plugins: [aiPlugin] } as AdminBranding;
    renderPanel({ hasPermission: slug => slug !== "manage-ai" });

    expect(headings()).not.toContain("AI");
    expect(screen.queryByRole("link", { name: "Models" })).toBeNull();
  });

  it("is not drawn for a plugin whose admin-meta hosts nothing, leaving core's panel as it was", () => {
    branding = {
      plugins: [{ name: "@acme/plain", enabled: true, collections: [] }],
    } as AdminBranding;
    renderPanel({});

    expect(headings()).toEqual(["Site", "People", "Developers"]);
  });
});

describe("the AI group, by whether AI is on", () => {
  const LINE = "AI is turned off where this site is deployed.";

  it("lists core's Access first, then the plugin's pages, under one heading", () => {
    branding = { plugins: [aiPlugin], aiTurnedOff: false } as AdminBranding;
    renderPanel({});

    expect(headings()).toEqual(["Site", "People", "AI", "Developers"]);
    const links = within(group("AI")).getAllByRole("link");
    expect(links.map(link => link.textContent)).toEqual([
      "Access",
      "Models",
      "Usage",
    ]);
    expect(screen.queryByText(LINE)).toBeNull();
  });

  it("is there with no AI plugin installed, for a reader who holds nothing", () => {
    branding = { plugins: [], aiTurnedOff: false } as AdminBranding;
    renderPanel({ hasPermission: () => false });

    const access = within(group("AI")).getByRole("link", { name: "Access" });
    expect(access.getAttribute("href")).toBe("/admin/settings/ai/access");
  });

  it("is one line after People, with no heading and no link, while AI is turned off", () => {
    branding = { plugins: [aiPlugin], aiTurnedOff: true } as AdminBranding;
    renderPanel({});

    expect(headings()).toEqual(["Site", "People", "Developers"]);
    const line = screen.getByText(LINE);
    expect(within(line).queryByRole("link")).toBeNull();
    for (const name of ["Access", "Models", "Usage"]) {
      expect(screen.queryByRole("link", { name })).toBeNull();
    }
    const follows = (first: Element, then: Element) =>
      Boolean(
        first.compareDocumentPosition(then) & Node.DOCUMENT_POSITION_FOLLOWING
      );
    expect(follows(group("People"), line)).toBe(true);
    expect(follows(line, group("Developers"))).toBe(true);
  });
});
