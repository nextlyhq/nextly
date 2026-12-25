/**
 * What the command palette offers a reader: collections, Singles, pages and
 * actions, each only where the reader may open it.
 */
import { describe, expect, it } from "vitest";

import { Settings } from "@admin/components/icons";
import { settingsNavAccess } from "@admin/components/layout/sidebar/lib/has-settings-section";
import type { SettingsNavGroup } from "@admin/components/layout/sidebar/lib/settings-nav";
import type { PluginMetadata } from "@admin/types/branding";
import type { ApiCollection, ApiSingle } from "@admin/types/entities";

import {
  openableSettingsHrefs,
  paletteResults,
  type PaletteSources,
} from "./palette-results";

function collection(name: string, singular: string, plural: string) {
  return {
    name,
    label: plural,
    labels: { singular, plural },
  } as unknown as ApiCollection;
}

function single(slug: string, label: string) {
  return { slug, label } as unknown as ApiSingle;
}

const posts = collection("posts", "Post", "Posts");
const pages = collection("pages", "Page", "Pages");
const authors = collection("authors", "Author", "Authors");
const products = collection("products", "Product", "Products");
const homepage = single("homepage", "Homepage");

/** A plugin that adds a page to the menus, readable with one grant. */
const reportsPlugin = {
  name: "reports",
  menu: [
    {
      label: "Reports",
      to: "/admin/plugins/reports",
      requiredPermission: "read-reports",
    },
  ],
} as unknown as PluginMetadata;

function sources(over: Partial<PaletteSources>): PaletteSources {
  return {
    collections: [],
    singles: [],
    singleHref: s => `/admin/singles/${s.slug}`,
    creatable: [],
    hasPermission: () => false,
    isSuperAdmin: false,
    plugins: [],
    showBuilder: true,
    ...over,
  };
}

const labels = (rows: readonly { label: string }[]) => rows.map(r => r.label);

describe("the palette's results for an admin", () => {
  const admin = paletteResults(
    sources({
      collections: [posts, pages, authors, products],
      singles: [homepage],
      creatable: [posts, products],
      hasPermission: () => true,
      plugins: [reportsPlugin],
    })
  );

  it("lists every collection and Single the Content panel lists, each opening its list or editor", () => {
    expect(admin.collections.map(r => [r.label, r.href])).toEqual([
      ["Posts", "/admin/collections/posts"],
      ["Pages", "/admin/collections/pages"],
      ["Authors", "/admin/collections/authors"],
      ["Products", "/admin/collections/products"],
    ]);
    expect(admin.singles.map(r => [r.label, r.href])).toEqual([
      ["Homepage", "/admin/singles/homepage"],
    ]);
  });

  it("lists the Settings pages, the Builders pages, Account settings and a plugin's page", () => {
    const shown = labels(admin.pages);
    for (const page of [
      "Dashboard",
      "General",
      "Users",
      "Roles",
      "API Keys",
      "Webhooks",
      "Collections",
      "Singles",
      "Field Groups",
      "Account settings",
      "Reports",
    ]) {
      expect(shown).toContain(page);
    }
    // Each page says where it sits, so "Collections" the builder reads apart
    // from a collection.
    expect(admin.pages.find(p => p.label === "Field Groups")?.hint).toBe(
      "Builders"
    );
    expect(admin.pages.find(p => p.label === "General")?.hint).toBe("Settings");
  });

  it('offers "New <type>" for each type they may create, and the help links', () => {
    const actions = labels(admin.actions);
    expect(actions).toEqual(
      expect.arrayContaining([
        "New Post",
        "New Product",
        "Create user",
        "Create role",
        "Open documentation",
        "GitHub",
        "Discord",
      ])
    );
    expect(actions).not.toContain("New Page");
    expect(admin.actions.find(a => a.label === "GitHub")).toMatchObject({
      href: "https://github.com/nextlyhq/nextly",
      external: true,
    });
    expect(admin.actions.find(a => a.label === "New Post")?.href).toBe(
      "/admin/collections/posts/create"
    );
  });
});

describe("the palette's results for a role that reads three collections", () => {
  const reads = new Set(["read-posts", "read-pages", "read-authors"]);
  const three = paletteResults(
    sources({
      collections: [posts, pages, authors],
      creatable: [],
      hasPermission: slug => reads.has(slug),
      plugins: [reportsPlugin],
    })
  );

  it("lists only what they may open: no Settings page, no user or role action, no plugin page they lack", () => {
    expect(labels(three.collections)).toEqual(["Posts", "Pages", "Authors"]);
    const shown = labels(three.pages);
    expect(shown).toContain("Dashboard");
    expect(shown).toContain("Account settings");
    for (const page of ["General", "Users", "Roles", "API Keys", "Reports"]) {
      expect(shown).not.toContain(page);
    }
    const actions = labels(three.actions);
    expect(actions).not.toContain("Create user");
    expect(actions).not.toContain("Create role");
    expect(actions.some(a => a.startsWith("New "))).toBe(false);
  });

  it("leaves the Builders pages out where the site turns the builder off", () => {
    // The control: with the builder on, the same reader has it.
    const on = paletteResults(sources({ showBuilder: true }));
    expect(labels(on.pages)).toContain("Field Groups");
    const off = paletteResults(sources({ showBuilder: false }));
    expect(labels(off.pages)).toContain("Dashboard");
    expect(labels(off.pages)).not.toContain("Field Groups");
  });
});

describe("a Settings page whose route asks more than its link", () => {
  it("is left out for a reader who may see the link but not open the page", () => {
    const nav: SettingsNavGroup[] = [
      {
        id: "developers",
        label: "Developers",
        items: [
          {
            id: "keys",
            label: "Keys",
            icon: Settings,
            href: "/admin/settings/keys",
            gate: { kind: "permission", permission: "read-keys-link" },
            routePermission: "open-keys",
          },
        ],
      },
    ];
    const seesLink = paletteResults(
      sources({ hasPermission: slug => slug === "read-keys-link" }),
      nav
    );
    expect(labels(seesLink.pages)).not.toContain("Keys");
    const opens = paletteResults(
      sources({
        hasPermission: slug =>
          slug === "read-keys-link" || slug === "open-keys",
      }),
      nav
    );
    expect(labels(opens.pages)).toContain("Keys");
  });
});

describe("help links a plugin hides", () => {
  it("leaves out each link a plugin's header.hide names", () => {
    const hider = {
      name: "quiet",
      header: { hide: ["github", "discord"] },
    } as unknown as PluginMetadata;
    const actions = labels(
      paletteResults(sources({ plugins: [hider] })).actions
    );
    expect(actions).toContain("Open documentation");
    expect(actions).not.toContain("GitHub");
    expect(actions).not.toContain("Discord");
  });

  it("leaves out all three where a plugin hides the defaults", () => {
    const hider = {
      name: "bare",
      header: { hideDefaults: true },
    } as unknown as PluginMetadata;
    const actions = labels(
      paletteResults(sources({ plugins: [hider], hasPermission: () => true }))
        .actions
    );
    // The control: the actions are drawn, only the help links are gone.
    expect(actions).toContain("Create user");
    for (const link of ["Open documentation", "GitHub", "Discord"]) {
      expect(actions).not.toContain(link);
    }
  });
});

describe("plugin settings pages", () => {
  const seo = {
    name: "seo",
    enabled: true,
    appearance: { label: "SEO" },
    settings: {},
  } as unknown as PluginMetadata;
  const own = {
    name: "billing",
    enabled: true,
    appearance: { label: "Billing" },
    settings: { permission: "manage-billing" },
  } as unknown as PluginMetadata;

  // A settings manager reaches them through the plugins overview in the
  // menus, so the panel's own links leave them out; the palette still lists
  // them, since it is where the person searches for them by name.
  it("lists every one a settings manager may open", () => {
    const pages = paletteResults(
      sources({
        plugins: [seo, own],
        hasPermission: slug => slug === "update-settings",
      })
    ).pages;
    expect(labels(pages)).toContain("SEO settings");
    expect(labels(pages)).not.toContain("Billing settings");
  });

  it("lists the one a plugin keeps to a role of its own, for that role", () => {
    const pages = paletteResults(
      sources({
        plugins: [seo, own],
        hasPermission: slug => slug === "manage-billing",
      })
    ).pages;
    expect(labels(pages)).toEqual(expect.arrayContaining(["Billing settings"]));
    expect(labels(pages)).not.toContain("SEO settings");
  });
});

describe("plugin menu items that lead away from the admin", () => {
  it("opens an absolute or protocol-relative address natively, not through the admin's router", () => {
    const linker = {
      name: "linker",
      menu: [
        { label: "Status page", to: "https://status.example.com" },
        { label: "Mirror", to: "//mirror.example.com/docs" },
        { label: "Inside", to: "/admin/plugins/linker" },
      ],
    } as unknown as PluginMetadata;
    const pages = paletteResults(
      sources({ plugins: [linker], hasPermission: () => true })
    ).pages;
    const row = (label: string) => pages.find(page => page.label === label);
    expect(row("Status page")?.external).toBe(true);
    expect(row("Mirror")?.external).toBe(true);
    expect(row("Inside")?.external).toBeFalsy();
  });
});

describe("the go-to sequences' destinations", () => {
  it("are the Settings pages the reader may open, by the palette's own rule", () => {
    const none = openableSettingsHrefs(settingsNavAccess(() => false, false));
    expect(none.has("/admin/users")).toBe(false);
    expect(none.has("/admin/security/roles")).toBe(false);
    expect(none.has("/admin/settings")).toBe(false);
    const all = openableSettingsHrefs(settingsNavAccess(() => true, true));
    expect(all.has("/admin/users")).toBe(true);
    expect(all.has("/admin/security/roles")).toBe(true);
    expect(all.has("/admin/settings")).toBe(true);
    // The same rule as the palette's rows, not a second one.
    const reader = (slug: string) => slug === "read-users";
    expect(
      [...openableSettingsHrefs(settingsNavAccess(reader, false))].sort()
    ).toEqual(
      paletteResults(sources({ hasPermission: reader }))
        .pages.filter(page => page.id.startsWith("page:settings:"))
        .map(page => page.href)
        .sort()
    );
  });
});

describe("each row's search value", () => {
  // The palette's list selects rows by value, so two rows sharing one would
  // be selected together and only the first could be chosen by keyboard.
  it("is never shared, even where a Single's name and slug read as a page's", () => {
    const results = paletteResults(
      sources({
        singles: [single("settings", "Account")],
        hasPermission: () => true,
        plugins: [reportsPlugin],
      })
    );
    const values = [
      ...results.collections,
      ...results.singles,
      ...results.pages,
      ...results.actions,
    ].map(row => row.value.toLowerCase());
    expect(new Set(values).size).toBe(values.length);
  });
});

describe("plugins' person's-menu items past the menu's two", () => {
  const menuPlugin = (name: string, item: Record<string, unknown>) =>
    ({
      name,
      collections: [],
      header: {
        place: "menu",
        item: { id: `${name}.user-menu`, icon: "Puzzle", ...item },
      },
    }) as unknown as PluginMetadata;
  const support = menuPlugin("@acme/support", {
    label: "Support desk",
    to: "/admin/plugins/acme-support",
  });
  const status = menuPlugin("@acme/status", {
    label: "Status page",
    to: "https://status.example.com",
  });
  const backup = menuPlugin("@acme/backup", {
    label: "Back up now",
    action: { run: { method: "POST", path: "/backup" } },
  });
  const report = menuPlugin("@acme/report", {
    label: "Report a problem",
    to: "https://report.example.com",
  });
  const movedRows = (plugins: PluginMetadata[]) =>
    paletteResults(sources({ plugins })).actions.filter(row =>
      row.id.startsWith("action:plugin-menu:")
    );

  it("offers none while two or fewer are placed: those stay in the person's menu", () => {
    expect(movedRows([support, status])).toEqual([]);
  });

  it("offers the third and later as actions, in plugin order, after the help links", () => {
    const results = paletteResults(
      sources({ plugins: [support, status, backup, report] })
    );
    expect(labels(results.actions)).toEqual([
      "Open documentation",
      "GitHub",
      "Discord",
      "Back up now",
      "Report a problem",
    ]);
  });

  it("runs an action item as the menu does, and opens a link item where it leads", () => {
    const [action, link] = movedRows([support, status, backup, report]);
    expect(action.pluginAction).toMatchObject({
      plugin: "@acme/backup",
      id: "@acme/backup.user-menu",
      action: { run: { method: "POST", path: "/backup" } },
    });
    expect(action.href).toBeUndefined();
    expect(link.pluginAction).toBeUndefined();
    expect(link.href).toBe("https://report.example.com");
    expect(link.external).toBe(true);
  });

  it("finds a moved item by its plugin's name too", () => {
    const [action] = movedRows([support, status, backup]);
    expect(action.keywords).toContain("@acme/backup");
  });
});

describe("an owners-only Settings page in the palette", () => {
  const settingsHrefs = (over: Partial<PaletteSources>) =>
    paletteResults(sources(over))
      .pages.filter(page => page.id.startsWith("page:settings:"))
      .map(page => page.href);

  it("is offered to an owner, and not to a reader holding every grant who is not one", () => {
    expect(
      settingsHrefs({ hasPermission: () => true, isSuperAdmin: true })
    ).toContain("/admin/settings/plugin-emails");
    const notOwner = settingsHrefs({
      hasPermission: () => true,
      isSuperAdmin: false,
    });
    expect(notOwner).not.toContain("/admin/settings/plugin-emails");
    // The control: that reader is offered the rest of Settings.
    expect(notOwner).toContain("/admin/settings/environments");
  });
});
