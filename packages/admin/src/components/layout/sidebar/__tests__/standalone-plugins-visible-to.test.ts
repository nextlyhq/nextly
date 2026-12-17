/**
 * Which standalone plugins the rail offers: exactly those whose own entry
 * opens something for the reader, by the rule that decides where it opens
 * (`standalonePluginLanding`). The entry and what it opens are one answer, so
 * the rail never offers an entry that opens an empty panel.
 *
 * The properties that separate it from rules that read something else:
 * - a role holding `read-posts` while the collection's code rule refuses the
 *   read: the slug says yes, the answer says no, and the entry follows the
 *   answer, as the collection's own navigation and route do;
 * - a plugin placed under Collections whose collections the reader may read,
 *   but whose one item in the main menu they may not open: its collections
 *   are listed under Collections, not in its entry, so the entry would be
 *   empty;
 * - a plugin of pages whose main page the reader may open, with no Settings
 *   grant and no menu item: the page's own permission lets them in;
 * - a plugin with nothing the reader may open, shown to a Settings reader by
 *   the rule this replaced.
 */
import { describe, expect, it } from "vitest";

import { buildCapabilities } from "@admin/hooks/useCurrentUserPermissions";
import type { PluginMetadata } from "@admin/types/branding";
import type { CapabilitiesResponse } from "@admin/types/permissions";

import type { StandaloneLandingReader } from "../lib/standalone-plugin-landing";
import { standalonePluginsVisibleTo } from "../lib/standalone-plugins-visible-to";

const answering = (
  read: boolean,
  isSuperAdmin = false
): CapabilitiesResponse => ({
  isSuperAdmin,
  validUntil: null,
  entities: {
    posts: {
      kind: "collection",
      read,
      create: false,
      update: false,
      delete: false,
      publish: false,
      unpublish: false,
    },
  },
});

/** The reader: the collections answer, the slugs they hold, the collections listed. */
function reader(
  capabilities: ReturnType<typeof buildCapabilities>,
  holds: readonly string[] = []
): StandaloneLandingReader {
  return {
    collections: [{ name: "posts", label: "Posts", admin: { isPlugin: true } }],
    capabilities,
    can: permission => holds.includes(permission),
  };
}

const NAMING_POSTS: PluginMetadata = {
  name: "blog",
  placement: "standalone",
  collections: ["posts"],
};

describe("standalonePluginsVisibleTo", () => {
  it("hides a plugin whose collections the answer refuses, though the slug is held", () => {
    const capabilities = buildCapabilities(
      ["read-posts"],
      false,
      answering(false)
    );
    expect(
      standalonePluginsVisibleTo([NAMING_POSTS], reader(capabilities))
    ).toEqual([]);
  });

  it("shows a plugin whose collection the answer lets the reader read", () => {
    const capabilities = buildCapabilities([], false, answering(true));
    expect(
      standalonePluginsVisibleTo([NAMING_POSTS], reader(capabilities))
    ).toEqual([NAMING_POSTS]);
  });

  it("shows any collection plugin to a super-admin's answer", () => {
    const capabilities = buildCapabilities([], true, answering(false, true));
    expect(
      standalonePluginsVisibleTo([NAMING_POSTS], reader(capabilities))
    ).toEqual([NAMING_POSTS]);
  });

  it("hides a plugin placed elsewhere whose one main-menu item the reader may not open, though they read its collections", () => {
    const underCollections: PluginMetadata = {
      name: "blog",
      placement: "collections",
      collections: ["posts"],
      menu: [
        {
          label: "Blog tools",
          to: "/admin/plugins/blog/tools",
          section: "standalone",
          requiredPermission: "read-blog-tools",
        },
      ],
    };
    const capabilities = buildCapabilities([], false, answering(true));
    expect(
      standalonePluginsVisibleTo([underCollections], reader(capabilities))
    ).toEqual([]);
    expect(
      standalonePluginsVisibleTo(
        [underCollections],
        reader(capabilities, ["read-blog-tools"])
      )
    ).toEqual([underCollections]);
  });

  /**
   * A plugin of pages is shown to whoever its main page lets in, by the
   * page's own permission: not the Settings grant, and with no menu item.
   */
  it("shows a plugin of pages to a reader its main page lets in, and to no one else", () => {
    const pages: PluginMetadata = {
      name: "tools",
      placement: "standalone",
      collections: [],
      landing: "/admin/plugins/tools/home",
      pages: [
        {
          path: "home",
          component: "@acme/tools/admin#Home",
          requiredPermission: "read-tools",
        },
      ],
    };
    const noSettings = buildCapabilities([], false, undefined);
    expect(
      standalonePluginsVisibleTo([pages], reader(noSettings, ["read-tools"]))
    ).toEqual([pages]);
    const settings = buildCapabilities(["read-settings"], false, undefined);
    expect(
      standalonePluginsVisibleTo([pages], reader(settings, ["read-settings"]))
    ).toEqual([]);
  });

  it("shows a plugin by an item of its own panel the reader may open, and not by one placed elsewhere", () => {
    const pages: PluginMetadata = {
      name: "tools",
      placement: "standalone",
      collections: [],
      menu: [
        {
          label: "Tools home",
          to: "/admin/plugins/tools/home",
          section: "standalone",
          requiredPermission: "read-tools",
        },
        {
          label: "Tools settings",
          to: "/admin/plugins/tools/settings",
          section: "settings",
        },
      ],
    };
    const without = buildCapabilities([], false, undefined);
    expect(
      standalonePluginsVisibleTo([pages], reader(without, ["read-tools"]))
    ).toEqual([pages]);
    expect(standalonePluginsVisibleTo([pages], reader(without))).toEqual([]);
  });

  it("hides a plugin whose only item links to a page that refuses the reader, though the item asks nothing", () => {
    const refused: PluginMetadata = {
      name: "tools",
      placement: "standalone",
      collections: [],
      pages: [
        {
          path: "home",
          component: "@acme/tools/admin#Home",
          requiredPermission: "read-tools",
        },
      ],
      menu: [{ label: "Tools home", to: "/admin/plugins/tools/home" }],
    };
    const without = buildCapabilities([], false, undefined);
    expect(standalonePluginsVisibleTo([refused], reader(without))).toEqual([]);
  });

  it("hides a plugin with nothing the reader may open, even from a Settings reader", () => {
    const empty: PluginMetadata = {
      name: "tools",
      placement: "standalone",
      collections: [],
    };
    const settings = buildCapabilities(["read-settings"], false, undefined);
    expect(
      standalonePluginsVisibleTo([empty], reader(settings, ["read-settings"]))
    ).toEqual([]);
  });
});
