/**
 * What each admin screen is called, as the route table declares it.
 *
 * The sidebar's own declarations are replaced below by copies whose labels
 * differ from the shipped ones. A screen the sidebar names must then carry the
 * REPLACED label: a route table that copied "Webhooks" or "Media Library" as a
 * literal would still say the old name, and would pass any test that only
 * compared against today's spelling.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@admin/components/layout/sidebar/lib/settings-nav", async () => {
  const actual = await vi.importActual<
    typeof import("@admin/components/layout/sidebar/lib/settings-nav")
  >("@admin/components/layout/sidebar/lib/settings-nav");
  return {
    ...actual,
    SETTINGS_NAV: actual.SETTINGS_NAV.map(group => ({
      ...group,
      items: group.items.map(item =>
        item.id === "webhooks"
          ? { ...item, label: "Outgoing Hooks" }
          : item.id === "email"
            ? { ...item, label: "Mail" }
            : item.id === "users"
              ? { ...item, label: "Accounts" }
              : item
      ),
    })),
  };
});

vi.mock("@admin/components/layout/sidebar/sidebar-types", async () => {
  const actual = await vi.importActual<
    typeof import("@admin/components/layout/sidebar/sidebar-types")
  >("@admin/components/layout/sidebar/sidebar-types");
  return {
    ...actual,
    MAIN_MENU_ITEMS: actual.MAIN_MENU_ITEMS.map(item =>
      item.id === "media" ? { ...item, label: "Asset Library" } : item
    ),
  };
});

vi.mock("@admin/constants/email-hub", async () => {
  const actual = await vi.importActual<
    typeof import("@admin/constants/email-hub")
  >("@admin/constants/email-hub");
  return {
    ...actual,
    EMAIL_HUB_TABS: actual.EMAIL_HUB_TABS.map(tab =>
      tab.id === "design" ? { ...tab, label: "Look and Feel" } : tab
    ),
  };
});

import { ROUTES } from "@admin/constants/routes";
import {
  clearPluginPages,
  registerPluginPage,
} from "@admin/lib/plugins/plugin-route-registry";
import { resolveRoute } from "@admin/lib/routing";
import { routeConfig } from "@admin/pages/registry";
import type { PluginMetadata } from "@admin/types/branding";

import {
  formatDocumentTitle,
  resolveScreenName,
  type ScreenNameSources,
} from "../screen-names";

const POSTS = {
  name: "posts",
  label: "Post",
  labels: { singular: "Post", plural: "Posts" },
};
const ABOUT = { slug: "about", label: "About Us" };

function nameOf(pattern: string, sources: Partial<ScreenNameSources> = {}) {
  return resolveScreenName(routeConfig[pattern]?.screenName, {
    pathname: pattern,
    ...sources,
  });
}

describe("the name each route gives its screen", () => {
  it("gives every route in the table a name", () => {
    const unnamed = Object.keys(routeConfig).filter(
      pattern => !nameOf(pattern, { collection: POSTS, single: ABOUT })?.trim()
    );

    expect(unnamed).toEqual([]);
  });

  it("names a settings screen by its entry in the settings panel", () => {
    expect(nameOf(ROUTES.SETTINGS_WEBHOOKS)).toBe("Outgoing Hooks");
    // The screens reached from that entry keep its name; the item they show
    // is what tells them apart.
    expect(nameOf(ROUTES.SETTINGS_WEBHOOKS_DELIVERIES)).toBe("Outgoing Hooks");
  });

  it("names each Email hub tab by its tab label, within its Settings entry", () => {
    // Both parts are read from declarations, each swapped above: the tab's
    // label and the hub's entry in the Settings panel ("Mail").
    expect(nameOf(ROUTES.EMAIL)).toBe("Messages · Mail");
    expect(nameOf(ROUTES.EMAIL_DESIGN)).toBe("Look and Feel · Mail");
    expect(nameOf(ROUTES.EMAIL_SENDING)).toBe("Sending · Mail");
    // A tab's editors, and the old addresses that redirect into it, carry the
    // tab they belong to.
    expect(nameOf(ROUTES.EMAIL_MESSAGES_EDIT)).toBe("Messages · Mail");
    expect(nameOf(ROUTES.EMAIL_SENDING_CREATE)).toBe("Sending · Mail");
    expect(nameOf(ROUTES.SETTINGS_EMAIL_PROVIDERS_EDIT)).toBe("Sending · Mail");
    expect(nameOf(ROUTES.SETTINGS_EMAIL_TEMPLATES)).toBe("Messages · Mail");
    expect(nameOf(ROUTES.OLD_EMAIL_HUB)).toBe("Messages · Mail");
    expect(nameOf(ROUTES.OLD_EMAIL_HUB_PAGE)).toBe("Messages · Mail");
  });

  it("names the user fields screens as a part of Users", () => {
    // No Settings entry of their own: named by "Fields" within the Users
    // entry, whose label is read from the panel ("Accounts" above).
    expect(nameOf(ROUTES.USERS_FIELDS)).toBe("Fields · Accounts");
    expect(nameOf(ROUTES.USERS_FIELDS_EDIT)).toBe("Fields · Accounts");
  });

  it("names a plugin's settings apart from its details", () => {
    expect(nameOf(ROUTES.PLUGIN_DETAIL)).toBe("Plugins");
    expect(nameOf(ROUTES.PLUGIN_SETTINGS)).toBe("Settings");
  });

  it("names a rail destination by its rail entry", () => {
    expect(nameOf(ROUTES.MEDIA)).toBe("Asset Library");
  });

  it("names a collection's screens by the label the sidebar lists it under", () => {
    expect(nameOf(ROUTES.COLLECTION_ENTRIES, { collection: POSTS })).toBe(
      "Posts"
    );
    expect(
      nameOf(ROUTES.COLLECTION_ENTRY_EDIT, {
        collection: { name: "faq", label: "FAQ", labels: undefined },
      })
    ).toBe("FAQ");
    // Until the collection's answer arrives there is no label to use, and the
    // tab names only the site rather than guessing from the slug.
    expect(nameOf(ROUTES.COLLECTION_ENTRIES)).toBeUndefined();
  });

  it("names a Single's screens by the Single's label", () => {
    expect(nameOf(ROUTES.SINGLE_EDIT, { single: ABOUT })).toBe("About Us");
  });

  it("names a plugin page by its sidebar label, and by its plugin's name without one", () => {
    clearPluginPages();
    registerPluginPage({ slug: "acme-forms", path: "inbox", component: "x" });
    registerPluginPage({ slug: "acme-forms", path: "archive", component: "y" });
    const plugins = [
      {
        name: "acme-forms",
        appearance: { label: "Acme Forms" },
        collections: [],
        pages: [
          { path: "/inbox", component: "x" },
          { path: "/archive", component: "y" },
        ],
        menu: [
          {
            label: "Forms",
            to: "/admin/plugins/acme-forms",
            children: [
              { label: "Inbox", to: "/admin/plugins/acme-forms/inbox" },
            ],
          },
        ],
      },
    ] as PluginMetadata[];

    const inbox = resolveRoute("/admin/plugins/acme-forms/inbox", "");
    const archive = resolveRoute("/admin/plugins/acme-forms/archive", "");

    expect(
      resolveScreenName(inbox.screenName, {
        pathname: "/admin/plugins/acme-forms/inbox",
        plugins,
      })
    ).toBe("Inbox");
    // No menu entry links to it (a plugin's landing page, often): it is
    // called what the plugin is called, as its rail item and heading are,
    // never its address.
    expect(
      resolveScreenName(archive.screenName, {
        pathname: "/admin/plugins/acme-forms/archive",
        plugins,
      })
    ).toBe("Acme Forms");
    // A plugin with no sidebar label is called by its name.
    expect(
      resolveScreenName(archive.screenName, {
        pathname: "/admin/plugins/acme-forms/archive/",
        plugins: plugins.map(
          ({ appearance: _appearance, ...plugin }) => plugin
        ),
      })
    ).toBe("acme-forms");
    // Only while the plugin list hasn't come does the address stand in.
    expect(
      resolveScreenName(archive.screenName, {
        pathname: "/admin/plugins/acme-forms/archive",
      })
    ).toBe("/admin/plugins/acme-forms/archive");
    clearPluginPages();
  });

  it("matches a plugin's menu entry by its path, whatever query, hash or trailing slash it carries", () => {
    clearPluginPages();
    registerPluginPage({ slug: "acme", path: "reports", component: "x" });
    registerPluginPage({ slug: "acme", path: "inbox", component: "y" });
    const plugins = [
      {
        name: "acme",
        collections: [],
        menu: [
          {
            label: "Open Reports",
            to: "/admin/plugins/acme/reports?status=open",
          },
          { label: "Inbox", to: "/admin/plugins/acme/inbox/#unread" },
        ],
      },
    ] as PluginMetadata[];

    const nameAt = (pathname: string) =>
      resolveScreenName(resolveRoute(pathname, "").screenName, {
        pathname,
        plugins,
      });

    expect(nameAt("/admin/plugins/acme/reports")).toBe("Open Reports");
    expect(nameAt("/admin/plugins/acme/inbox")).toBe("Inbox");
    clearPluginPages();
  });

  it("names an address no route answers", () => {
    const route = resolveRoute("/admin/no-such-screen", "");

    expect(
      resolveScreenName(route.screenName, { pathname: "/admin/no-such-screen" })
    ).toBe("Page Not Found");
  });
});

describe("formatDocumentTitle", () => {
  it("reads from the most specific part to the site", () => {
    expect(
      formatDocumentTitle({
        item: "Hello world",
        screen: "Posts",
        site: "Golden Shop",
      })
    ).toBe("Hello world · Posts · Golden Shop");
  });

  it("leaves out a part there is nothing to say for", () => {
    expect(
      formatDocumentTitle({ item: "  ", screen: "Posts", site: "Golden Shop" })
    ).toBe("Posts · Golden Shop");
    expect(formatDocumentTitle({ site: "Golden Shop" })).toBe("Golden Shop");
  });
});
