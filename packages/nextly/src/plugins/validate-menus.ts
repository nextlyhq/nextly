/**
 * Boot-check of what a plugin's menu items and admin pages name. Throws
 * fail-fast on:
 * - a collection-backed menu item naming a collection its plugin does not
 *   contribute;
 * - a menu item or page whose `requiredPermission` is neither a permission
 *   slug nor a list of at least one;
 * - a page hosted in Settings that cannot be hosted
 *   (`validatePluginSettingsPages`).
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
 * likely meant as "everyone may", and neither reading is safe to guess. A
 * config written in JavaScript can hold anything else too: an empty text or
 * `null` reads as nothing required, so everyone would be let in, and a number,
 * an object or a list's `undefined` entry would stop the admin's menu from
 * drawing. A field set to `undefined` is the one slip not caught here: it can't
 * be told apart from a field left out, which lets every signed-in user in.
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
import { validatePluginSettingsPages } from "./validate-settings-pages";

/** Every item in a menu tree, parents and children alike. */
function flatten(items: readonly PluginMenuItem[]): PluginMenuItem[] {
  return items.flatMap(item => [item, ...flatten(item.children ?? [])]);
}

function isSlug(value: unknown): boolean {
  return typeof value === "string" && value.trim() !== "";
}

/**
 * Why a `requiredPermission` cannot be asked, or undefined where it can, or
 * where there is none. Read as an unknown value: a config written in
 * JavaScript is held to no type.
 */
function permissionProblem(required: unknown): string | undefined {
  if (required === undefined) return undefined;
  if (!Array.isArray(required)) {
    return isSlug(required) ? undefined : "not a permission slug";
  }
  if (required.length === 0) return "an empty list, which nobody holds";
  // Copied first: `every` passes over a hole in the list, as `[, "a"]` has.
  return [...required].every(isSlug)
    ? undefined
    : "a list with an entry that is not a permission slug";
}

/** Refuses a menu item or page whose `requiredPermission` can't be asked. */
function refuseUnusablePermissions(plugin: PluginDefinition): void {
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
    ...(admin?.settingsPages ?? []).map(page => ({
      what: `a settings page ("${page.path}")`,
      required: page.requiredPermission,
    })),
  ];
  for (const { what, required } of declared) {
    const problem = permissionProblem(required);
    if (problem === undefined) continue;
    throw resolutionError(
      "admin-permission-list-invalid",
      `Plugin "${plugin.name}" has ${what} whose requiredPermission is ${problem}.`,
      { plugin: plugin.name }
    );
  }
}

/** Whether `declared` is a `forbidsFraming` that says what it does: `true`, or left out. */
const saysWhatItDoes = (declared: unknown): boolean =>
  declared === undefined || declared === true;

/** The first page of `admin` whose `forbidsFraming` nothing would keep, and why. */
function unkeptFramingPromise(
  admin: NonNullable<PluginDefinition["contributes"]>["admin"]
): string | undefined {
  const page = admin?.pages?.find(
    ({ forbidsFraming }) => !saysWhatItDoes(forbidsFraming)
  );
  if (page !== undefined) {
    return `an admin page ("${page.path}") whose forbidsFraming is not \`true\`: set it to \`true\`, or leave it out`;
  }
  const hosted = admin?.settingsPages?.find(each => "forbidsFraming" in each);
  return hosted === undefined
    ? undefined
    : `a settings page ("${hosted.path}") whose forbidsFraming can't be kept there: declare the page under \`contributes.admin.pages\``;
}

/**
 * Refuses `forbidsFraming` where nothing would keep it: on a page hosted in
 * Settings, whose address the headers against framing are not sent for, and as
 * any value but `true`, which a config in JavaScript can hold. Ignored, the
 * page would open and look right, and its author would believe it covered.
 */
function refuseUnkeptFramingPromise(plugin: PluginDefinition): void {
  const unkept = unkeptFramingPromise(plugin.contributes?.admin);
  if (unkept === undefined) return;
  throw resolutionError(
    "admin-page-framing-unkept",
    `Plugin "${plugin.name}" has ${unkept}.`,
    { plugin: plugin.name }
  );
}

export function validatePluginMenus(plugins: PluginDefinition[]): void {
  // The pages plugins host in Settings are menu links and pages in one
  // declaration, so they are checked wherever menus and pages are: at boot
  // and before admin metadata is built.
  validatePluginSettingsPages(plugins);
  for (const plugin of plugins) {
    refuseUnusablePermissions(plugin);
    refuseUnkeptFramingPromise(plugin);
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
