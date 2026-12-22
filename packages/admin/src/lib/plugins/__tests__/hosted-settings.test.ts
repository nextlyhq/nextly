/**
 * The groups and pages plugins host in Settings, as the admin reads them from
 * admin-meta: joined by group id, headed by core where core has the group,
 * left out under an address core's own pages use, and sorted as declared.
 */
import { describe, expect, it } from "vitest";

import type { PluginMetadata } from "@admin/types/branding";

import {
  CORE_SETTINGS_SEGMENTS,
  hostedSettings,
  hostedSettingsGroupOf,
} from "../hosted-settings";

const CORE = [
  { id: "site", label: "Site" },
  { id: "people", label: "People" },
  { id: "developers", label: "Developers" },
];

function plugin(
  name: string,
  groups: PluginMetadata["settingsGroups"],
  pages: PluginMetadata["settingsPages"]
): PluginMetadata {
  return {
    name,
    collections: [],
    settingsGroups: groups,
    settingsPages: pages,
  };
}

const page = (group: string, path: string, extra = {}) => ({
  group,
  path,
  label: path[0].toUpperCase() + path.slice(1),
  component: `@acme/x/admin#${path}`,
  ...extra,
});

describe("hostedSettings", () => {
  it("gives each page its address under Settings, its group's heading and its permission", () => {
    const hosted = hostedSettings(
      [
        plugin(
          "@acme/x",
          [{ id: "tools", label: "Tools", after: "people" }],
          [page("tools", "keys", { requiredPermission: "manage-keys" })]
        ),
      ],
      CORE
    );
    expect(hosted.groups).toEqual([
      { id: "tools", label: "Tools", after: "people" },
    ]);
    expect(hosted.pages).toEqual([
      {
        plugin: "@acme/x",
        group: "tools",
        groupLabel: "Tools",
        label: "Keys",
        href: "/admin/settings/tools/keys",
        component: "@acme/x/admin#keys",
        order: 100,
        requiredPermission: "manage-keys",
      },
    ]);
  });

  it("heads a group two plugins declare by the first, with both plugins' pages in it", () => {
    const hosted = hostedSettings(
      [
        plugin(
          "@acme/x",
          [{ id: "tools", label: "Tools" }],
          [page("tools", "keys")]
        ),
        plugin(
          "@acme/y",
          [{ id: "tools", label: "Other tools", after: "site" }],
          [page("tools", "apps")]
        ),
      ],
      CORE
    );
    expect(hosted.groups).toEqual([{ id: "tools", label: "Tools" }]);
    expect(hosted.pages.map(each => [each.href, each.groupLabel])).toEqual([
      ["/admin/settings/tools/keys", "Tools"],
      ["/admin/settings/tools/apps", "Tools"],
    ]);
  });

  it("heads a group core's menu has by core's heading", () => {
    const hosted = hostedSettings(
      [
        plugin(
          "@acme/x",
          [{ id: "people", label: "Folks" }],
          [page("people", "teams")]
        ),
      ],
      CORE
    );
    expect(hosted.groups[0]?.label).toBe("People");
    expect(hosted.pages[0]?.groupLabel).toBe("People");
  });

  it("leaves out a group under an address core's own pages use, with its pages", () => {
    const hosted = hostedSettings(
      [
        plugin(
          "@acme/x",
          [{ id: "email", label: "Mail" }],
          [page("email", "relay")]
        ),
      ],
      CORE
    );
    expect(hosted).toEqual({ groups: [], pages: [] });
  });

  it("leaves out a page in a group its own plugin does not declare, though another does", () => {
    const hosted = hostedSettings(
      [
        plugin("@acme/x", [{ id: "tools", label: "Tools" }], []),
        plugin("@acme/y", undefined, [page("tools", "apps")]),
      ],
      CORE
    );
    expect(hosted.pages).toEqual([]);
  });

  it("sorts a group's pages by order, keeping the declared order among equals", () => {
    const hosted = hostedSettings(
      [
        plugin(
          "@acme/x",
          [{ id: "tools", label: "Tools" }],
          [
            page("tools", "late", { order: 200 }),
            page("tools", "first"),
            page("tools", "early", { order: 10 }),
            page("tools", "second"),
          ]
        ),
      ],
      CORE
    );
    expect(hosted.pages.map(each => each.label)).toEqual([
      "Early",
      "First",
      "Second",
      "Late",
    ]);
  });

  it("hosts nothing before admin-meta answers", () => {
    expect(hostedSettings(undefined, CORE)).toEqual({ groups: [], pages: [] });
  });
});

describe("the addresses core's own Settings pages use", () => {
  it("are read off the route table, and are no group a plugin may host", () => {
    for (const segment of [
      "email",
      "api-keys",
      "webhooks",
      "workflows",
      "activity-log",
    ]) {
      expect(CORE_SETTINGS_SEGMENTS.has(segment)).toBe(true);
    }
    for (const segment of ["ai", "tools", "site", "people", "developers"]) {
      expect(CORE_SETTINGS_SEGMENTS.has(segment)).toBe(false);
    }
  });
});

describe("hostedSettingsGroupOf", () => {
  it.each([
    ["/admin/settings/ai/models", "ai"],
    ["/admin/settings/ai/models/extra", "ai"],
    ["/admin/settings/ai", undefined],
    ["/admin/settings/ai/", undefined],
    ["/admin/settings/email/design", undefined],
    ["/admin/settings/Bad/page", undefined],
    ["/admin/settings", undefined],
    ["/admin/plugins/acme/ai", undefined],
  ])("reads %s as group %s", (pathname, group) => {
    expect(hostedSettingsGroupOf(pathname)).toBe(group);
  });
});
