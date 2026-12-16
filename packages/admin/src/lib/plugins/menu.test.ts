import { describe, expect, it } from "vitest";

import type { PluginMetadata } from "@admin/types/branding";

import {
  firstMenuLink,
  menuItemsMatching,
  resolveVisibleMenuItems,
} from "./menu";

const allow = () => true;

describe("resolveVisibleMenuItems", () => {
  /**
   * A link to one of the plugin's own pages is listed only for a reader the
   * page's own permission lets in, whatever the item itself asks: a menu
   * never offers a page that would refuse the reader. An item asking nothing
   * is the case that separates the two rules.
   */
  it("hides an item, or a child, linking to a page of its plugin the reader may not open", () => {
    const plugins = [
      {
        name: "tools",
        collections: [],
        pages: [
          {
            path: "secret",
            component: "x#Secret",
            requiredPermission: "read-secret",
          },
          { path: "open", component: "x#Open" },
        ],
        menu: [
          { label: "Secret", to: "/admin/plugins/tools/secret?tab=1" },
          {
            label: "Parent",
            to: "/admin/plugins/tools/open",
            children: [
              { label: "Secret child", to: "/admin/plugins/tools/secret" },
              { label: "Open child", to: "/admin/plugins/tools/open#top" },
            ],
          },
        ],
      },
    ] satisfies PluginMetadata[];

    const lacking = resolveVisibleMenuItems(plugins, () => false);
    expect(lacking.map(i => i.label)).toEqual(["Parent"]);
    expect(lacking[0].children?.map(c => c.label)).toEqual(["Open child"]);

    const holding = resolveVisibleMenuItems(
      plugins,
      permission => permission === "read-secret"
    );
    expect(holding.map(i => i.label)).toEqual(["Secret", "Parent"]);
    expect(holding[1].children?.map(c => c.label)).toEqual([
      "Secret child",
      "Open child",
    ]);
  });

  /**
   * A branch is drawn as a button that opens its children, not as a link to
   * its own address, so its children decide whether it is listed: a branch
   * whose own page refuses the reader stays while one of its children opens.
   * Left with no child, it would be drawn as a link to its own page, so then
   * that page decides.
   */
  it("keeps a branch whose own page is refused while a child opens, and drops it when none does", () => {
    const plugins = [
      {
        name: "tools",
        collections: [],
        pages: [
          {
            path: "secret",
            component: "x#Secret",
            requiredPermission: "read-secret",
          },
          { path: "open", component: "x#Open" },
        ],
        menu: [
          {
            label: "Reports",
            to: "/admin/plugins/tools/secret",
            children: [
              { label: "Open child", to: "/admin/plugins/tools/open" },
            ],
          },
          {
            label: "Locked",
            to: "/admin/plugins/tools/secret",
            children: [
              { label: "Locked child", to: "/admin/plugins/tools/secret" },
            ],
          },
        ],
      },
    ] satisfies PluginMetadata[];

    const items = resolveVisibleMenuItems(plugins, () => false);
    expect(items.map(i => i.label)).toEqual(["Reports"]);
    expect(items[0].children?.map(c => c.label)).toEqual(["Open child"]);
  });

  /**
   * An item's own permission is judged with its page's, before a branch is
   * kept for its children: a branch kept for a child the reader may not open
   * would be drawn as a link to its own refused page.
   */
  it("drops a branch whose page is refused and whose only child's item permission the reader lacks", () => {
    const plugins = [
      {
        name: "tools",
        collections: [],
        pages: [
          {
            path: "secret",
            component: "x#Secret",
            requiredPermission: "read-secret",
          },
          { path: "open", component: "x#Open" },
        ],
        menu: [
          {
            label: "Reports",
            to: "/admin/plugins/tools/secret",
            children: [
              {
                label: "Child",
                to: "/admin/plugins/tools/open",
                requiredPermission: "read-child",
              },
            ],
          },
        ],
      },
    ] satisfies PluginMetadata[];

    expect(resolveVisibleMenuItems(plugins, () => false)).toEqual([]);
  });

  /**
   * The route registry keeps the last page declared at a path, so a link is
   * judged by that page's permission, the one the route checks.
   */
  it("judges a link by the last page declared at its path, as the route does", () => {
    const declaring = (pages: PluginMetadata["pages"]) =>
      resolveVisibleMenuItems(
        [
          {
            name: "tools",
            collections: [],
            pages,
            menu: [{ label: "Report", to: "/admin/plugins/tools/report" }],
          },
        ],
        () => false
      ).map(item => item.label);
    expect(
      declaring([
        { path: "report", component: "x#A", requiredPermission: "read-a" },
        { path: "report", component: "x#B" },
      ])
    ).toEqual(["Report"]);
    expect(
      declaring([
        { path: "report", component: "x#A" },
        { path: "report", component: "x#B", requiredPermission: "read-b" },
      ])
    ).toEqual([]);
  });

  it("flattens menus from all plugins and sorts by order (default 100)", () => {
    const plugins = [
      {
        name: "@a/p",
        collections: [],
        menu: [{ label: "B", to: "/b", order: 20 }],
      },
      {
        name: "@a/q",
        collections: [],
        menu: [{ label: "A", to: "/a", order: 10 }],
      },
      { name: "@a/r", collections: [], menu: [{ label: "C", to: "/c" }] }, // default 100
    ] satisfies PluginMetadata[];

    const items = resolveVisibleMenuItems(plugins, allow);
    expect(items.map(i => i.label)).toEqual(["A", "B", "C"]);
  });

  it("keeps one level of children, sorted by order", () => {
    const plugins = [
      {
        name: "@a/p",
        collections: [],
        menu: [
          {
            label: "Parent",
            to: "/p",
            children: [
              { label: "Child-2", to: "/p/2", order: 20 },
              { label: "Child-1", to: "/p/1", order: 10 },
            ],
          },
        ],
      },
    ] satisfies PluginMetadata[];

    const items = resolveVisibleMenuItems(plugins, allow);
    expect(items[0].children?.map(c => c.label)).toEqual([
      "Child-1",
      "Child-2",
    ]);
  });

  it("hides items the user lacks permission for, keeps granted ones", () => {
    const plugins = [
      {
        name: "@a/p",
        collections: [],
        menu: [
          { label: "Forms", to: "/f", requiredPermission: "read-forms" },
          { label: "Secret", to: "/s", requiredPermission: "manage-secret" },
          { label: "Open", to: "/o" },
        ],
      },
    ] satisfies PluginMetadata[];

    const can = (p: string) => p === "read-forms";
    const items = resolveVisibleMenuItems(plugins, can);
    expect(items.map(i => i.label)).toEqual(["Forms", "Open"]);
  });

  it("lists an item naming several permissions for a holder of any one, and for no one else", () => {
    const plugins = [
      {
        name: "@a/p",
        collections: [],
        menu: [
          {
            label: "Settings",
            to: "/admin/plugins/a-p/settings",
            requiredPermission: ["manage-site", "update-style"],
            children: [
              {
                label: "Fonts",
                to: "/f",
                requiredPermission: ["update-style"],
              },
              { label: "Closed", to: "/c", requiredPermission: [] },
            ],
          },
        ],
        // The page the item opens, asking the same two.
        pages: [
          {
            path: "settings",
            component: "@a/p/admin#Settings",
            requiredPermission: ["manage-site", "update-style"],
          },
        ],
      },
    ] satisfies PluginMetadata[];
    const seenBy = (...held: string[]) =>
      resolveVisibleMenuItems(plugins, slug => held.includes(slug)).map(
        item => [item.label, (item.children ?? []).map(child => child.label)]
      );

    expect(seenBy("manage-site")).toEqual([["Settings", []]]);
    expect(seenBy("update-style")).toEqual([["Settings", ["Fonts"]]]);
    expect(seenBy("manage-site", "update-style")).toEqual([
      ["Settings", ["Fonts"]],
    ]);
    expect(seenBy("read-pages")).toEqual([]);
    expect(seenBy()).toEqual([]);
    // Nothing named is not everyone: an empty list is closed to all.
    const everything = resolveVisibleMenuItems(plugins, allow);
    expect(everything[0]?.children?.map(child => child.label)).toEqual([
      "Fonts",
    ]);
  });

  it("hides a child the user cannot access", () => {
    const plugins = [
      {
        name: "@a/p",
        collections: [],
        menu: [
          {
            label: "Parent",
            to: "/p",
            children: [
              { label: "Allowed", to: "/p/a" },
              { label: "Denied", to: "/p/d", requiredPermission: "x" },
            ],
          },
        ],
      },
    ] satisfies PluginMetadata[];

    const items = resolveVisibleMenuItems(plugins, () => false);
    // Parent has no requiredPermission → visible; only the denied child is removed.
    expect(items[0].children?.map(c => c.label)).toEqual(["Allowed"]);
  });

  it("returns an empty list when no plugins or menus", () => {
    expect(resolveVisibleMenuItems(undefined, allow)).toEqual([]);
    expect(
      resolveVisibleMenuItems(
        [{ name: "@a/p", collections: [] }] satisfies PluginMetadata[],
        allow
      )
    ).toEqual([]);
  });
});

describe("resolveVisibleMenuItems — where an item is listed", () => {
  const always = () => true;

  const plugins = [
    {
      name: "@acme/reports",
      collections: [],
      placement: "settings",
      menu: [
        { label: "Reports", to: "/r" },
        { label: "People report", to: "/pr", section: "users" },
        { label: "Own panel", to: "/o", section: "standalone" },
        { label: "Hidden away", to: "/h", section: "none" },
      ],
    },
    {
      name: "@acme/plain",
      collections: [],
      placement: "none",
      menu: [{ label: "Plain", to: "/p" }],
    },
    {
      // From an older server: places since retired.
      name: "@acme/legacy",
      collections: [],
      menu: [
        { label: "Old plugins item", to: "/lp", section: "plugins" },
        { label: "Old media item", to: "/lm", section: "media" },
        { label: "Old dashboard item", to: "/ld", section: "dashboard" },
        { label: "Unplaced", to: "/lu" },
      ],
    },
  ] as unknown as PluginMetadata[];

  const labelsIn = (panel: Parameters<typeof resolveVisibleMenuItems>[2]) =>
    resolveVisibleMenuItems(plugins, always, panel).map(i => i.label);

  it("lists an item under the place its plugin was placed in", () => {
    expect(labelsIn("settings")).toEqual(["Reports"]);
  });

  it("lists an item placed in Users in the Users group, and not in Settings' list", () => {
    expect(labelsIn("users")).toEqual(["People report"]);
    expect(labelsIn("settings")).not.toContain("People report");
  });

  it("lists an item placed standalone in its own plugin's panel alone", () => {
    expect(labelsIn("standalone-acme-reports")).toEqual(["Own panel"]);
    expect(labelsIn("standalone-acme-plain")).toEqual([]);
  });

  it("lists an item placed nowhere in no panel", () => {
    for (const panel of [
      "collections",
      "singles",
      "settings",
      "users",
      "standalone-acme-reports",
      "standalone-acme-plain",
    ] as const) {
      const labels = labelsIn(panel);
      expect(labels, panel).not.toContain("Hidden away");
      expect(labels, panel).not.toContain("Plain");
    }
  });

  it("lists an item naming a retired place, or none from an older server, in no panel", () => {
    const everyPanel = [
      "collections",
      "singles",
      "settings",
      "users",
      "standalone-acme-legacy",
    ] as const;
    const legacy = [
      "Old plugins item",
      "Old media item",
      "Old dashboard item",
      "Unplaced",
    ];
    for (const panel of everyPanel) {
      for (const label of legacy) {
        expect(labelsIn(panel), `${label} in ${panel}`).not.toContain(label);
      }
    }
  });

  it("returns every item the reader may open when no panel is named", () => {
    // Asserts the population the panels are drawn from, so a filter that
    // dropped everything could not pass the cases above vacuously; and the
    // items placed nowhere are in it, for the places that list every item.
    expect(
      resolveVisibleMenuItems(plugins, always)
        .map(item => item.label)
        .sort()
    ).toEqual(
      [
        "Reports",
        "People report",
        "Own panel",
        "Hidden away",
        "Plain",
        "Old plugins item",
        "Old media item",
        "Old dashboard item",
        "Unplaced",
      ].sort()
    );
  });

  it("never lets a place grant what the item's permission withholds", () => {
    const gated = [
      {
        name: "@acme/gated",
        collections: [],
        placement: "users",
        menu: [{ label: "Gated", to: "/g", requiredPermission: "read-g" }],
      },
    ] as unknown as PluginMetadata[];
    expect(resolveVisibleMenuItems(gated, () => false, "users")).toEqual([]);
    expect(
      resolveVisibleMenuItems(gated, p => p === "read-g", "users").map(
        i => i.label
      )
    ).toEqual(["Gated"]);
  });
});

describe("menuItemsMatching", () => {
  const items = [
    { label: "Patterns", to: "/admin/collections/patterns" },
    { label: "Components", to: "/admin/collections/components" },
    {
      label: "Reports",
      to: "/admin/plugins/r/reports",
      children: [
        { label: "Weekly", to: "/admin/plugins/r/weekly" },
        { label: "Monthly", to: "/admin/plugins/r/monthly" },
      ],
    },
  ];

  it("keeps every item for an empty search", () => {
    expect(menuItemsMatching(items, "  ")).toEqual(items);
  });

  it("keeps an item whose label holds the search, ignoring case, with all its children", () => {
    expect(menuItemsMatching(items, "PATT").map(item => item.label)).toEqual([
      "Patterns",
    ]);
    expect(menuItemsMatching(items, "repo")[0]?.children).toHaveLength(2);
  });

  it("keeps a parent for a matching child, with only the children that match", () => {
    const [reports] = menuItemsMatching(items, "week");
    expect(reports?.label).toBe("Reports");
    expect(reports?.children?.map(child => child.label)).toEqual(["Weekly"]);
  });

  it("keeps nothing that does not match", () => {
    expect(menuItemsMatching(items, "layouts")).toEqual([]);
  });
});

describe("firstMenuLink", () => {
  /**
   * A branch is a button that opens its children, so the first link of a
   * list that starts with one is its first child: the address a rail entry
   * landing on it must open, never the branch's own page.
   */
  it("is a branch's first child, and a leaf's own address", () => {
    expect(
      firstMenuLink([
        {
          label: "Reports",
          to: "/admin/plugins/tools/secret",
          children: [{ label: "Open", to: "/admin/plugins/tools/open" }],
        },
      ])
    ).toBe("/admin/plugins/tools/open");
    expect(
      firstMenuLink([{ label: "Leaf", to: "/admin/plugins/tools/leaf" }])
    ).toBe("/admin/plugins/tools/leaf");
    expect(firstMenuLink([])).toBeUndefined();
  });
});
