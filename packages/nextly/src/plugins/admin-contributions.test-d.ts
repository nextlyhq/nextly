import { expectTypeOf } from "vitest";

import {
  OVERRIDABLE_DOCUMENT_ACTIONS,
  type ComponentPath,
  type OverridableDocumentAction,
  type PluginAdminContributions,
  type PluginMenuItem,
} from "./admin-contributions";
import type { PluginContributions } from "./contributions";
import { definePlugin } from "./plugin-context";

// contributes.admin is optional and typed as PluginAdminContributions.
expectTypeOf<PluginContributions["admin"]>().toEqualTypeOf<
  PluginAdminContributions | undefined
>();

// 🔴 A plugin adds widgets only under `contributes.dashboard`: neither older key
// is a field. `not.toHaveProperty` is evaluated by the checker, so either key
// coming back fails on its own line, by name, whatever else the file holds.
expectTypeOf<PluginAdminContributions>().not.toHaveProperty("widgets");
expectTypeOf<PluginContributions>().not.toHaveProperty("widgetSources");
// The controls: the same assertion form reads these types, which do have the
// replacement and the admin keys that stay.
expectTypeOf<PluginContributions>().toHaveProperty("dashboard");
expectTypeOf<PluginContributions>().toHaveProperty("admin");
expectTypeOf<PluginAdminContributions>().toHaveProperty("pages");

// ComponentPath is the string-path registry key.
expectTypeOf<ComponentPath>().toEqualTypeOf<string>();

// Menu item shape — no `visible(ctx)` in v1; one level of children.
expectTypeOf<PluginMenuItem>().toMatchTypeOf<{
  label: string;
  to: string;
  icon?: string;
  order?: number;
  requiredPermission?: string | readonly string[];
  children?: PluginMenuItem[];
}>();

// Pages.
expectTypeOf<
  NonNullable<PluginAdminContributions["pages"]>[number]
>().toMatchTypeOf<{
  path: string;
  component: ComponentPath;
  requiredPermission?: string | readonly string[];
}>();

// One slug or a list of them, on an item, its child and a page alike.
const anyOf = ["read-reports", "manage-reports"] as const;
({
  menu: [
    {
      label: "Reports",
      to: "/admin/plugins/acme-x/reports",
      requiredPermission: anyOf,
      children: [
        {
          label: "All",
          to: "/admin/plugins/acme-x/reports",
          requiredPermission: ["read-reports"],
        },
      ],
    },
  ],
  pages: [
    {
      path: "reports",
      component: "@acme/x/admin#Reports",
      requiredPermission: anyOf,
    },
  ],
}) satisfies PluginAdminContributions;

// Settings.
expectTypeOf<
  NonNullable<PluginAdminContributions["settings"]>
>().toMatchTypeOf<{ component: ComponentPath }>();

// Views — keyed by collection slug; six injection points.
expectTypeOf<
  NonNullable<PluginAdminContributions["views"]>[string]
>().toMatchTypeOf<{
  list?: ComponentPath;
  edit?: ComponentPath;
  beforeList?: ComponentPath;
  afterList?: ComponentPath;
  beforeEdit?: ComponentPath;
  afterEdit?: ComponentPath;
}>();

// A plugin can declare contributes.admin via definePlugin.
definePlugin({
  name: "@acme/x",
  version: "1.0.0",
  nextly: ">=0.0.1",
  contributes: {
    admin: {
      menu: [
        {
          label: "Forms",
          to: "/admin/collections/forms",
          icon: "file-text",
          order: 10,
          requiredPermission: "read-forms",
          children: [{ label: "All", to: "/admin/collections/forms" }],
        },
      ],
      pages: [
        {
          path: "reports",
          component: "@acme/x/admin#Reports",
          requiredPermission: "read-reports",
        },
      ],
      settings: { component: "@acme/x/admin#Settings" },
      views: {
        forms: {
          edit: "@acme/x/admin#FormEdit",
          beforeList: "@acme/x/admin#Banner",
        },
      },
    } satisfies PluginAdminContributions,
  },
});

// admin.styles declares precompiled plugin CSS; accepts one path or several.
expectTypeOf<PluginAdminContributions["styles"]>().toEqualTypeOf<
  string | string[] | undefined
>();

// The overridable document actions have ONE statement: the list the boot
// check and the admin read. The union is that list's element type, so an
// action added to one is in the other; the list keeps its literal members
// rather than widening to the union, which is what makes the derivation
// possible at all.
expectTypeOf(OVERRIDABLE_DOCUMENT_ACTIONS).toEqualTypeOf<
  readonly ["delete", "unpublish"]
>();
expectTypeOf<OverridableDocumentAction>().toEqualTypeOf<
  (typeof OVERRIDABLE_DOCUMENT_ACTIONS)[number]
>();
