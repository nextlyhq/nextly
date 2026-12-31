/**
 * The Settings panel with the pages plugins host in Settings placed in it:
 * a new group where its `after` puts it, a page joining a core group after
 * core's own destinations, and each page's item gated as its route is, so the
 * panel, the rail's landing and the command palette offer it to exactly the
 * readers it opens for.
 */
import { describe, expect, it } from "vitest";

import { openableSettingsHrefs } from "@admin/components/shared/command-palette/palette-results";
import type { HostedSettings } from "@admin/lib/plugins/hosted-settings";

import {
  resolveSettingsEntry,
  resolveSettingsLanding,
} from "../lib/resolve-settings-landing";
import {
  AI_TURNED_OFF_LINE,
  canOpenHostedSettings,
  settingsNavFor,
  settingsNavWithHosted as placeHosted,
  visibleSettingsNav,
  type SettingsNavAccess,
} from "../lib/settings-nav";

const holding = (...permissions: string[]): SettingsNavAccess => ({
  hasPermission: p => permissions.includes(p),
  canAccessApiKeys: false,
  canAccessWebhooks: false,
  isSuperAdmin: false,
});

const everyone: SettingsNavAccess = {
  hasPermission: () => true,
  canAccessApiKeys: true,
  canAccessWebhooks: true,
  isSuperAdmin: true,
};

function hosted(
  groups: HostedSettings["groups"],
  pages: Array<{
    group: string;
    path: string;
    label?: string;
    requiredPermission?: string | string[];
    icon?: string;
  }>
): Pick<HostedSettings, "groups" | "pages"> {
  return {
    groups,
    pages: pages.map(page => ({
      plugin: "@acme/x",
      group: page.group,
      groupLabel: groups.find(g => g.id === page.group)?.label ?? page.group,
      label: page.label ?? page.path,
      href: `/admin/settings/${page.group}/${page.path}`,
      component: `@acme/x/admin#${page.path}`,
      order: 100,
      ...(page.icon === undefined ? {} : { icon: page.icon }),
      ...(page.requiredPermission === undefined
        ? {}
        : { requiredPermission: page.requiredPermission }),
    })),
  };
}

/**
 * Core's panel with no AI group of its own, so "ai" below stands for any new
 * group a plugin brings. Core's group and the pages joining it are the last
 * block's.
 */
const WITHOUT_AI = settingsNavFor(undefined);
const settingsNavWithHosted = (pages: ReturnType<typeof hosted>) =>
  placeHosted(pages, WITHOUT_AI);

const groupIds = (nav: readonly { id: string }[]) => nav.map(group => group.id);

describe("settingsNavWithHosted", () => {
  it("places a new group after the group it names, before the next core one", () => {
    const nav = settingsNavWithHosted(
      hosted(
        [{ id: "ai", label: "AI", after: "people" }],
        [{ group: "ai", path: "models", label: "Models" }]
      )
    );
    expect(groupIds(nav)).toEqual(["site", "people", "ai", "developers"]);
    const ai = nav.find(group => group.id === "ai");
    expect(ai?.label).toBe("AI");
    expect(ai?.items.map(item => [item.label, item.href])).toEqual([
      ["Models", "/admin/settings/ai/models"],
    ]);
  });

  it("places a group that names no place, or one the panel lacks, after core's last group", () => {
    const nav = settingsNavWithHosted(
      hosted(
        [
          { id: "tools", label: "Tools" },
          { id: "extras", label: "Extras", after: "missing" },
        ],
        [
          { group: "tools", path: "keys" },
          { group: "extras", path: "more" },
        ]
      )
    );
    expect(groupIds(nav)).toEqual([
      "site",
      "people",
      "developers",
      "tools",
      "extras",
    ]);
  });

  it("places a group after another hosted group, and keeps groups in a ring", () => {
    const nav = settingsNavWithHosted(
      hosted(
        [
          { id: "second", label: "Second", after: "first" },
          { id: "first", label: "First", after: "site" },
          { id: "ring-a", label: "A", after: "ring-b" },
          { id: "ring-b", label: "B", after: "ring-a" },
        ],
        []
      )
    );
    expect(groupIds(nav)).toEqual([
      "site",
      "first",
      "second",
      "people",
      "developers",
      "ring-a",
      "ring-b",
    ]);
  });

  it("places a group after a hosted group declared later and anchored nowhere, as across plugins", () => {
    const nav = settingsNavWithHosted(
      hosted(
        [
          { id: "second", label: "Second", after: "first" },
          { id: "first", label: "First" },
          { id: "third", label: "Third", after: "second" },
        ],
        []
      )
    );
    expect(groupIds(nav)).toEqual([
      "site",
      "people",
      "developers",
      "first",
      "second",
      "third",
    ]);
  });

  it("lists a page in a core group after core's own destinations, which keep their order", () => {
    const nav = settingsNavWithHosted(
      hosted(
        [{ id: "people", label: "People" }],
        [{ group: "people", path: "teams", label: "Teams" }]
      )
    );
    const people = nav.find(group => group.id === "people");
    const core = WITHOUT_AI.find(group => group.id === "people");
    expect(people?.items.map(item => item.label)).toEqual([
      ...(core?.items.map(item => item.label) ?? []),
      "Teams",
    ]);
    // Core's own groups are otherwise unchanged.
    expect(nav).toHaveLength(WITHOUT_AI.length);
  });

  it("leaves core's panel as it is when no plugin hosts a page", () => {
    expect(settingsNavWithHosted({ groups: [], pages: [] })).toEqual(
      WITHOUT_AI.map(group => ({ ...group, items: [...group.items] }))
    );
  });
});

describe("a hosted page's item", () => {
  const nav = settingsNavWithHosted(
    hosted(
      [{ id: "ai", label: "AI", after: "people" }],
      [
        {
          group: "ai",
          path: "models",
          label: "Models",
          requiredPermission: "manage-ai",
        },
        {
          group: "ai",
          path: "usage",
          label: "Usage",
          requiredPermission: ["manage-ai", "read-ai-usage"],
        },
        { group: "ai", path: "apps", label: "Apps" },
      ]
    )
  );
  const aiItems = (access: SettingsNavAccess) =>
    visibleSettingsNav(access, nav)
      .find(group => group.id === "ai")
      ?.items.map(item => item.label);

  it("is shown to a reader holding the permission its route asks, any one of a list", () => {
    expect(aiItems(holding("manage-ai"))).toEqual(["Models", "Usage", "Apps"]);
    expect(aiItems(holding("read-ai-usage"))).toEqual(["Usage", "Apps"]);
  });

  it("is shown to every signed-in reader when its route asks nothing", () => {
    expect(aiItems(holding())).toEqual(["Apps"]);
  });

  it("drops its group from the panel when the reader may open none of its pages", () => {
    const only = settingsNavWithHosted(
      hosted(
        [{ id: "ai", label: "AI" }],
        [{ group: "ai", path: "models", requiredPermission: "manage-ai" }]
      )
    );
    expect(groupIds(visibleSettingsNav(holding(), only))).not.toContain("ai");
  });

  it("draws the icon it names, and the plugin package where it names none the admin has", () => {
    const icons = settingsNavWithHosted(
      hosted(
        [{ id: "ai", label: "AI" }],
        [
          { group: "ai", path: "models", icon: "Key" },
          { group: "ai", path: "usage", icon: "NoSuchIcon" },
        ]
      )
    ).find(group => group.id === "ai")?.items;
    expect(icons?.[0]?.icon).not.toBe(icons?.[1]?.icon);
    expect(icons?.[1]?.icon).toBe(
      settingsNavWithHosted(
        hosted([{ id: "ai", label: "AI" }], [{ group: "ai", path: "x" }])
      ).find(group => group.id === "ai")?.items[0]?.icon
    );
  });
});

describe("where a reader who may open only a hosted page is sent", () => {
  const nav = settingsNavWithHosted(
    hosted(
      [{ id: "ai", label: "AI", after: "people" }],
      [{ group: "ai", path: "models", requiredPermission: "manage-ai" }]
    )
  );

  it("is that page, by the rail's landing", () => {
    expect(resolveSettingsLanding(holding("manage-ai"), nav)).toBe(
      "/admin/settings/ai/models"
    );
  });

  it("is core's first destination for a reader who may open it", () => {
    expect(resolveSettingsLanding(everyone, nav)).toBe("/admin/settings");
  });

  it("is offered by the command palette's Settings rows", () => {
    expect(openableSettingsHrefs(holding("manage-ai"), nav)).toEqual(
      new Set(["/admin/settings/ai/models"])
    );
  });
});

describe("whether the rail's Settings entry is a way to a hosted page", () => {
  const ai = hosted(
    [{ id: "ai", label: "AI" }],
    [{ group: "ai", path: "models", requiredPermission: "manage-ai" }]
  );

  it("is so for a reader who may open one, though no core destination", () => {
    expect(
      canOpenHostedSettings(settingsNavWithHosted(ai), holding("manage-ai"))
    ).toBe(true);
  });

  it("is not for a reader the page would refuse, nor where no page is hosted", () => {
    expect(
      canOpenHostedSettings(settingsNavWithHosted(ai), holding("read-settings"))
    ).toBe(false);
    expect(canOpenHostedSettings(WITHOUT_AI, everyone)).toBe(false);
  });

  it("is so for a page in a group core has, which counts as a hosted page", () => {
    const people = hosted(
      [{ id: "people", label: "People" }],
      [{ group: "people", path: "teams", requiredPermission: "manage-teams" }]
    );
    const nav = settingsNavWithHosted(people);
    expect(canOpenHostedSettings(nav, holding("manage-teams"))).toBe(true);
    expect(canOpenHostedSettings(nav, holding("read-users"))).toBe(false);
  });
});

describe("the rail's Settings entry", () => {
  const ai = hosted(
    [{ id: "ai", label: "AI", after: "people" }],
    [{ group: "ai", path: "models", requiredPermission: "manage-ai" }]
  );
  const nav = settingsNavWithHosted(ai);
  const reportItem = {
    label: "Report",
    to: "/admin/plugins/acme/report",
  } as const;

  it("leads a reader who may open only a hosted page to it, before a plugin's menu item", () => {
    expect(
      resolveSettingsEntry({
        access: holding("manage-ai"),
        nav,
        coreReachable: false,
        pluginItems: [reportItem],
      })
    ).toEqual({ href: "/admin/settings/ai/models", pluginReachable: true });
  });

  it("is shown for a hosted page alone, as for a plugin's menu item", () => {
    expect(
      resolveSettingsEntry({
        access: holding("manage-ai"),
        nav,
        coreReachable: false,
        pluginItems: [],
      }).pluginReachable
    ).toBe(true);
  });

  it("leads a reader with neither core nor a hosted page to the plugin's menu item", () => {
    expect(
      resolveSettingsEntry({
        access: holding(),
        nav,
        coreReachable: false,
        pluginItems: [reportItem],
      })
    ).toEqual({ href: "/admin/plugins/acme/report", pluginReachable: true });
  });

  it("offers no plugin's way in where the reader may open none", () => {
    expect(
      resolveSettingsEntry({
        access: holding(),
        nav,
        coreReachable: false,
        pluginItems: [],
      })
    ).toEqual({ href: "/admin/settings", pluginReachable: false });
  });
});

describe("the pages the AI plugins host, with core's AI access page", () => {
  const plugins = hosted(
    [{ id: "ai", label: "AI", after: "people" }],
    [
      {
        group: "ai",
        path: "models",
        label: "Models",
        requiredPermission: "manage-ai",
      },
    ]
  );
  const on = placeHosted(plugins, settingsNavFor(false));

  it("join core's one group, after Access", () => {
    expect(groupIds(on)).toEqual(["site", "people", "ai", "developers"]);
    expect(on[2].items.map(item => item.label)).toEqual(["Access", "Models"]);
  });

  it("leave Access to a reader who may open none of them", () => {
    const seen = visibleSettingsNav(holding(), on).flatMap(g => g.items);
    expect(seen.map(item => item.label)).toEqual(["Access"]);
  });

  it("are not listed while AI is turned off, whichever plugin hosts them: one line stands there", () => {
    const off = placeHosted(plugins, settingsNavFor(true));
    expect(groupIds(off)).toEqual(["site", "people", "ai", "developers"]);
    expect(off[2]).toMatchObject({ items: [], absent: AI_TURNED_OFF_LINE });
    expect(openableSettingsHrefs(everyone, off)).not.toContain(
      "/admin/settings/ai/models"
    );
  });

  it("are a way into Settings for a reader who may open one while AI is on alone", () => {
    const entry = (
      nav: ReturnType<typeof settingsNavFor>,
      pluginItems: Parameters<typeof resolveSettingsEntry>[0]["pluginItems"]
    ) =>
      resolveSettingsEntry({
        access: holding("manage-ai"),
        nav,
        coreReachable: false,
        pluginItems,
      });
    const off = placeHosted(plugins, settingsNavFor(true));
    const report = { label: "Report", to: "/admin/plugins/acme/report" };
    expect(entry(on, [report])).toEqual({
      href: "/admin/settings/ai/models",
      pluginReachable: true,
    });
    // Nothing in the panel is theirs then: no entry, or the menu item's.
    expect(entry(off, []).pluginReachable).toBe(false);
    expect(entry(off, [report])).toEqual({
      href: "/admin/plugins/acme/report",
      pluginReachable: true,
    });
  });

  it("bring a reader who holds nothing into Settings, onto Access, while AI is on alone", () => {
    const entry = (nav: ReturnType<typeof settingsNavFor>) =>
      resolveSettingsEntry({
        access: holding(),
        nav,
        coreReachable: false,
        pluginItems: [{ label: "Report", to: "/admin/plugins/acme/report" }],
      }).href;
    expect(entry(on)).toBe("/admin/settings/ai/access");
    // The control: with AI off, only the plugin's menu item is theirs.
    expect(entry(placeHosted(plugins, settingsNavFor(true)))).toBe(
      "/admin/plugins/acme/report"
    );
  });
});
