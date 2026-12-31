/**
 * The groups and pages a plugin hosts in Settings reach a plugin through the
 * SDK as core declares them, from the package root and from `./admin` alike,
 * and on `contributes.admin`.
 */
import { expectTypeOf } from "vitest";

import type {
  PluginAdminContributions,
  PluginSettingsGroup,
  PluginSettingsPage,
} from "@nextlyhq/plugin-sdk";
import type * as AdminEntry from "@nextlyhq/plugin-sdk/admin";

// One type, whichever entry a plugin imports it from.
expectTypeOf<
  [AdminEntry.PluginSettingsGroup, AdminEntry.PluginSettingsPage]
>().toEqualTypeOf<[PluginSettingsGroup, PluginSettingsPage]>();

// Declared under `contributes.admin`, each a list.
expectTypeOf<
  Required<Pick<PluginAdminContributions, "settingsGroups" | "settingsPages">>
>().toEqualTypeOf<{
  settingsGroups: PluginSettingsGroup[];
  settingsPages: PluginSettingsPage[];
}>();

// A group and a page as a plugin writes them, every optional field set.
const group = { id: "billing", label: "Billing", after: "people" };
const page = {
  group: "billing",
  path: "plans",
  label: "Plans",
  component: "@acme/plugin/admin#Plans",
  icon: "CreditCard",
  order: 10,
  requiredPermission: "manage-billing",
};
expectTypeOf(group).toExtend<PluginSettingsGroup>();
expectTypeOf(page).toExtend<PluginSettingsPage>();

// A page names its group: one without it is no page.
const { group: _group, ...ungrouped } = page;
expectTypeOf(ungrouped).not.toExtend<PluginSettingsPage>();
