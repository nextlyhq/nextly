import { describe, expect, it } from "vitest";

import { NO_RAIL_SECTION } from "@admin/constants/nav-sections";
import { ROUTES } from "@admin/constants/routes";
import { pluginSurfaceSection } from "@admin/lib/navigation/section-resolvers";
import {
  clearPluginPages,
  registerPluginPage,
} from "@admin/lib/plugins/plugin-route-registry";
import type { ApiCollection } from "@admin/types/entities";

import { railItemOf } from "../lib/content-rail";
import {
  resolveActiveSection,
  type ActiveSectionContext,
} from "../lib/resolve-section";
import { MAIN_MENU_ITEMS } from "../sidebar-types";

/**
 * A collection carrying only the fields section resolution reads. The rest of
 * `ApiCollection` is filled with inert values so a change to those fields
 * cannot alter what these cases assert.
 */
function collection(
  name: string,
  isPlugin: boolean,
  hidden = false
): ApiCollection {
  return {
    id: name,
    name,
    label: name,
    tableName: name,
    schemaDefinition: { fields: [] },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    admin:
      isPlugin || hidden
        ? { ...(isPlugin && { isPlugin }), ...(hidden && { hidden }) }
        : undefined,
  };
}

/**
 * Defaults chosen so each case states only the input it is about. Placement
 * returns undefined unless a case supplies a map, which is the "no placement
 * declared" state rather than a stand-in for one.
 */
function context(
  overrides: Partial<ActiveSectionContext> = {}
): ActiveSectionContext {
  return {
    pathname: "/admin",
    collections: undefined,
    getCollectionPlacement: () => undefined,
    standalonePlugins: [],
    showBuilder: true,
    ...overrides,
  };
}

function placementFrom(
  map: Record<string, string>
): (c: ApiCollection) => string | undefined {
  return c => map[c.name];
}

describe("resolveActiveSection", () => {
  describe("standalone plugins outrank every shared section", () => {
    it("claims its own rail entry for one of its collections", () => {
      expect(
        resolveActiveSection(
          context({
            pathname: "/admin/collections/tickets",
            collections: [collection("tickets", true)],
            standalonePlugins: [
              {
                name: "@acme/helpdesk",
                placement: "standalone",
                collections: ["tickets"],
              },
            ],
          })
        )
      ).toBe("standalone-acme-helpdesk");
    });

    /**
     * A plugin placed under Collections with one item in the main menu has an
     * entry there, but its collections are listed under Collections, so
     * opening one lights Collections, the panel that lists it.
     */
    it("does not claim a collection its entry does not list, its plugin being placed elsewhere", () => {
      expect(
        resolveActiveSection(
          context({
            pathname: "/admin/collections/tickets",
            collections: [collection("tickets", true)],
            getCollectionPlacement: placementFrom({ tickets: "collections" }),
            standalonePlugins: [
              {
                name: "@acme/helpdesk",
                placement: "collections",
                collections: ["tickets"],
              },
            ],
          })
        )
      ).toBe("collections");
    });

    it("does not claim a collection it does not own", () => {
      expect(
        resolveActiveSection(
          context({
            pathname: "/admin/collections/posts",
            standalonePlugins: [
              { name: "@acme/helpdesk", collections: ["tickets"] },
            ],
          })
        )
      ).toBe("collections");
    });
  });

  /**
   * A plugin with an entry of its own declares four collections: one Content
   * lists and its entry does not (pages), one marked as the plugin's own
   * (tickets), one hidden from Content (drafts), and one its menu links to
   * (parts). Only the first belongs to Content.
   */
  describe("a plugin's collection lights the menu that lists it", () => {
    const site = {
      name: "@acme/site",
      placement: "standalone",
      collections: ["pages", "tickets", "drafts", "parts"],
      menu: [
        { label: "Overview", to: "/admin/plugins/acme-site/overview" },
        { label: "Parts", to: "/admin/collections/parts" },
      ],
    };
    const collections = [
      collection("pages", false),
      collection("tickets", true),
      collection("drafts", false, true),
      collection("parts", false),
      collection("pages-archive", false),
      collection("parts-list", false),
    ];
    const sectionAt = (
      path: string,
      overrides: Partial<ActiveSectionContext> = {}
    ) =>
      resolveActiveSection(
        context({
          pathname: `/admin/collections/${path}`,
          collections,
          standalonePlugins: [site],
          ...overrides,
        })
      );

    it.each(["", "/create", "/42", "/42/versions"])(
      "keeps pages%s in Content, which alone lists it",
      rest => {
        // Fails against claiming every collection the plugin declares: the
        // sidebar then shows a menu that does not list the page it is beside.
        expect(sectionAt(`pages${rest}`)).toBe("collections");
      }
    );

    it.each(["tickets", "drafts", "parts"])(
      "keeps %s in the plugin's own entry, on its list, create form and documents",
      name => {
        for (const rest of ["", "/create", "/42", "/42/versions"]) {
          expect(sectionAt(`${name}${rest}`)).toBe("standalone-acme-site");
        }
      }
    );

    it("reads a link in a branch of the plugin's menu, with or without a query", () => {
      const branch = {
        ...site,
        menu: [
          {
            label: "Library",
            to: "/admin/plugins/acme-site/library",
            children: [
              { label: "Headers", to: "/admin/collections/pages?kind=header" },
            ],
          },
        ],
      };
      expect(sectionAt("pages", { standalonePlugins: [branch] })).toBe(
        "standalone-acme-site"
      );
    });

    it("does not count a link the plugin placed in another menu", () => {
      const elsewhere = {
        ...site,
        menu: [
          {
            label: "Pages",
            to: "/admin/collections/pages",
            section: "collections" as const,
          },
        ],
      };
      expect(sectionAt("pages", { standalonePlugins: [elsewhere] })).toBe(
        "collections"
      );
    });

    it("never takes a collection whose name only starts like the plugin's", () => {
      // Fails against matching the address by its beginning.
      expect(sectionAt("pages-archive")).toBe("collections");
      expect(sectionAt("parts-list")).toBe("collections");
    });

    it("leaves a page in Content while the collections are still being read", () => {
      // The sidebar's outline shows Content until then, so nothing flips to
      // the plugin's menu and back. What the plugin's menu links to is known
      // without them.
      expect(sectionAt("pages", { collections: undefined })).toBe(
        "collections"
      );
      expect(sectionAt("parts", { collections: undefined })).toBe(
        "standalone-acme-site"
      );
    });

    it("leaves a page in Content where the admin's list does not reach it", () => {
      // The sidebar reads one page of collections: on a site with more, a
      // collection past it is not known to be the plugin's own.
      expect(
        sectionAt("pages", { collections: [collection("posts", false)] })
      ).toBe("collections");
    });

    it("leaves every collection in Content on a site with no plugin menus", () => {
      for (const name of ["pages", "parts", "pages-archive"]) {
        expect(sectionAt(name, { standalonePlugins: [] })).toBe("collections");
      }
    });
  });

  describe("a plugin collection is classified by its PLACEMENT, not its URL", () => {
    // Each of these is an ordinary /admin/collections/<name> URL, so a
    // URL-shaped check alone would answer "collections" for all four.
    it.each([
      ["users", "settings"],
      ["settings", "settings"],
      ["collections", "collections"],
      ["singles", "singles"],
    ])("placement %s resolves to %s", (placement, expected) => {
      expect(
        resolveActiveSection(
          context({
            pathname: "/admin/collections/audit-log",
            collections: [collection("audit-log", true)],
            getCollectionPlacement: placementFrom({ "audit-log": placement }),
          })
        )
      ).toBe(expected);
    });

    it("lights no rail entry when its plugin declares no placement", () => {
      expect(
        resolveActiveSection(
          context({
            pathname: "/admin/collections/audit-log",
            collections: [collection("audit-log", true)],
          })
        )
      ).toBe(NO_RAIL_SECTION);
    });

    it.each(["none", "plugins"])(
      "lights no rail entry when its plugin is placed %s",
      placement => {
        expect(
          resolveActiveSection(
            context({
              pathname: "/admin/collections/audit-log",
              collections: [collection("audit-log", true)],
              getCollectionPlacement: placementFrom({ "audit-log": placement }),
            })
          )
        ).toBe(NO_RAIL_SECTION);
      }
    );

    it("leaves a NON-plugin collection to the Collections arm", () => {
      expect(
        resolveActiveSection(
          context({
            pathname: "/admin/collections/posts",
            collections: [collection("posts", false)],
          })
        )
      ).toBe("collections");
    });
  });

  describe("plugin surfaces", () => {
    it.each([
      [ROUTES.PLUGINS, "the installed list"],
      [`${ROUTES.PLUGINS}/some-plugin`, "a plugin detail page"],
      [ROUTES.PLUGIN_BROWSE, "the directory at its own top level"],
    ])("%s resolves to Plugins (%s)", pathname => {
      expect(resolveActiveSection(context({ pathname }))).toBe("plugins");
    });
  });

  describe("the `from` param decides ahead of the URL", () => {
    it.each(["builders", "collections", "singles"])(
      "from=%s wins over the path it was reached from",
      from => {
        expect(
          resolveActiveSection(context({ pathname: ROUTES.MEDIA, from }))
        ).toBe(from);
      }
    );

    it("does NOT override a plugin surface, which is decided earlier", () => {
      expect(
        resolveActiveSection(
          context({ pathname: ROUTES.PLUGINS, from: "collections" })
        )
      ).toBe("plugins");
    });

    it("ignores a repeated param, which the router reports as an array", () => {
      expect(
        resolveActiveSection(
          context({ pathname: ROUTES.MEDIA, from: ["builders", "collections"] })
        )
      ).toBe("media");
    });
  });

  describe("schema-management URLs", () => {
    it("selects Builders while the builder is enabled", () => {
      expect(
        resolveActiveSection(
          context({ pathname: "/admin/builder/collections/posts" })
        )
      ).toBe("builders");
    });

    it.each([
      ["/admin/builder/collections/posts", "collections"],
      ["/admin/builder/singles/homepage", "singles"],
      ["/admin/builder/field-groups/seo", "collections"],
    ])(
      "%s falls back to %s when the builder is hidden",
      (pathname, expected) => {
        expect(
          resolveActiveSection(context({ pathname, showBuilder: false }))
        ).toBe(expected);
      }
    );
  });

  describe("content and settings URLs", () => {
    it.each([
      ["/admin/collections/posts", "collections"],
      ["/admin/singles/homepage", "singles"],
      [ROUTES.MEDIA, "media"],
      ["/admin/users", "settings"],
      ["/admin/security/roles", "settings"],
      [ROUTES.SETTINGS, "settings"],
      [ROUTES.DASHBOARD, "dashboard"],
    ])("%s resolves to %s", (pathname, expected) => {
      expect(resolveActiveSection(context({ pathname }))).toBe(expected);
    });
  });

  describe("a page that belongs to no rail entry", () => {
    it("the person's own account page resolves to no rail section, not Settings or Dashboard", () => {
      // It sits on its own: neither Settings, where it used to land, nor the
      // Dashboard a path no route serves would fall to.
      const section = resolveActiveSection(
        context({ pathname: ROUTES.ACCOUNT })
      );
      expect(section).toBe(NO_RAIL_SECTION);
      expect(railItemOf(section!)).not.toBe("settings");
      expect(MAIN_MENU_ITEMS.map(item => item.id)).not.toContain(
        railItemOf(section!)
      );
    });

    it("a plugin page placed nowhere stands apart too, as the account page does", () => {
      expect(pluginSurfaceSection("none", undefined, "acme")).toBe(
        NO_RAIL_SECTION
      );
      expect(pluginSurfaceSection(undefined, "none", "acme")).toBe(
        NO_RAIL_SECTION
      );
      // The positive control: a place the vocabulary has is kept.
      expect(pluginSurfaceSection("collections", undefined, "acme")).toBe(
        "collections"
      );
    });

    it("a registered plugin page placed nowhere lights no rail entry", () => {
      registerPluginPage({
        slug: "acme",
        path: "hidden",
        component: "@acme/x/admin#Hidden",
        section: pluginSurfaceSection("none", "standalone", "acme"),
      });
      try {
        const section = resolveActiveSection(
          context({ pathname: "/admin/plugins/acme/hidden" })
        );
        expect(section).toBe(NO_RAIL_SECTION);
        expect(MAIN_MENU_ITEMS.map(item => item.id)).not.toContain(
          railItemOf(section!)
        );
      } finally {
        clearPluginPages();
      }
    });
  });

  describe("a path no route serves", () => {
    /**
     * The distinction this whole mechanism exists for. A path nothing serves
     * now resolves to `undefined` — "no route matched" — instead of silently
     * answering Dashboard, which was indistinguishable from a route that
     * genuinely is Dashboard.
     *
     * A route that matched can no longer reach here at all: the route type
     * makes a private route without a section a compile error, so "matched but
     * unclassified" is unrepresentable rather than merely untested.
     */
    it.each([
      ["/admin/some-new-surface", "a surface nobody has added yet"],
      ["/admin/forms", "a path that no route has ever served"],
    ])("%s resolves to undefined, not Dashboard (%s)", pathname => {
      expect(resolveActiveSection(context({ pathname }))).toBeUndefined();
    });
  });
});
