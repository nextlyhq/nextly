/**
 * The groups and pages plugins host in Settings, as the admin draws them:
 * read from each enabled plugin's `settingsGroups` and `settingsPages` in
 * admin-meta, joined by group id, with the addresses the router opens them at.
 *
 * The Settings menu, the route registry, the trail and the page shown for an
 * address no installed plugin hosts all read this one reduction, so the menu
 * never offers a page the router does not open, and the trail names a page's
 * group as the menu heads it.
 *
 * @module lib/plugins/hosted-settings
 */
import { pluginSettingsPageAddress } from "nextly/config";

import { ROUTES } from "@admin/constants/routes";
import type {
  PluginMetadata,
  PluginSettingsGroupMeta,
  PluginSettingsPageMeta,
} from "@admin/types/branding";

/** Where every page hosted in Settings sits, ahead of its group. */
const SETTINGS_PREFIX = `${ROUTES.SETTINGS}/`;

/** The form a group id and a page path take, as start-up checks them. */
const SEGMENT = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/**
 * The first segment after `/admin/settings/` of every address the admin's
 * own Settings pages use (`email`, `api-keys`, …), read off the route table.
 *
 * A plugin group under one of these would put its pages at, or beside, a core
 * page's address, so such a group is not hosted. Derived rather than listed,
 * so a Settings page added to the table is protected by being added.
 */
export const CORE_SETTINGS_SEGMENTS: ReadonlySet<string> = new Set(
  Object.values(ROUTES)
    .filter(route => route.startsWith(SETTINGS_PREFIX))
    .map(route => route.slice(SETTINGS_PREFIX.length).split("/")[0])
);

/** A group as the admin heads it, from the plugin that declared it first. */
export interface HostedSettingsGroup {
  id: string;
  /** Core's heading where core's menu has a group of this id. */
  label: string;
  after?: string;
}

/** A page as the admin lists, routes and trails it. */
export interface HostedSettingsPage {
  /** The name of the plugin that hosts it. */
  plugin: string;
  group: string;
  /** The heading its group is drawn under, as the menu draws it. */
  groupLabel: string;
  label: string;
  /** `/admin/settings/<group>/<path>`. */
  href: string;
  component: string;
  icon?: string;
  order: number;
  requiredPermission?: string | string[];
}

export interface HostedSettings {
  /** The groups plugins declared, in the order they were first declared. */
  readonly groups: readonly HostedSettingsGroup[];
  /** Every hosted page, in each group's order: by `order`, then as declared. */
  readonly pages: readonly HostedSettingsPage[];
}

/** A page's sort order when it names none, as a plugin menu item's is. */
const DEFAULT_ORDER = 100;

/** A core Settings group, as far as a hosted group can join it. */
export interface CoreSettingsGroup {
  readonly id: string;
  readonly label: string;
}

/**
 * The groups and pages `plugins` host in Settings.
 *
 * - A group is declared by the first plugin naming its id; a later plugin's
 *   pages join it under that heading. Where `coreGroups` has the id, core's
 *   heading is used, and core decides the group's place.
 * - A group under an address core's own pages use is left out, with its pages.
 * - A page is hosted only in a group its own plugin declares, as start-up
 *   requires; one that is not, or that reached the admin malformed, is left
 *   out rather than drawn somewhere it did not ask to be.
 */
export function hostedSettings(
  plugins: readonly PluginMetadata[] | undefined,
  coreGroups: readonly CoreSettingsGroup[]
): HostedSettings {
  const coreLabels = new Map(coreGroups.map(group => [group.id, group.label]));
  const groups = new Map<string, HostedSettingsGroup>();
  const pages: HostedSettingsPage[] = [];
  for (const plugin of plugins ?? []) {
    const own = declareGroups(plugin, groups, coreLabels);
    for (const page of plugin.settingsPages ?? []) {
      const group = groups.get(page.group);
      if (group !== undefined && own.has(page.group)) {
        const hosted = hostedPage(plugin.name, page, group);
        if (hosted !== undefined) pages.push(hosted);
      }
    }
  }
  // A stable sort, so pages of one order keep the order they were declared in.
  pages.sort((a, b) => a.order - b.order);
  return { groups: [...groups.values()], pages };
}

/**
 * Adds the groups `plugin` declares that `groups` has not met yet, headed by
 * core where core has the id, and answers every id the plugin may host pages
 * in: each it declares that can be hosted.
 */
function declareGroups(
  plugin: PluginMetadata,
  groups: Map<string, HostedSettingsGroup>,
  coreLabels: ReadonlyMap<string, string>
): Set<string> {
  const own = new Set<string>();
  for (const group of plugin.settingsGroups ?? []) {
    if (!isHostableGroup(group)) continue;
    own.add(group.id);
    if (groups.has(group.id)) continue;
    groups.set(group.id, {
      id: group.id,
      label: coreLabels.get(group.id) ?? group.label,
      ...(group.after === undefined ? {} : { after: group.after }),
    });
  }
  return own;
}

/** A page as hosted in `group`, or `undefined` for a path the router can't open. */
function hostedPage(
  plugin: string,
  page: PluginSettingsPageMeta,
  group: HostedSettingsGroup
): HostedSettingsPage | undefined {
  if (!SEGMENT.test(page.path)) return undefined;
  return {
    plugin,
    group: page.group,
    groupLabel: group.label,
    label: page.label,
    href: pluginSettingsPageAddress(page.group, page.path),
    component: page.component,
    ...(page.icon === undefined ? {} : { icon: page.icon }),
    order: page.order ?? DEFAULT_ORDER,
    ...(page.requiredPermission === undefined
      ? {}
      : { requiredPermission: page.requiredPermission }),
  };
}

/** Whether a group can be hosted: a well-formed id no core page's address uses. */
function isHostableGroup(group: PluginSettingsGroupMeta): boolean {
  return SEGMENT.test(group.id) && !CORE_SETTINGS_SEGMENTS.has(group.id);
}

/**
 * The group an address names when it has the shape of a page hosted in
 * Settings, `/admin/settings/<group>/<path>`, under a group core's own pages
 * do not use; `undefined` for any other address. Says nothing about whether a
 * plugin hosts a page there.
 */
export function hostedSettingsGroupOf(pathname: string): string | undefined {
  if (!pathname.startsWith(SETTINGS_PREFIX)) return undefined;
  const [group = "", ...rest] = pathname
    .slice(SETTINGS_PREFIX.length)
    .split("/");
  if (!SEGMENT.test(group) || CORE_SETTINGS_SEGMENTS.has(group)) {
    return undefined;
  }
  return rest.some(Boolean) ? group : undefined;
}
