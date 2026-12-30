/**
 * The groups and pages plugins host in Settings, as the admin reads them from
 * admin-meta: joined by group id, headed by core where core has the group,
 * left out under an address core's own pages use, and sorted as declared.
 */
import { describe, expect, it } from "vitest";

import type { PluginMetadata } from "@admin/types/branding";

import {
  CORE_PAGES_IN_SHARED_GROUPS,
  CORE_SETTINGS_SEGMENTS,
} from "nextly/config";

import { ROUTES } from "@admin/constants/routes";

import { hostedSettings, hostedSettingsGroupOf } from "../hosted-settings";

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
    expect(hosted).toEqual({
      groups: [],
      pages: [],
      withheld: [],
      disabled: [],
    });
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
    expect(hostedSettings(undefined, CORE)).toEqual({
      groups: [],
      pages: [],
      withheld: [],
      disabled: [],
    });
  });
});

describe("the addresses core's own Settings pages use", () => {
  it("are core's two lists, which hold every Settings address in the admin's route table", () => {
    const addresses = Object.values(ROUTES).filter(route =>
      route.startsWith("/admin/settings/")
    );
    // A page in a group plugins host pages in too is kept by its address, and
    // each address kept is one of the admin's own pages.
    expect(CORE_PAGES_IN_SHARED_GROUPS).toEqual([ROUTES.SETTINGS_AI_ACCESS]);
    const used = new Set(
      addresses
        .filter(route => !CORE_PAGES_IN_SHARED_GROUPS.includes(route))
        .map(route => route.slice("/admin/settings/".length).split("/")[0])
    );
    expect(used.size).toBeGreaterThan(5);
    expect(
      [...used].filter(segment => !CORE_SETTINGS_SEGMENTS.includes(segment))
    ).toEqual([]);
  });
});

describe("a page at the address of core's own page in a shared group", () => {
  it("is left out, the plugin's other pages in the group staying", () => {
    const { pages } = hostedSettings(
      [
        plugin(
          "@acme/ai",
          [{ id: "ai", label: "AI" }],
          [page("ai", "access"), page("ai", "models")]
        ),
      ],
      CORE
    );
    expect(pages.map(each => each.href)).toEqual(["/admin/settings/ai/models"]);
  });
});

describe("the groups a reader can't open, and a disabled plugin's", () => {
  it("names the groups holding pages withheld from the reader, and a disabled plugin's groups with its name", () => {
    const hosted = hostedSettings(
      [
        {
          ...plugin("@acme/x", [], []),
          settingsGroupIds: ["tools"],
          settingsGroupsWithheld: ["tools"],
        },
        {
          ...plugin(
            "@acme/off",
            [{ id: "extras", label: "Extras" }],
            [page("extras", "one")]
          ),
          enabled: false,
          settingsGroupIds: ["extras"],
          appearance: { label: "Acme Off" },
        },
        {
          ...plugin("@acme/mail", [], []),
          enabled: false,
          settingsGroupIds: ["email"],
        },
      ],
      CORE
    );
    expect(hosted.withheld).toEqual(["tools"]);
    // A disabled plugin hosts no page, and a group under a core address is no group.
    expect(hosted.pages).toEqual([]);
    expect(hosted.disabled).toEqual([{ group: "extras", plugin: "Acme Off" }]);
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
