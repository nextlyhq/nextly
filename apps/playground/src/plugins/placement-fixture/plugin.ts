/**
 * Two plugins for the browser suite's menu-place spec
 * (`e2e/tests/plugin-menu-places.spec.ts`), registered with the other
 * fixtures when the suite runs.
 *
 * - `placementFixturePlugin` names a place for each of its items: its main
 *   page and a guide in the main menu, as its own item; its settings page
 *   under Settings, behind a permission an editor lacks; and one page each
 *   inside Collections, Singles and Users. It marks its main and settings
 *   pages.
 * - `unplacedFixturePlugin` places itself under Settings, and the site's
 *   override (`nextly.config.ts`) names the retired Plugins place instead, so
 *   neither its hub nor its hidden page gets a menu link and a development
 *   start warns about both. Its hub links to its hidden page. Its third page is drawn on its
 *   own, in the approval page's bar and card (`e2e/tests/plugin-solo-page.spec.ts`), and its
 *   fourth may be framed by nobody (`e2e/tests/plugin-unframed-page.spec.ts`).
 *
 * @module plugins/placement-fixture/plugin
 */
import { definePlugin } from "@nextlyhq/plugin-sdk";

import {
  COMPONENTS,
  MANAGE_PERMISSION,
  PLACED_PAGES,
  PLACED_SLUG,
  READ_PERMISSION,
  UNPLACED_PAGES,
  UNPLACED_SLUG,
  pageHref,
} from "./constants";

const placed = (path: string) => pageHref(PLACED_SLUG, path);
const unplaced = (path: string) => pageHref(UNPLACED_SLUG, path);

export const placementFixturePlugin = definePlugin({
  name: PLACED_SLUG,
  version: "1.0.0",
  nextly: "*",
  admin: {
    placement: "standalone",
    after: "plugins",
    landing: placed(PLACED_PAGES.main),
    settingsPage: placed(PLACED_PAGES.settings),
    appearance: { icon: "MapPin", label: "Places" },
    description: "Exists for the e2e suite: a menu item in each place.",
  },
  contributes: {
    permissions: [
      {
        action: "read",
        resource: "placement-fixture",
        label: "Open the placement fixture",
        presets: ["admin", "editor"],
      },
      {
        action: "manage",
        resource: "placement-fixture",
        label: "Change the placement fixture's settings",
        presets: ["admin"],
      },
    ],
    admin: {
      menu: [
        // In the main menu, by the plugin's own placement.
        {
          label: "Places home",
          to: placed(PLACED_PAGES.main),
          requiredPermission: READ_PERMISSION,
        },
        { label: "Places guide", to: placed(PLACED_PAGES.guide) },
        // Each in a place of its own.
        {
          label: "Places settings",
          to: placed(PLACED_PAGES.settings),
          section: "settings",
          requiredPermission: MANAGE_PERMISSION,
        },
        {
          label: "Places in Collections",
          to: placed(PLACED_PAGES.inCollections),
          section: "collections",
        },
        {
          label: "Places in Singles",
          to: placed(PLACED_PAGES.inSingles),
          section: "singles",
        },
        {
          label: "Places in Users",
          to: placed(PLACED_PAGES.inUsers),
          section: "users",
        },
      ],
      pages: Object.values(PLACED_PAGES).map(path => ({
        path,
        component: COMPONENTS.page,
        ...(path === PLACED_PAGES.main
          ? { requiredPermission: READ_PERMISSION }
          : {}),
        ...(path === PLACED_PAGES.settings
          ? { requiredPermission: MANAGE_PERMISSION }
          : {}),
      })),
    },
  },
});

export const unplacedFixturePlugin = definePlugin({
  name: UNPLACED_SLUG,
  version: "1.0.0",
  nextly: "*",
  admin: {
    placement: "settings",
    description: "Exists for the e2e suite: pages with no place in any menu.",
  },
  contributes: {
    admin: {
      menu: [{ label: "Unplaced hub", to: unplaced(UNPLACED_PAGES.hub) }],
      pages: [
        { path: UNPLACED_PAGES.hub, component: COMPONENTS.hub },
        { path: UNPLACED_PAGES.hidden, component: COMPONENTS.page },
        // Reached from a link alone, so it names no place on purpose.
        {
          path: UNPLACED_PAGES.solo,
          component: COMPONENTS.solo,
          section: "none",
          frame: "solo",
        },
        {
          path: UNPLACED_PAGES.unframed,
          component: COMPONENTS.page,
          section: "none",
          forbidsFraming: true,
        },
      ],
    },
  },
});
