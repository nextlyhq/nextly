/**
 * Where a plugin's admin items go, as its config declares it: a place per
 * menu item and per page, from a closed list with no Plugins place in it; the
 * plugin's own placement for the rest; its main and settings pages; and a
 * site's override for one item.
 *
 * Each `@ts-expect-error` below is paired with a `not.toExtend` assertion the
 * checker evaluates, so a directive left satisfied by some other error on its
 * line does not stand as the only evidence of a refusal.
 */
import { expectTypeOf } from "vitest";

import type {
  PluginItemOverride,
  PluginOverride,
} from "../shared/types/config";

import type {
  PluginAdminPage,
  PluginMenuItemFields,
  PluginNavSection,
} from "./admin-contributions";
import type { AdminPlacement } from "./admin-placement";
import type { PluginAdminConfig } from "./plugin-context";

// The places, the same list for an item, a page and the plugin as a whole.
expectTypeOf<PluginNavSection>().toEqualTypeOf<
  "standalone" | "collections" | "singles" | "users" | "settings" | "none"
>();
expectTypeOf<AdminPlacement>().toEqualTypeOf<PluginNavSection>();
expectTypeOf<PluginMenuItemFields["section"]>().toEqualTypeOf<
  PluginNavSection | undefined
>();
expectTypeOf<PluginAdminPage["section"]>().toEqualTypeOf<
  PluginNavSection | undefined
>();
expectTypeOf<PluginAdminConfig["placement"]>().toEqualTypeOf<
  AdminPlacement | undefined
>();

// There is no Plugins place, for an item or for the plugin.
expectTypeOf<"plugins">().not.toExtend<PluginNavSection>();
const item: PluginMenuItemFields = {
  label: "Reports",
  to: "/admin/plugins/acme-reports/overview",
  // @ts-expect-error -- "plugins" is not a place any more.
  section: "plugins",
};
void item;

// A place per item, beside the plugin's own.
const config: PluginAdminConfig = {
  placement: "standalone",
  landing: "/admin/plugins/acme-reports/overview",
  settingsPage: "/admin/plugins/acme-reports/settings",
};
void config;
const settingsItem: PluginMenuItemFields = {
  label: "Report settings",
  to: "/admin/plugins/acme-reports/settings",
  section: "settings",
};
void settingsItem;

// The main and settings marks are addresses, one each.
expectTypeOf<PluginAdminConfig["landing"]>().toEqualTypeOf<
  string | undefined
>();
expectTypeOf<PluginAdminConfig["settingsPage"]>().toEqualTypeOf<
  string | undefined
>();

// A site's override, for the whole plugin and for one item by its address.
expectTypeOf<PluginOverride["items"]>().toEqualTypeOf<
  Record<string, PluginItemOverride> | undefined
>();
expectTypeOf<PluginItemOverride>().toEqualTypeOf<{
  placement?: AdminPlacement;
  order?: number;
}>();
expectTypeOf<{ placement: "plugins" }>().not.toExtend<PluginItemOverride>();
const override: PluginOverride = {
  placement: "settings",
  items: {
    "/admin/plugins/acme-reports/settings": { placement: "standalone" },
  },
};
void override;
