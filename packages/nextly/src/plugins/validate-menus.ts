/**
 * Boot-check of what a plugin's menu items and admin pages name. Throws
 * fail-fast on:
 * - a collection-backed menu item naming a collection its plugin does not
 *   contribute;
 * - a menu item or page whose `requiredPermission` is a list that is empty or
 *   holds anything but permission slugs.
 *
 * A `collection` that no contribution matches is not a cosmetic slip. The
 * serializer derives the item's destination and its read permission from that
 * slug, so a misspelling produces a well-formed path to a list that does not
 * exist and a well-formed gate on a permission the seeder never creates. Every
 * ordinary user then loses the item — indistinguishable from a role lacking
 * access — and every super-admin gets a broken link.
 *
 * An empty list asks for any one of no permissions, which nobody holds, so the
 * admin shows the item or page to no one, a super-admin included. It is as
 * likely meant as "everyone may", and neither reading is safe to guess. An
 * entry that is no slug, as a misspelled constant's `undefined` is in a config
 * written in JavaScript, would reach the admin's check as no text at all and
 * stop its menu from drawing.
 *
 * The check belongs at REGISTRATION for the same reason `validatePluginSlugs`
 * does. Both admin surfaces answer a bad slug with something that looks like a
 * legitimate outcome, so neither can report it; and running it only while
 * serializing admin metadata would let the app boot and then throw on every
 * branding request, which can take the sign-in screen with it. A configuration
 * mistake should stop the process that loaded the configuration.
 *
 * @module plugins/validate-menus
 */
import type { PluginMenuItem } from "./admin-contributions";
import { pluginCollectionSlugs } from "./plugin-admin-meta";
import type { PluginDefinition } from "./plugin-context";
import { resolutionError } from "./resolution-error";

/** Every item in a menu tree, parents and children alike. */
function flatten(items: readonly PluginMenuItem[]): PluginMenuItem[] {
  return items.flatMap(item => [item, ...flatten(item.children ?? [])]);
}

/**
 * Why a `requiredPermission` list cannot be asked, or undefined where it can.
 * Read as unknown values: a config written in JavaScript is held to no type.
 */
function listProblem(required: readonly unknown[]): string | undefined {
  if (required.length === 0) return "an empty list, which nobody holds";
  return required.every(slug => typeof slug === "string" && slug.trim() !== "")
    ? undefined
    : "a list with an entry that is not a permission slug";
}

/** Refuses a menu item or page whose `requiredPermission` list can't be asked. */
function refuseUnusablePermissionLists(plugin: PluginDefinition): void {
  const admin = plugin.contributes?.admin;
  const declared = [
    ...flatten(admin?.menu ?? []).map(item => ({
      what: `a menu item ("${item.label}")`,
      required: item.requiredPermission,
    })),
    ...(admin?.pages ?? []).map(page => ({
      what: `an admin page ("${page.path}")`,
      required: page.requiredPermission,
    })),
  ];
  for (const { what, required } of declared) {
    const problem = Array.isArray(required) ? listProblem(required) : undefined;
    if (problem === undefined) continue;
    throw resolutionError(
      "admin-permission-list-invalid",
      `Plugin "${plugin.name}" has ${what} whose requiredPermission is ${problem}.`,
      { plugin: plugin.name }
    );
  }
}

export function validatePluginMenus(plugins: PluginDefinition[]): void {
  for (const plugin of plugins) {
    refuseUnusablePermissionLists(plugin);
    const menu = plugin.contributes?.admin?.menu;
    if (!menu || menu.length === 0) continue;

    const owned = pluginCollectionSlugs(plugin);

    for (const item of flatten(menu)) {
      // A child is exactly as stranded as a parent, which is why the walk is
      // over the flattened tree rather than the top level.
      if (item.collection === undefined) continue;
      if (owned.includes(item.collection)) continue;

      // Both the offending slug and the ones it could have been: neither is
      // recoverable from the other, and a reader looking at their own typo is
      // exactly the reader who cannot see it.
      throw resolutionError(
        "menu-item-unowned-collection",
        `Plugin "${plugin.name}" has a menu item ("${item.label}") naming ` +
          `collection "${item.collection}", which it does not contribute. ` +
          `Name one of: ${owned.join(", ") || "(none)"}.`,
        { plugin: plugin.name, collection: item.collection, owned }
      );
    }
  }
}
