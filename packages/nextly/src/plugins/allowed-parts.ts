/**
 * A plugin's optional parts (`PluginDefinition.whenAllowed`): merged into the
 * plugin where the app lists it, and left out where it doesn't.
 *
 * The key of a part is one of the capabilities the app lists plugins for
 * (`CONSENT_RULES`), and everything here reads those rules alone: which name
 * lists the plugin, which capability the part must state, and which line turns
 * it on.
 *
 * One function does it (`settleParts`), at the start of every resolution of a
 * plugin list, so the boot, the CLI and a request that arrives before the boot
 * all see the same plugin: the merged one, or the one without the part. What
 * comes out never carries `whenAllowed`. What was left out is recorded beside
 * the definition as names (`part-states.ts`).
 *
 * A part is judged whether or not the app lists the plugin, before anything is
 * merged, so a mistake in one shows where the plugin is written and not on the
 * first site that adds the line.
 *
 * @module plugins/allowed-parts
 */
import type { NextlyError } from "../errors/nextly-error";
import { isPlainObject } from "../shared/lib/plain-copy";

import type { PluginAllowedPart } from "./context/definition";
import type { PluginContributions } from "./contributions";
import {
  partStatesOf,
  partsUnder,
  recordPartStates,
  type PluginPartState,
} from "./part-states";
import {
  CONSENT_RULES,
  type ConsentRule,
  copyPluginDefinitions,
  type PluginConsent,
  type PreSetupPlugin,
} from "./plugin-consent";
import type { PluginDefinition } from "./plugin-context";
import { resolutionError } from "./resolution-error";

/** What a part may hold. */
const PART_KEYS = new Set([
  "schemaVersion",
  "capabilities",
  "contributes",
  "init",
]);

/** What a part's `contributes` may hold, and for a group, what in it. */
const CONTRIBUTES_KEYS: Readonly<Record<string, ReadonlySet<string> | null>> = {
  schema: new Set(["prefix", "tables", "migrations"]),
  routes: null,
  jobs: null,
  schedules: null,
  runKinds: null,
  services: null,
  limits: null,
  connections: null,
  audit: new Set(["kinds", "filters"]),
  auth: new Set(["hooks", "challenges"]),
};

/**
 * What enters the site's own migrations, or the roles and permissions it
 * stores, by its path in `contributes`, as the refusal calls it.
 */
const STORED_WITH_THE_SITE: Readonly<Record<string, string>> = {
  collections: "a collection",
  singles: "a Single",
  fieldGroups: "a field group",
  extend: "fields on other content",
  transforms: "changes to other content",
  permissions: "a permission",
  roles: "a role",
  publicGrants: "a grant to the Public role",
  settingsPermission: "a permission",
  "schema.extend": "a schema hook, which can add columns to other content",
};

/**
 * The configured plugins as the app's listings make them: a copy of each
 * (`copyPluginDefinitions`), with each part merged where `consent` lists the
 * plugin for it and left out where it doesn't.
 *
 * Applied to a list that was settled already it changes nothing, so a config
 * the CLI loaded can be resolved again.
 */
export function declaredPluginsWithParts(
  plugins: readonly PluginDefinition[],
  consent: PluginConsent
): PluginDefinition[] {
  return copyPluginDefinitions(plugins).map(plugin =>
    settleParts(plugin, rule => {
      const listed = rule.listed(consent);
      return {
        on: listed.includes(plugin.name),
        configLine: rule.configLine([...new Set([...listed, plugin.name])]),
      };
    })
  );
}

/**
 * The configured plugins for a reader that comes before any boot, as the
 * route handler's is: the list as the app wrote it, or, where one of them has
 * optional parts, as the listings make it (`declaredPluginsWithParts`).
 */
export function pluginsBeforeBoot(
  plugins: PluginDefinition[],
  consent: PluginConsent
): PluginDefinition[] {
  return plugins.some(plugin => "whenAllowed" in plugin)
    ? declaredPluginsWithParts(plugins, consent)
    : plugins;
}

/**
 * The plugins the `setup` transformers returned, copied, with nothing merged:
 * a transformer is plugin code, and the listing covers the plugin the app
 * configured. A part one of them brought or changed is left out, whatever the
 * listing says, and each plugin the app configured keeps what was recorded of
 * its parts before any of them ran.
 */
export function transformedPluginsWithoutParts(
  plugins: readonly PluginDefinition[],
  declared: readonly PreSetupPlugin[]
): PluginDefinition[] {
  return copyPluginDefinitions(plugins).map(copy => {
    const plugin = settleParts(copy, () => ({ on: false }));
    if (partStatesOf(plugin).length === 0) {
      const configured = declared.find(entry => entry.name === plugin.name);
      recordPartStates(plugin, configured?.parts ?? []);
    }
    return plugin;
  });
}

/**
 * `plugin` with its parts settled: each merged or left out as `verdict` says,
 * `whenAllowed` gone, and what became of each recorded. A plugin that declares
 * none comes back as it is.
 */
function settleParts(
  plugin: PluginDefinition,
  verdict: (rule: ConsentRule) => { on: boolean; configLine?: string }
): PluginDefinition {
  if (!("whenAllowed" in plugin)) return plugin;
  const { whenAllowed, ...own } = plugin;
  const parts = checkedParts(own, whenAllowed);
  const settled = parts.map(({ rule, part }) => ({
    rule,
    part,
    ...verdict(rule),
  }));
  const merged = settled
    .filter(({ on }) => on)
    .reduce<PluginDefinition>(
      (into, { rule, part }) => withPart(into, rule, part),
      own
    );
  recordPartStates(
    merged,
    settled.map(
      ({ rule, part, on, configLine }): PluginPartState => ({
        part: rule.consentKey,
        on,
        ...(configLine === undefined ? {} : { configLine }),
        leftOutModules: on
          ? []
          : (part.contributes?.schema?.migrations ?? []).map(
              ({ name }) => name
            ),
      })
    )
  );
  return merged;
}

/** A part and the rule its key names. */
interface NamedPart {
  rule: ConsentRule;
  part: PluginAllowedPart;
}

/** The parts under `whenAllowed`, every one judged, in the order of the rules. */
function checkedParts(
  plugin: PluginDefinition,
  whenAllowed: unknown
): NamedPart[] {
  if (whenAllowed === undefined) return [];
  if (!isPlainObject(whenAllowed)) {
    throw invalid(
      plugin,
      "whenAllowed",
      "must be an object of parts",
      `Declare it as an object keyed by ${partNames()}.`
    );
  }
  const unknown = Object.keys(whenAllowed).find(
    key => !CONSENT_RULES.some(rule => rule.consentKey === key)
  );
  if (unknown !== undefined) {
    throw invalid(
      plugin,
      `whenAllowed.${unknown}`,
      "is no capability the app lists plugins for",
      `Name the part after one of ${partNames()}.`
    );
  }
  const declared = new Map(partsUnder(whenAllowed));
  const parts = CONSENT_RULES.flatMap((rule): NamedPart[] => {
    const part = declared.get(rule.consentKey);
    if (part === undefined) return [];
    assertPart(plugin, rule, part);
    return [{ rule, part }];
  });
  assertOneSourceOfTables(plugin, parts);
  return parts;
}

/** Refuse a part that holds what core does not merge, or that isn't what its key says. */
function assertPart(
  plugin: PluginDefinition,
  rule: ConsentRule,
  part: unknown
): asserts part is PluginAllowedPart {
  const at = `whenAllowed.${rule.consentKey}`;
  if (!isPlainObject(part)) {
    throw invalid(
      plugin,
      at,
      "must be an object",
      "Declare the part as an object, or leave its key out."
    );
  }
  for (const [key, value] of Object.entries(part)) {
    if (value === undefined || PART_KEYS.has(key)) continue;
    throw invalid(
      plugin,
      at,
      `brings \`${key}\`, which a part can't`,
      `Declare \`${key}\` in the plugin itself, outside the part. A part holds ${codeList([...PART_KEYS])}.`
    );
  }
  if (part.init !== undefined && typeof part.init !== "function") {
    throw invalid(
      plugin,
      `${at}.init`,
      "must be a function",
      "Declare `init` as a function, or leave it out."
    );
  }
  assertPartContributes(plugin, `${at}`, part.contributes);
  // After the shapes, so a rule reads a part it can read.
  assertPartCapability(plugin, rule, at, part);
}

/** Refuse a part that states no capability, or any but the one it is named for. */
function assertPartCapability(
  plugin: PluginDefinition,
  rule: ConsentRule,
  at: string,
  part: PluginAllowedPart
): void {
  const next = `State \`${rule.capability}\` in the part and nothing else: every other capability belongs in the plugin itself, or in a part of its own.`;
  if (part.capabilities !== undefined && !isPlainObject(part.capabilities)) {
    throw invalid(plugin, `${at}.capabilities`, "must be an object", next);
  }
  const [group, key] = rule.manifestPath;
  for (const [name, value] of Object.entries(part.capabilities ?? {})) {
    if (value === undefined) continue;
    const other =
      name === group && isPlainObject(value)
        ? Object.keys(value).find(inner => inner !== key)
        : name;
    if (other === undefined) continue;
    const path = name === group ? `${name}.${other}` : other;
    throw invalid(plugin, at, `asks for \`capabilities.${path}\``, next);
  }
  const asPlugin = part as PluginDefinition;
  const other = CONSENT_RULES.find(
    each => each !== rule && each.declares(asPlugin)
  );
  if (other !== undefined) {
    throw invalid(plugin, at, `asks for ${other.capability}`, next);
  }
  if (!rule.declares(asPlugin)) {
    throw invalid(
      plugin,
      at,
      `does not state ${rule.capability}, which it is named for`,
      next
    );
  }
}

/** Refuse what a part may not contribute, saying where it belongs. */
function assertPartContributes(
  plugin: PluginDefinition,
  at: string,
  contributes: unknown
): void {
  if (contributes === undefined) return;
  if (!isPlainObject(contributes)) {
    throw invalid(
      plugin,
      `${at}.contributes`,
      "must be an object",
      "Declare what the part brings as an object, or leave it out."
    );
  }
  for (const [key, value] of Object.entries(contributes)) {
    if (value === undefined) continue;
    const within = Object.hasOwn(CONTRIBUTES_KEYS, key)
      ? CONTRIBUTES_KEYS[key]
      : undefined;
    if (within === undefined) throw notInAPart(plugin, at, key, value);
    if (within === null) {
      assertMergeable(plugin, `${at}.contributes.${key}`, key, value);
      continue;
    }
    if (!isPlainObject(value)) {
      throw invalid(
        plugin,
        `${at}.contributes.${key}`,
        "must be an object",
        `Declare \`${key}\` as an object, or leave it out.`
      );
    }
    for (const [inner, held] of Object.entries(value)) {
      if (held === undefined) continue;
      const path = `${key}.${inner}`;
      if (!within.has(inner)) throw notInAPart(plugin, at, path, held);
      assertMergeable(plugin, `${at}.contributes.${path}`, path, held);
    }
  }
}

/** What core merges by name; everything else it merges is a list, the schema's prefix aside. */
const MERGED_BY_NAME = new Set(["services", "limits", "auth.hooks"]);

/** Refuse a value the merge could not add to the plugin's own. */
function assertMergeable(
  plugin: PluginDefinition,
  at: string,
  path: string,
  value: unknown
): void {
  if (path === "schema.prefix") return;
  const byName = MERGED_BY_NAME.has(path);
  if (byName ? isPlainObject(value) : Array.isArray(value)) return;
  throw invalid(
    plugin,
    at,
    byName ? "must be an object" : "must be a list",
    `Declare it as ${byName ? "an object" : "a list"}, or leave it out.`
  );
}

/**
 * A plugin's tables come from one place, the plugin itself or one of its
 * parts. Its modules run in the order of their names, and a new one may only
 * follow those already applied: a part's modules, first run on the day its
 * line is added, would stand before modules the plugin itself ran since.
 */
function assertOneSourceOfTables(
  plugin: PluginDefinition,
  parts: readonly NamedPart[]
): void {
  const bringsTables = (each: PluginAllowedPart): boolean =>
    each.schemaVersion !== undefined || each.contributes?.schema !== undefined;
  const sources = [
    ...(bringsTables(plugin) ? ["the plugin itself"] : []),
    ...parts
      .filter(({ part }) => bringsTables(part))
      .map(({ rule }) => `whenAllowed.${rule.consentKey}`),
  ];
  if (sources.length < 2) return;
  throw invalid(
    plugin,
    sources.slice(1).join(" and "),
    `brings tables beside those of ${sources[0]}`,
    "Declare every table and migration of the plugin in one place, the plugin itself or one part: its migrations run in the order of their names, which a part added later could not keep."
  );
}

/** `plugin` with `part` merged into it: the part's lists after the plugin's own, its names beside them. */
function withPart(
  plugin: PluginDefinition,
  rule: ConsentRule,
  part: PluginAllowedPart
): PluginDefinition {
  const init = bothInits(plugin.init, part.init);
  return {
    ...plugin,
    ...(part.schemaVersion === undefined
      ? {}
      : { schemaVersion: part.schemaVersion }),
    ...(part.capabilities === undefined
      ? {}
      : {
          capabilities: mergedCapabilities(
            plugin.capabilities,
            part.capabilities
          ),
        }),
    ...(part.contributes === undefined
      ? {}
      : {
          contributes: mergedContributions(
            plugin,
            `whenAllowed.${rule.consentKey}`,
            part.contributes
          ),
        }),
    ...(init === undefined ? {} : { init }),
  };
}

/** The plugin's own capabilities and the part's one, group by group. */
function mergedCapabilities(
  own: PluginDefinition["capabilities"],
  part: NonNullable<PluginAllowedPart["capabilities"]>
): PluginDefinition["capabilities"] {
  return {
    ...own,
    ...(part.db === undefined ? {} : { db: { ...own?.db, ...part.db } }),
    ...(part.auth === undefined
      ? {}
      : { auth: { ...own?.auth, ...part.auth } }),
  };
}

/**
 * What the plugin contributes with the part's added: lists joined, the
 * plugin's own first, and names side by side. A name both use is refused, so
 * no part replaces what the plugin itself declares.
 */
function mergedContributions(
  plugin: PluginDefinition,
  at: string,
  part: NonNullable<PluginAllowedPart["contributes"]>
): PluginContributions {
  const own: unknown = plugin.contributes ?? {};
  const merge = (mine: unknown, theirs: unknown, path: string): unknown => {
    if (theirs === undefined) return mine;
    if (mine === undefined) return theirs;
    if (Array.isArray(mine) && Array.isArray(theirs)) {
      return [...(mine as unknown[]), ...(theirs as unknown[])];
    }
    // The part's shape is judged already, so what can't be joined is the
    // plugin's own.
    if (!isPlainObject(mine) || !isPlainObject(theirs)) {
      throw invalid(
        plugin,
        `contributes.${path}`,
        `is not the ${Array.isArray(theirs) ? "list" : "object"} \`${at}\` adds to`,
        `Declare it as ${Array.isArray(theirs) ? "a list" : "an object"}, or leave it out.`
      );
    }
    const both = { ...mine };
    for (const [key, value] of Object.entries(theirs)) {
      const inner = path === "" ? key : `${path}.${key}`;
      if (
        MERGED_BY_NAME.has(path) &&
        value !== undefined &&
        mine[key] !== undefined
      ) {
        throw invalid(
          plugin,
          `${at}.contributes.${path}`,
          `declares "${key}", which the plugin itself declares too`,
          "Give the part's one another name, or declare it in one place."
        );
      }
      both[key] = merge(mine[key], value, inner);
    }
    return both;
  };
  return merge(own, part, "") as PluginContributions;
}

type Init = PluginDefinition["init"];

/** One `init` that runs the plugin's own and then the part's, each on the definition. */
function bothInits(own: Init, part: Init): Init {
  if (own === undefined || part === undefined) return own ?? part;
  return async function init(this: unknown, context) {
    await own.call(this, context);
    await part.call(this, context);
  };
}

/** The refusal of something a part can't contribute. */
function notInAPart(
  plugin: PluginDefinition,
  at: string,
  path: string,
  value: unknown
): NextlyError {
  const stored = Object.hasOwn(STORED_WITH_THE_SITE, path)
    ? STORED_WITH_THE_SITE[path]
    : undefined;
  const named = namesIn(value);
  return invalid(
    plugin,
    at,
    `brings ${stored === undefined ? `\`contributes.${path}\`, which a part can't` : `${stored} (\`contributes.${path}\`${named === "" ? "" : `: ${named}`})`}`,
    stored === undefined
      ? `Declare it in the plugin itself, outside the part. A part contributes ${codeList(Object.keys(CONTRIBUTES_KEYS))}.`
      : "Declare it in the plugin itself, outside the part: the site's own migrations and roles carry it, and they can't follow a line in nextly.config.ts that comes and goes."
  );
}

/** The names a refused list holds, the first few, for its refusal. */
function namesIn(value: unknown): string {
  if (typeof value === "string") return `"${value}"`;
  if (!Array.isArray(value)) return "";
  const names = (value as unknown[]).flatMap(entry => {
    if (!isPlainObject(entry)) return [];
    if (typeof entry.action === "string") {
      const on = entry.resource ?? entry.collection;
      return [typeof on === "string" ? `${entry.action} ${on}` : entry.action];
    }
    const name = entry.slug ?? entry.name ?? entry.target;
    return typeof name === "string" ? [name] : [];
  });
  const shown = names.slice(0, 3).map(name => `"${name}"`);
  const more = names.length - shown.length;
  return `${shown.join(", ")}${more > 0 ? ` and ${String(more)} more` : ""}`;
}

/** `names` as code, in words. */
function codeList(names: readonly string[]): string {
  const quoted = names.map(name => `\`${name}\``);
  return `${quoted.slice(0, -1).join(", ")} and ${quoted[quoted.length - 1]}`;
}

/** The keys a part may stand under. */
function partNames(): string {
  return codeList(CONSENT_RULES.map(rule => rule.consentKey));
}

/** The start refusal for a part that is not one core merges, naming the plugin and the place. */
function invalid(
  plugin: PluginDefinition,
  at: string,
  problem: string,
  next: string
): NextlyError {
  return resolutionError(
    "invalid-allowed-part",
    `Plugin "${plugin.name}": \`${at}\` ${problem}. ${next}`,
    { plugin: plugin.name, path: at, problem, next }
  );
}
