/**
 * What the admin calls each booted plugin: the one reading of a plugin's
 * display label, shared by everything core says about a plugin by name (the
 * abandoned-delivery alert, a plugin's email to the site's owners).
 *
 * @module plugins/plugin-label
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

import { isServicesRegistered } from "../di/service-access";
import {
  bootedPlugins,
  getHandlerConfig,
} from "../route-handler/handler-config";

import { definedIn } from "./defined-in";
import { bootNameOf } from "./plugin-consent";
import { pluginAdminSlug } from "./plugin-slug";

/** A booted plugin as the admin shows it: its live name and its label. */
export interface BootedPluginLabel {
  name: string;
  label: string;
}

/**
 * The plugins this site booted with turned on, by name, each with the label
 * the admin shows it by; or `undefined` before anything has booted, when
 * there is no plugin list to ask. Every boot publishes its plugin list, after
 * its config transformers ran, in the app and in a command alike, so a start
 * without a plugin is known as soon as it has booted. A plugin turned off
 * (`enabled: false`) is left out.
 *
 * The label is the sidebar's: a site's `admin.pluginOverrides` appearance laid
 * over the plugin's own, field by field as the admin's plugin list lays it,
 * then its label, else its name. The overrides are the route's config, so
 * where the route has not loaded it yet, a plugin is named by its own label.
 * Read here rather than through the admin's plugin list, which would bring
 * the whole plugin admin surface in for one string.
 */
export function bootedPluginLabels():
  | Map<string, BootedPluginLabel>
  | undefined {
  if (!isServicesRegistered()) return undefined;
  const overrides = getHandlerConfig()?.admin?.pluginOverrides;
  return new Map(
    bootedPlugins()
      .filter(plugin => plugin.enabled !== false)
      .map(plugin => {
        // Shown as the admin shows it now, by its live name.
        const appearance = {
          ...plugin.admin?.appearance,
          ...overrides?.[pluginAdminSlug(plugin.name)]?.appearance,
        };
        // Known by the name it booted under, though its `init` may rename it.
        return [
          bootNameOf(plugin),
          { name: plugin.name, label: appearance.label || plugin.name },
        ];
      })
  );
}

/**
 * What the admin calls the plugin booted as `plugin` now: its label, else its
 * name; its name alone before anything has booted.
 */
export function pluginDisplayLabel(plugin: string): string {
  return bootedPluginLabels()?.get(plugin)?.label ?? plugin;
}

/**
 * Each installed `@nextlyhq/` plugin package's real folder, or null where none
 * backs the name, by the name and the folder it was resolved from.
 */
const installedFolders = new Map<string, string | null>();

/**
 * Whether `name`, a plugin's boot name, is a package of Nextly's own that is
 * installed under that name, and the plugin (`definition`) is that package's:
 * in the `@nextlyhq/` scope, resolved from the app's folder (`fromDir`), its
 * package.json naming it so and declaring a Nextly plugin (`nextly.plugin`),
 * and the definition made by code inside that package's folder.
 *
 * A plugin chooses its own name, so a claim to the scope counts only once the
 * installed package backs it, and only for the plugin that package defined: a
 * plugin the app's own folder defines under an installed package's name, or
 * that another package defines, or that was built without `definePlugin`, is
 * unverified. Where `definePlugin` made it but the file is not known (no call
 * site was read) or cannot be judged (code a Next.js build bundled into its
 * output), the installed package alone decides, as it did before the call
 * site was read; so it does for a caller that hands no definition. One that
 * cannot be resolved is unverified.
 */
export function isVerifiedNextlyPackage(
  name: string,
  fromDir: string = process.cwd(),
  definition?: object
): boolean {
  if (!name.startsWith("@nextlyhq/")) return false;
  const key = `${fromDir}\u241f${name}`;
  let folder = installedFolders.get(key);
  if (folder === undefined) {
    folder = installedNextlyPlugin(name, fromDir);
    installedFolders.set(key, folder);
  }
  if (folder === null) return false;
  // A caller that hands no definition asks about the installed package alone.
  if (definition === undefined) return true;
  const file = definedIn(definition);
  // A definition `definePlugin` never made claims nothing.
  if (file === undefined) return false;
  if (file === null || !judgeable(file)) return true;
  return inside(realFile(file), folder);
}

/**
 * Whether the plugin this site booted as `name` is a package of Nextly's own
 * (`isVerifiedNextlyPackage`), read against the definition it booted with:
 * the one a plugin's email to the site's owners is judged by. Once the site
 * has booted, a name no booted plugin carries is unverified, however
 * installed its package is: the check never falls back to the package alone
 * for a plugin it cannot find. Before anything has booted, the installed
 * package alone decides.
 */
export function isVerifiedBootedNextlyPlugin(name: string): boolean {
  if (!isServicesRegistered()) {
    return isVerifiedNextlyPackage(name, process.cwd());
  }
  const booted = bootedPlugins().find(plugin => bootNameOf(plugin) === name);
  return (
    booted !== undefined && isVerifiedNextlyPackage(name, process.cwd(), booted)
  );
}

/**
 * Whether a file a plugin was defined in can be held to a package folder: an
 * absolute path on this machine, outside a Next.js build's output, where
 * every package's code is bundled together and none keeps its folder. The
 * output is `.next` unless the app's `distDir` names another folder, so it is
 * known by that name or by the files a build writes at its root.
 */
function judgeable(file: string): boolean {
  return (
    isAbsolute(file) &&
    !file.split(/[\\/]/).includes(".next") &&
    !insideNextOutput(file)
  );
}

/**
 * Files a Next.js build writes at the root of its output folder, whatever
 * `distDir` calls it: `BUILD_ID` from a production build, and
 * `build-manifest.json` from a development one.
 */
const NEXT_OUTPUT_MARKERS = ["BUILD_ID", "build-manifest.json"];

/** Whether a folder above `file` holds a file a Next.js build writes at its output's root. */
function insideNextOutput(file: string): boolean {
  let folder = dirname(file);
  for (;;) {
    const at = folder;
    if (NEXT_OUTPUT_MARKERS.some(marker => existsSync(join(at, marker)))) {
      return true;
    }
    const parent = dirname(folder);
    if (parent === folder) return false;
    folder = parent;
  }
}

/** `file`'s real path, its links followed; itself where it cannot be read. */
function realFile(file: string): string {
  try {
    return realpathSync.native(file);
  } catch {
    return resolve(file);
  }
}

/** Whether `file` lies inside `folder` (both real paths). */
function inside(file: string, folder: string): boolean {
  const path = relative(folder, file);
  return path !== "" && !path.startsWith("..") && !isAbsolute(path);
}

/**
 * The real folder of the package installed as `name`, found where Node looks
 * for it from `fromDir`, where it names itself so and declares a Nextly
 * plugin; null otherwise. It is found without resolving through its exports
 * map, which need not expose its package.json. Anything unreadable counts as
 * not installed.
 */
function installedNextlyPlugin(name: string, fromDir: string): string | null {
  try {
    const lookups =
      createRequire(join(fromDir, "package.json")).resolve.paths(name) ?? [];
    const manifest = lookups
      .map(folder => join(folder, name, "package.json"))
      .find(candidate => existsSync(candidate));
    if (manifest === undefined) return null;
    const read = JSON.parse(readFileSync(manifest, "utf8")) as {
      name?: unknown;
      nextly?: { plugin?: unknown };
    };
    return read.name === name && read.nextly?.plugin !== undefined
      ? realpathSync.native(dirname(manifest))
      : null;
  } catch {
    return null;
  }
}
