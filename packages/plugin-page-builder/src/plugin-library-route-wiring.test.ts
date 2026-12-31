/**
 * Whether installing the plugin actually serves the pattern library, and the
 * component library beside it.
 *
 * `library-route.test.ts` exercises the reads directly, so every one of its
 * assertions passes with a route deleted from `contributes.routes` — the
 * module would be perfectly correct and never mounted, and the insert panel
 * would ask for a path that answers 404. An author would see an empty Patterns
 * tier on a site with a full library, or every component drawn as a
 * placeholder, with no error anywhere.
 *
 * These are the assertions that fail when the wiring is absent.
 *
 * @module plugin-library-route-wiring.test
 */
import { describe, expect, it } from "vitest";

import type { PluginRoutePermissionScope as PermissionScope } from "@nextlyhq/plugin-sdk";

import { COMPONENTS_SLUG } from "./collections/components";
import { PAGES_SLUG } from "./collections/pages";
import { PATTERNS_SLUG } from "./collections/patterns";

import {
  COMPONENT_LIBRARY_ROUTE_PATH,
  LIBRARY_ROUTE_PATH,
} from "./library-contract";
import { componentLibraryAdmission } from "./library-route";
import { pageBuilder } from "./plugin";
import {
  mayReadForBuilderDrawing,
  type SiteStyleRouteContext,
} from "./site-style-route";

describe("the library route is contributed, not merely written", () => {
  const routes = pageBuilder().contributes?.routes ?? [];
  const library = routes.find(route => route.path === LIBRARY_ROUTE_PATH);

  it("is mounted at the path the panel will ask for", () => {
    expect(library).toBeDefined();
    expect(library?.method).toBe("GET");
  });

  it("is NOT public", () => {
    // A plugin route is authenticated unless it opts out, so this asserts the
    // opt-out is absent rather than that a flag is set. The library is every
    // saved pattern on the site; an anonymous read of it is a content leak.
    expect(library?.public).not.toBe(true);
  });

  it("demands a permission that follows a renamed collection", () => {
    // Pinned as a MOVING slug rather than as "some permission is declared".
    // A fixed one would name a grant nobody on a renamed install was seeded,
    // which is why this route carried none at all and any authenticated caller
    // could enumerate the library. See the save route's twin of this test.
    const required = library?.requiredPermission;
    expect(typeof required).toBe("function");

    const renamed = (required as (scope: PermissionScope) => string)({
      plugin: "@nextlyhq/plugin-page-builder",
      collection: (declared, action) =>
        `${action}-${declared === PATTERNS_SLUG ? "host_patterns" : declared}`,
      single: (declared, action) => `${action}-${declared}`,
    });
    expect(renamed).toBe("read-host_patterns");
  });
});

describe("the component library route is contributed beside it", () => {
  const routes = pageBuilder().contributes?.routes ?? [];
  const components = routes.find(
    route => route.path === COMPONENT_LIBRARY_ROUTE_PATH
  );

  it("is mounted at the path the editor asks for, is NOT public, and judges each caller", () => {
    expect(components).toBeDefined();
    expect(components?.method).toBe("GET");
    expect(components?.public).not.toBe(true);
    // No single permission at the gate: the handler asks, before any read.
    expect(components?.checksAccess).toBe(true);
  });
});

/**
 * A caller holding exactly `grants` (`action-resource`), on a host that
 * renamed the plugin's components collection to `host_components`.
 */
function asking(grants: readonly string[]): SiteStyleRouteContext & {
  asked: string[];
} {
  const asked: string[] = [];
  return {
    asked,
    config: { singles: [] },
    self: {
      collections: { [COMPONENTS_SLUG]: "host_components" },
      singles: {},
    },
    caller: {
      can: async (action, resource) => {
        asked.push(`${action}-${resource}`);
        return grants.includes(`${action}-${resource}`);
      },
    },
    services: {
      collections: {
        listCollections: async () => ({
          data: [],
          pagination: { hasMore: false },
        }),
      },
      singles: { list: async () => ({ data: [], total: 0 }) },
    },
  };
}

/** The shared drawing admission, as the plugin's wiring hands it in. */
const drawing =
  (store: { collection?: string }) =>
  (ctx: SiteStyleRouteContext): Promise<boolean> =>
    mayReadForBuilderDrawing(ctx, store);

describe("who the component library answers, and how", () => {
  it("answers as themselves whoever may read the components collection, under the host's rename", async () => {
    // Its own question, not the pattern route's. A role that may read
    // components and not patterns would otherwise be refused the definitions
    // its pages are drawn from, and every instance would render as a
    // placeholder.
    expect(
      await componentLibraryAdmission(
        asking(["read-host_components"]),
        {},
        drawing({})
      )
    ).toBe("own");
  });

  it("asks about a CONFIGURED store literally, even when its name collides with the plugin's own", async () => {
    // A configured store is read by its own slug, so it is asked by it too:
    // the renamed permission says nothing about the store actually read.
    const store = { collection: COMPONENTS_SLUG };
    expect(
      await componentLibraryAdmission(
        asking([`read-${COMPONENTS_SLUG}`]),
        store
      )
    ).toBe("own");
    expect(
      await componentLibraryAdmission(
        asking(["read-host_components"]),
        store,
        drawing(store)
      )
    ).toBeNull();
  });

  it("asks about the collection the plugin was told components live in", async () => {
    const store = { collection: "site_components" };
    expect(
      await componentLibraryAdmission(
        asking(["read-site_components"]),
        store,
        drawing(store)
      )
    ).toBe("own");
  });

  it("answers the published definitions to someone who may only read pages", async () => {
    expect(
      await componentLibraryAdmission(
        asking([`read-${PAGES_SLUG}`]),
        {},
        drawing({})
      )
    ).toBe("published");
  });

  it("refuses someone who may read neither the components nor anything the builder opens", async () => {
    expect(
      await componentLibraryAdmission(asking(["read-media"]), {}, drawing({}))
    ).toBeNull();
  });
});
