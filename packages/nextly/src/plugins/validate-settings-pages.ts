/**
 * Boot-check of the groups and pages plugins host in the admin's Settings
 * (`contributes.admin.settingsGroups` and `settingsPages`). Throws fail-fast
 * on:
 * - a group whose `id` is not an address segment, is one the admin's own
 *   Settings pages use (`CORE_SETTINGS_SEGMENTS`), whose `label` is empty,
 *   or that one plugin declares twice;
 * - a page naming a group its own plugin does not declare, or whose `path`,
 *   `label` or `component` cannot be drawn;
 * - two pages, of one plugin or of two, at one address, or a page at the
 *   address of one of core's own (`CORE_PAGES_IN_SHARED_GROUPS`).
 *
 * Each of these renders as something that looks legitimate: a page under a
 * misspelt group is in no menu and opens nowhere a reader would look, and two
 * pages at one address leave the admin drawing whichever it registered last.
 * A page's address carries no plugin slug, unlike `/admin/plugins/<slug>/…`,
 * so two plugins can collide on one without either noticing; registration is
 * where that is still observable. A page's `requiredPermission` is checked
 * with every other page's (`validatePluginMenus`).
 *
 * A config written in JavaScript can hold anything, so each value is read as
 * unknown rather than trusted to its type.
 *
 * @module plugins/validate-settings-pages
 */
import type { NextlyError } from "../errors/nextly-error";

import type { PluginDefinition } from "./plugin-context";
import { pluginSettingsPageAddress } from "./plugin-slug";
import { resolutionError } from "./resolution-error";
import {
  CORE_PAGES_IN_SHARED_GROUPS,
  CORE_SETTINGS_SEGMENTS,
} from "./settings-segments";

/**
 * A group's id and a page's path: lower-case letters and digits in runs
 * joined by single dashes, starting with a letter. One URL segment that needs
 * no encoding, so the address a page declares is the address it opens at.
 */
const SEGMENT = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** Why one declared group cannot stand: its refusal's reason and wording. */
interface GroupProblem {
  reason: string;
  /** What follows `Plugin "<name>" ` in the refusal. */
  text: string;
}

/** The refusal of a group whose id is not one URL segment. */
function malformedIdProblem(id: unknown): GroupProblem {
  return {
    reason: "settings-group-id-invalid",
    text:
      `declares a settings group whose id (${JSON.stringify(id)}) is not ` +
      `lower-case letters, digits and single dashes starting with a ` +
      `letter, as "ai".`,
  };
}

/**
 * A problem with a group whose id is well formed: an address core's own
 * Settings pages use, no label, an `after` that is no id, or a repeat.
 */
function groupProblem(
  group: { label?: unknown; after?: unknown },
  id: string,
  declared: ReadonlySet<string>
): GroupProblem | undefined {
  if (CORE_SETTINGS_SEGMENTS.includes(id)) {
    return {
      reason: "settings-group-id-taken",
      text:
        `declares settings group "${id}", which the admin's own Settings ` +
        `pages use at /admin/settings/${id}. Choose another id.`,
    };
  }
  if (!isText(group.label)) {
    return {
      reason: "settings-group-label-missing",
      text: `declares settings group "${id}" with no label.`,
    };
  }
  if (group.after !== undefined && !isText(group.after)) {
    return {
      reason: "settings-group-after-invalid",
      text: `declares settings group "${id}" whose "after" is not a group id.`,
    };
  }
  if (declared.has(id)) {
    return {
      reason: "settings-group-duplicate",
      text: `declares settings group "${id}" twice.`,
    };
  }
  return undefined;
}

/** One group's refusal, naming the plugin and the group as declared. */
function groupRefusal(
  plugin: PluginDefinition,
  problem: GroupProblem,
  id: unknown
): NextlyError {
  return resolutionError(
    problem.reason,
    `Plugin "${plugin.name}" ${problem.text}`,
    { plugin: plugin.name, group: id }
  );
}

/** The ids of the groups one plugin declares, refusing a malformed one. */
function declaredGroups(plugin: PluginDefinition): Set<string> {
  const ids = new Set<string>();
  for (const group of plugin.contributes?.admin?.settingsGroups ?? []) {
    const id: unknown = group.id;
    if (typeof id !== "string" || !SEGMENT.test(id)) {
      throw groupRefusal(plugin, malformedIdProblem(id), id);
    }
    const problem = groupProblem(group, id, ids);
    if (problem !== undefined) throw groupRefusal(plugin, problem, id);
    ids.add(id);
  }
  return ids;
}

/** Why a page's group or path cannot hold it, or undefined where they can. */
function pageAddressProblem(
  group: unknown,
  path: unknown,
  groups: ReadonlySet<string>
): string | undefined {
  if (typeof group !== "string" || !groups.has(group)) {
    return (
      `names group ${JSON.stringify(group)}, which it does not declare in ` +
      `settingsGroups. Declare: ${[...groups].join(", ") || "(none)"}`
    );
  }
  if (typeof path !== "string" || !SEGMENT.test(path)) {
    return (
      `has a path (${JSON.stringify(path)}) that is not lower-case letters, ` +
      `digits and single dashes starting with a letter, as "models"`
    );
  }
  return undefined;
}

/** Why a page's label, component, icon or order is unusable, if one is. */
function pageFieldsProblem(page: Record<string, unknown>): string | undefined {
  const { label, component, icon, order } = page;
  if (!isText(label)) return "has no label";
  if (!isText(component)) return "names no component";
  if (icon !== undefined && !isText(icon)) {
    return "has an icon that is not a name";
  }
  const isNumber = typeof order === "number" && Number.isFinite(order);
  if (order !== undefined && !isNumber) {
    return "has an order that is not a number";
  }
  return undefined;
}

/** Why a page cannot be hosted, or undefined where it can. */
function pageProblem(
  page: Record<string, unknown>,
  groups: ReadonlySet<string>
): string | undefined {
  return (
    pageAddressProblem(page.group, page.path, groups) ?? pageFieldsProblem(page)
  );
}

/** Refuses a page of `plugin`'s at an address core holds, or `owner` hosts already. */
function refuseTakenAddress(
  address: string,
  plugin: string,
  owner: string | undefined
): void {
  if (CORE_PAGES_IN_SHARED_GROUPS.includes(address)) {
    throw resolutionError(
      "settings-page-address-taken",
      `Plugin "${plugin}" hosts a settings page at ${address}, which is one ` +
        `of the admin's own. Give it another path.`,
      { plugin, address }
    );
  }
  if (owner === undefined) return;
  // Both names: neither plugin's author can see the other's declaration, and
  // the one refused may be the one installed first.
  throw resolutionError(
    "settings-page-address-taken",
    owner === plugin
      ? `Plugin "${owner}" hosts two settings pages at ${address}.`
      : `Plugins "${owner}" and "${plugin}" both host a settings page at ` +
          `${address}. Give one of them another path.`,
    { plugin, other: owner, address }
  );
}

export function validatePluginSettingsPages(
  plugins: readonly PluginDefinition[]
): void {
  // Every plugin's, enabled or not: one disabled now can be enabled while the
  // app runs, and its pages would then collide with the ones already drawn.
  const owners = new Map<string, string>();
  for (const plugin of plugins) {
    const groups = declaredGroups(plugin);
    for (const page of plugin.contributes?.admin?.settingsPages ?? []) {
      const fields: Record<string, unknown> = { ...page };
      const problem = pageProblem(fields, groups);
      if (problem !== undefined) {
        throw resolutionError(
          "settings-page-invalid",
          `Plugin "${plugin.name}" has a settings page ` +
            `(${JSON.stringify(fields.path)}) that ${problem}.`,
          { plugin: plugin.name, page: fields.path }
        );
      }
      const address = pluginSettingsPageAddress(page.group, page.path);
      refuseTakenAddress(address, plugin.name, owners.get(address));
      owners.set(address, plugin.name);
    }
  }
}
