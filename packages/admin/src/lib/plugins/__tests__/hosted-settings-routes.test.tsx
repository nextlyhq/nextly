/**
 * An address of a page a plugin hosts in Settings, `/admin/settings/<group>/<path>`:
 * once the plugin's pages are registered it opens the page inside Settings,
 * with the trail Settings › group › page and the tab named by its label;
 * before they are known it is held; and once known, an address under a group
 * no installed plugin hosts says a plugin is missing, naming it where the
 * catalogue knows it, while a hosted group's unknown page and a core address
 * are answered as they always were.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, renderHook, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  PluginSettingsMissingPage,
  pluginHostingSettingsGroup,
} from "@admin/components/shared/plugin-settings-missing-page";
import { usePluginPageRegistration } from "@admin/hooks/usePluginPageRegistration";
import { resolveScreenName } from "@admin/lib/navigation/screen-names";
import { resolveRoute } from "@admin/lib/routing";
import type { RegistryPlugin } from "@admin/lib/plugins/registry/types";
import type { PluginMetadata } from "@admin/types/branding";

import { clearRegistry, registerComponent } from "../component-registry";
import {
  clearPluginPages,
  setPluginPagesKnown,
} from "../plugin-route-registry";

const brandingStatus = vi.hoisted(() => ({
  isPending: false,
  isUnavailable: false,
  isBrandingUnavailable: false,
}));

/** The grants of the reader the trail's Settings link is worked out for. */
const reader = vi.hoisted(() => ({
  granted: [] as string[],
  plugins: [] as unknown[],
}));

vi.mock("@admin/context/providers/BrandingProvider", async importActual => ({
  ...(await importActual<
    typeof import("@admin/context/providers/BrandingProvider")
  >()),
  useBrandingStatus: () => brandingStatus,
  useBranding: () => ({ plugins: reader.plugins }),
}));
vi.mock("@admin/hooks/useCurrentUserPermissions", async importActual => ({
  ...(await importActual<
    typeof import("@admin/hooks/useCurrentUserPermissions")
  >()),
  useCurrentUserPermissions: () => ({
    hasPermission: (slug: string) => reader.granted.includes(slug),
  }),
}));

const MODELS = "/admin/settings/ai/models";

const aiPlugin: PluginMetadata = {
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
};

/** What the route resolved for `pathname` draws, inside a query client. */
function draw(pathname: string): void {
  const { Component } = resolveRoute(pathname, "");
  render(
    <QueryClientProvider client={new QueryClient()}>
      {(<Component params={{}} searchParams={{}} />) as ReactElement}
    </QueryClientProvider>
  );
}

/** The trail's steps as read, separators left out. */
function trailSteps(): (string | undefined)[] {
  const trail = screen.getByRole("navigation", { name: "Breadcrumb" });
  return within(trail)
    .getAllByRole("listitem")
    .map(item => item.textContent?.trim());
}

beforeEach(() => {
  reader.granted = [];
  reader.plugins = [];
  Object.assign(brandingStatus, {
    isPending: false,
    isUnavailable: false,
    isBrandingUnavailable: false,
  });
  registerComponent("@acme/ai/admin#Models", () => <p>the models page</p>);
});

afterEach(() => {
  clearPluginPages();
  setPluginPagesKnown(false);
  clearRegistry();
});

describe("a page a plugin hosts in Settings", () => {
  it("opens at its address, inside Settings, guarded by its permission and named by its label", () => {
    renderHook(() => usePluginPageRegistration([aiPlugin], true));

    const route = resolveRoute(MODELS, "");
    expect(route).toMatchObject({
      routeType: "private",
      requiredPermission: "manage-ai",
      section: "settings",
      pluginComponentPath: "@acme/ai/admin#Models",
    });
    expect(resolveScreenName(route.screenName, { pathname: MODELS })).toBe(
      "Models"
    );
  });

  it("draws the page under the trail Settings › its group › its label, Settings leading where the reader can go", async () => {
    // A reader whose only grant is the page's: General settings would turn
    // them away, so the trail's Settings leads to the page the rail lands on.
    reader.granted = ["manage-ai"];
    reader.plugins = [aiPlugin];
    renderHook(() => usePluginPageRegistration([aiPlugin], true));

    draw(MODELS);

    // The host's code is fetched as the page opens.
    expect(await screen.findByText("the models page")).toBeInTheDocument();
    expect(trailSteps()).toEqual(["Settings", "AI", "Models"]);
    const trail = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(
      within(trail).getByRole("link", { name: "Settings" })
    ).toHaveAttribute("href", "/admin/settings/ai/models");
    // The group is a heading, with no page of its own.
    expect(within(trail).queryByRole("link", { name: "AI" })).toBeNull();
  });

  it("is held, lighting Settings, before the plugin pages are known", () => {
    brandingStatus.isPending = true;
    const route = resolveRoute(MODELS, "");
    expect(route).toMatchObject({ routeType: "private", section: "settings" });

    draw(MODELS);

    expect(screen.getByRole("status")).toHaveTextContent("Loading");
    expect(screen.queryByText("Page Not Found")).toBeNull();
  });

  it("is not hosted under an address core's own Settings pages use", () => {
    const mail: PluginMetadata = {
      name: "@acme/mail",
      collections: [],
      settingsGroups: [{ id: "email", label: "Mail" }],
      settingsPages: [
        {
          group: "email",
          path: "relay",
          label: "Relay",
          component: "@acme/mail#Relay",
        },
      ],
    };
    renderHook(() => usePluginPageRegistration([mail], true));

    expect(
      resolveRoute("/admin/settings/email/relay", "").pluginComponentPath
    ).toBeUndefined();
  });
});

describe("an address under a Settings group no installed plugin hosts", () => {
  it("says the page needs a plugin that isn't installed, inside Settings", () => {
    renderHook(() => usePluginPageRegistration([], true));

    const route = resolveRoute(MODELS, "");
    expect(route).toMatchObject({ routeType: "private", section: "settings" });
    expect(resolveScreenName(route.screenName, { pathname: MODELS })).toBe(
      "Plugin Not Installed"
    );
    // No permission is asked: it names nothing beyond the address in hand.
    expect(route.requiredPermission).toBeUndefined();

    draw(MODELS);

    expect(
      screen.getByRole("heading", {
        name: "This page needs a plugin that isn't installed on this site",
      })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Once the plugin that adds it is installed, this page opens here."
      )
    ).toBeInTheDocument();
    expect(screen.queryByText("Page Not Found")).toBeNull();
  });

  it("is a hosted group's unknown page answered as not found, the plugin being installed", () => {
    renderHook(() => usePluginPageRegistration([aiPlugin], true));

    draw("/admin/settings/ai/no-such-page");

    expect(screen.getByText("Page Not Found")).toBeInTheDocument();
    expect(
      screen.queryByText(/needs a plugin that isn't installed/)
    ).toBeNull();
  });

  it("is never a core Settings address, which is answered as it always was", () => {
    renderHook(() => usePluginPageRegistration([], true));

    draw("/admin/settings/api-keys/no-such-page");

    expect(screen.getByText("Page Not Found")).toBeInTheDocument();
  });
});

describe("an address under a Settings group that answers otherwise", () => {
  it("is the no-access page under a group holding pages withheld from the reader", () => {
    renderHook(() =>
      usePluginPageRegistration(
        [
          {
            name: "@acme/ai",
            collections: [],
            settingsGroupIds: ["ai"],
            settingsGroupsWithheld: ["ai"],
          },
        ],
        true
      )
    );

    draw(MODELS);

    expect(screen.getByText("No access")).toBeInTheDocument();
    expect(screen.queryByText(/needs a plugin/)).toBeNull();
    expect(screen.queryByText("Page Not Found")).toBeNull();
  });

  it("says the plugin is disabled, by name, under a group only a disabled plugin declares", () => {
    renderHook(() =>
      usePluginPageRegistration(
        [
          {
            name: "@acme/ai",
            collections: [],
            enabled: false,
            settingsGroupIds: ["ai"],
            appearance: { label: "Acme AI" },
          },
        ],
        true
      )
    );

    draw(MODELS);

    expect(
      screen.getByRole("heading", {
        name: "This page needs a plugin that is disabled on this site",
      })
    ).toBeInTheDocument();
    expect(
      screen.getByText(/It comes with the Acme AI plugin, which is turned off/)
    ).toBeInTheDocument();
  });

  it("is not found under one of core's own menu groups that no plugin hosts a page in", () => {
    renderHook(() => usePluginPageRegistration([], true));

    draw("/admin/settings/people/no-such-page");

    expect(screen.getByText("Page Not Found")).toBeInTheDocument();
    expect(screen.queryByText(/needs a plugin/)).toBeNull();
  });
});

describe("the page for a plugin that isn't installed", () => {
  const catalogue = [
    { id: "@acme/ai", name: "Acme AI", settingsGroups: ["ai"] },
    { id: "@acme/seo", name: "Acme SEO" },
  ] as unknown as RegistryPlugin[];

  it("names the plugin the catalogue says hosts the group", () => {
    expect(pluginHostingSettingsGroup("ai", catalogue)?.name).toBe("Acme AI");
    render(<PluginSettingsMissingPage group="ai" catalogue={catalogue} />);

    expect(
      screen.getByText(
        "It comes with the Acme AI plugin. Once that is installed, this page opens here."
      )
    ).toBeInTheDocument();
  });

  it("names no plugin where the catalogue knows none, rather than guessing", () => {
    expect(pluginHostingSettingsGroup("tools", catalogue)).toBeUndefined();
    render(<PluginSettingsMissingPage group="tools" catalogue={catalogue} />);

    expect(screen.queryByText(/Acme/)).toBeNull();
    expect(screen.getByRole("button", { name: "Go back" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Go to dashboard" })
    ).toBeInTheDocument();
  });
});
