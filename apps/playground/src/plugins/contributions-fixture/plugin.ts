/**
 * A fixture plugin that exists to exercise plugin contributions in the
 * playground: the admin's handling of them, its screenshots, and the browser
 * test of a plugin extending a page. The browser tests of contributions, and
 * each contribution kind as it is added, use this fixture rather than one of
 * their own.
 *
 * Registered only on the e2e suite's own server (`NEXTLY_E2E_STYLE_FIXTURE`),
 * like the other test fixtures, so a contributor's admin shows none of it.
 * Minimal and inert by design all the same: no tables, routes, jobs, hooks or
 * seed writes. Its one proxy handler sets a header naming the fixture on every
 * page the site's Proxy lets through, which the production browser test reads
 * on a prerendered page. It declares one entry-list
 * filter on Posts, which appears in the list's Filter menu and changes nothing
 * until someone chooses it, and contributions to admin places: a block on the
 * dashboard; on a Post's edit page a block, a block behind `update-posts`, a
 * tab and a side panel section; on Posts' list a block, a field column, a
 * column the plugin draws, a row action on drafts and a bulk action; a
 * replacement of the edit page's `editor` scoped to an e2e-only collection;
 * and a page in Settings, in a group of its own after People.
 * Each draws a component from `components.tsx`, which `admin.tsx` registers:
 * the committed component map is written with the fixture off, so it does not
 * import them. Every label names it a fixture, so nothing reads as product.
 */
import { definePlugin } from "@nextlyhq/plugin-sdk";

import {
  ACTION_DIALOG,
  BLOCK,
  CELL,
  GATED_BLOCK,
  REPLACEMENT,
  SECTION,
  SETTINGS_PAGE,
  TAB,
} from "./constants";

export const contributionsFixturePlugin = definePlugin({
  name: "contributions-fixture",
  version: "0.0.0",
  nextly: "*",
  contributes: {
    admin: {
      filters: [
        {
          name: "contributions-fixture.excerpt",
          label: "Fixture: excerpt",
          collections: ["posts"],
          options: [
            {
              value: "with",
              label: "With an excerpt",
              where: { excerpt: { exists: true } },
            },
            {
              value: "without",
              label: "Without an excerpt",
              where: { excerpt: { exists: false } },
            },
          ],
        },
      ],
      contributions: [
        {
          id: "contributions-fixture.block",
          kind: "block",
          place: "dashboard",
          component: BLOCK,
        },
        // A Post's edit page: a block, and beside it one behind a permission,
        // so what a reader without it is sent can be seen; a tab; a side
        // panel section after the panel's own Details.
        {
          id: "contributions-fixture.edit-block",
          kind: "block",
          place: "collection.edit",
          collections: ["posts"],
          component: BLOCK,
        },
        {
          id: "contributions-fixture.gated-block",
          kind: "block",
          place: "collection.edit",
          collections: ["posts"],
          component: GATED_BLOCK,
          after: "contributions-fixture.edit-block",
          requiredPermission: "update-posts",
        },
        {
          id: "contributions-fixture.tab",
          kind: "tab",
          place: "collection.edit",
          collections: ["posts"],
          label: "Fixture",
          component: TAB,
        },
        {
          id: "contributions-fixture.section",
          kind: "sidebarSection",
          place: "collection.edit",
          collections: ["posts"],
          label: "Fixture",
          component: SECTION,
          after: "details",
        },
        // Posts' list: a block above the list, a field column, a column whose
        // cell the plugin draws from its row, a row action on drafts and a
        // bulk action, each opening a dialog with the rows it was run on.
        {
          id: "contributions-fixture.list-block",
          kind: "block",
          place: "collection.list",
          collections: ["posts"],
          component: BLOCK,
          before: "table",
        },
        {
          id: "contributions-fixture.column",
          kind: "column",
          place: "collection.list",
          collections: ["posts"],
          label: "Fixture: slug",
          field: "slug",
        },
        {
          id: "contributions-fixture.cell",
          kind: "column",
          place: "collection.list",
          collections: ["posts"],
          label: "Fixture",
          component: CELL,
        },
        {
          id: "contributions-fixture.row-action",
          kind: "rowAction",
          place: "collection.list",
          collections: ["posts"],
          label: "Fixture: inspect",
          action: { open: ACTION_DIALOG },
          visibleWhen: { field: "status", equals: "draft" },
        },
        {
          id: "contributions-fixture.bulk-action",
          kind: "bulkAction",
          place: "collection.list",
          collections: ["posts"],
          label: "Fixture: inspect selected",
          action: { open: ACTION_DIALOG },
        },
        // A replacement of a named built-in block, scoped to a collection the
        // playground registers for the browser tests alone, so no page anyone
        // else uses changes: without that collection it applies to nothing.
        {
          id: "contributions-fixture.replacement",
          kind: "block",
          place: "collection.edit",
          collections: ["contribution-stories"],
          component: REPLACEMENT,
          replaces: "editor",
        },
      ],
      // A group of its own in Settings, after People, holding one page, so
      // the panel, the trail and the phone menu can be seen to host it. The
      // page asks a permission the suite's user holds, so the browser test
      // also proves a gated page reaches a reader who may open it.
      settingsGroups: [
        { id: "fixture-settings", label: "Fixture settings", after: "people" },
      ],
      settingsPages: [
        {
          group: "fixture-settings",
          path: "overview",
          label: "Fixture page",
          component: SETTINGS_PAGE,
          requiredPermission: "read-posts",
        },
      ],
    },
    // Answers nothing and only marks the response, so a page served through
    // the Proxy is told apart from one served around it.
    proxy: [
      {
        name: "fixture-header",
        handle: () => ({
          headers: { "x-nextly-proxy-fixture": "contributions-fixture" },
        }),
      },
    ],
  },
});
