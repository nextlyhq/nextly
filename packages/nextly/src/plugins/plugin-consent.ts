/**
 * The capabilities a plugin's own manifest cannot grant itself.
 *
 * A manifest is written by the plugin's author and changes with every update
 * of the plugin, so a capability that reaches beyond the plugin's own data
 * needs a second party: the app, which lists the plugins it allows to hold it
 * in `nextly.config.ts`. That list is in the app's own code review, so an
 * update cannot quietly widen what a plugin may do.
 *
 * One rule per capability, all checked here, so the boot and every CLI command
 * that resolves plugins refuse the same configuration with the same message.
 * Each rule names the config line that grants it, because the fix for a
 * refusal is always that line.
 *
 * This is not a sandbox: a plugin is trusted code in the app's process, and
 * its own code can still reach core's internals. The listing makes the grant
 * deliberate and reviewable.
 *
 * @module plugins/plugin-consent
 * @since 1.0.0
 */
import { z } from "zod";

import { NextlyError } from "../errors/nextly-error";
import { traceDeclaredEntities } from "../shared/lib/declared-entity-trace";
import { copyPlainValues, isPlainObject } from "../shared/lib/plain-copy";

import {
  copyOfDefinition,
  partStatesOf,
  type PluginPartState,
} from "./part-states";
import { setupConfigKeysOf } from "./plugin-config-view";
import type { PluginDefinition } from "./plugin-context";
import { resolutionError } from "./resolution-error";
import {
  privateHostEntrySchema,
  withoutUserinfo,
} from "./runtime/address-rules";

/**
 * @experimental What the app grants plugins beyond their own manifests, by
 * plugin name. A plugin that declares one of these capabilities without being
 * listed for it refuses the boot.
 */
export interface PluginConsent {
  /**
   * Plugins allowed `capabilities.db.rawSql`: the live database handle at
   * `ctx.db.raw`. From `db.rawSqlPlugins` in `nextly.config.ts`.
   */
  rawSql: readonly string[];
  /**
   * Plugins allowed to finish logins: `capabilities.auth.login`, or a
   * `determineUser` auth hook, which decides who is signed in. From
   * `auth.loginPlugins` in `nextly.config.ts`. Optional so a consent written
   * before the login listing still reads; every consent the boot holds
   * (`snapshotPluginConsent`) carries it.
   */
  login?: readonly string[];
  /**
   * Plugins allowed `capabilities.auth.aiAppPasses`: `ctx.auth.aiAppPasses`,
   * which issues passes that let AI apps act for the people who connect
   * them. From `auth.aiAppPassPlugins` in `nextly.config.ts`. Optional so a
   * consent written before the listing still reads; every consent the boot
   * holds (`snapshotPluginConsent`) carries it.
   */
  aiAppPasses?: readonly string[];
  /**
   * The loopback and private hosts each plugin's `ctx.fetch` may reach, by
   * plugin name, in each entry's canonical spelling. From
   * `security.pluginPrivateHosts` in `nextly.config.ts`. They add to a plugin
   * that declares `capabilities.net.outbound` and give nothing to one that
   * does not. Optional so a consent written before the listing still reads;
   * every consent the boot holds (`snapshotPluginConsent`) carries it.
   */
  privateHosts?: Readonly<Record<string, readonly string[]>>;
}

/** No plugin is granted anything: what an app that lists nothing gets. */
export const NO_PLUGIN_CONSENT: PluginConsent = snapshotPluginConsent({
  rawSql: [],
});

/**
 * The grants an app's config makes.
 *
 * Read from the config as the app wrote it, before any plugin's `setup`
 * transformer runs: a transformer is plugin code, and one that could add its
 * own name here would grant itself the capability the listing exists to
 * withhold.
 */
export function pluginConsentFromConfig(config: {
  db?: { rawSqlPlugins?: readonly string[] };
  auth?: {
    loginPlugins?: readonly string[];
    aiAppPassPlugins?: readonly string[];
  };
  security?: {
    pluginPrivateHosts?: Readonly<Record<string, readonly string[]>>;
  };
}): PluginConsent {
  return snapshotPluginConsent({
    rawSql: config.db?.rawSqlPlugins ?? [],
    login: config.auth?.loginPlugins ?? [],
    aiAppPasses: config.auth?.aiAppPassPlugins ?? [],
    privateHosts: config.security?.pluginPrivateHosts,
  });
}

/**
 * A copy of `consent` that nothing can change: the object and every list in
 * it are new and frozen.
 *
 * The boot judges the declared list and the transformed list against the
 * same grants, and plugin code runs between the two. A grant that plugin code
 * could reach and push onto would let a plugin list itself between the
 * checks, so the boot holds this copy rather than the caller's object.
 */
export function snapshotPluginConsent(consent: PluginConsent): PluginConsent {
  return Object.freeze({
    rawSql: Object.freeze([...consent.rawSql]),
    login: Object.freeze([...(consent.login ?? [])]),
    aiAppPasses: Object.freeze([...(consent.aiAppPasses ?? [])]),
    privateHosts: snapshotPrivateHosts(consent.privateHosts),
  });
}

/**
 * The consent a boot holds, read once from the config it was handed.
 *
 * The caller's consent, frozen; its private hosts are read from
 * `security.pluginPrivateHosts` when it carries none, as a consent passed in
 * directly (rather than built by `pluginConsentFromConfig`) may not. Taken
 * before any `setup` runs, and the one copy both the start line and every
 * plugin context read, so what the start says is what the plugins get.
 */
export function bootPluginConsent(config: {
  pluginConsent?: PluginConsent;
  security?: {
    pluginPrivateHosts?: Readonly<Record<string, readonly string[]>>;
  };
}): PluginConsent {
  const consent = config.pluginConsent;
  return snapshotPluginConsent({
    rawSql: consent?.rawSql ?? [],
    login: consent?.login,
    aiAppPasses: consent?.aiAppPasses,
    privateHosts: consent?.privateHosts ?? config.security?.pluginPrivateHosts,
  });
}

/**
 * The shape of `security.pluginPrivateHosts`: plugin names to lists of exact
 * entries, each checked and rewritten to its canonical spelling by the one
 * entry parser `ctx.fetch` matches with (`privateHostEntrySchema`).
 */
const PRIVATE_HOSTS_SHAPE = z.record(
  z.string().min(1),
  z.array(privateHostEntrySchema)
);

/**
 * The owner's private hosts, checked and frozen, or a start refusal naming
 * the entry that is wrong and why.
 *
 * Checked here because this is where the app's config becomes the grants
 * the boot and the CLI hold, so a bad entry stops the start rather than
 * failing quietly on the first request that would have used it.
 */
function snapshotPrivateHosts(
  raw: unknown
): Readonly<Record<string, readonly string[]>> {
  if (raw === undefined) return Object.freeze({});
  const parsed = PRIVATE_HOSTS_SHAPE.safeParse(raw);
  if (!parsed.success) {
    throw privateHostsRefusal(raw, parsed.error.issues[0]);
  }
  return Object.freeze(
    Object.fromEntries(
      Object.entries(parsed.data).map(([name, hosts]) => [
        name,
        Object.freeze([...new Set(hosts)]),
      ])
    )
  );
}

/** The value the owner wrote at an issue's path, when it names an entry. */
function entryAt(raw: unknown, path: readonly PropertyKey[]): unknown {
  const [plugin, index] = path;
  if (typeof plugin !== "string" || typeof index !== "number") return undefined;
  const list = isPlainObject(raw) ? raw[plugin] : undefined;
  return Array.isArray(list) ? (list as unknown[])[index] : undefined;
}

/** The start refusal for a `security.pluginPrivateHosts` that does not parse. */
function privateHostsRefusal(
  raw: unknown,
  issue: { path: PropertyKey[]; message: string }
): NextlyError {
  const entry = entryAt(raw, issue.path);
  const where =
    typeof entry === "string"
      ? // Echoed without credentials an entry shaped like a URL may carry.
        `the entry ${JSON.stringify(withoutUserinfo(entry))} for plugin "${String(issue.path[0])}"`
      : `the value at "${issue.path.map(String).join(".")}"`;
  return resolutionError(
    "invalid-private-host",
    `security.pluginPrivateHosts is invalid: ${where} ${issue.message}. ` +
      `Each entry is one exact host, a hostname or a loopback or private IP address, with an optional port, such as "localhost:11434" or "192.168.1.20:11434".`,
    {
      configKey: "security.pluginPrivateHosts",
      path: issue.path.map(String),
      problem: issue.message,
    }
  );
}

/** The owner's private hosts for one plugin, by the name the boot resolved. */
export function privateHostsFor(
  consent: PluginConsent | undefined,
  pluginName: string
): readonly string[] {
  const hosts = consent?.privateHosts;
  if (hosts === undefined || !Object.hasOwn(hosts, pluginName)) return [];
  return hosts[pluginName];
}

/**
 * What the start says about `security.pluginPrivateHosts`: one line naming
 * every private host a configured plugin may reach, and a warning for each
 * name that opens nothing.
 *
 * A name opens something only for an enabled plugin whose manifest declares
 * `capabilities.net.outbound`; any other name, a misspelling most likely,
 * is a listing that reads as working and is not, so it is said.
 */
export function privateHostsNotices(
  plugins: readonly PluginDefinition[],
  consent: PluginConsent
): { line: string | undefined; warnings: string[] } {
  const reaching = new Set(
    plugins
      .filter(
        plugin =>
          plugin.enabled !== false &&
          plugin.capabilities?.net?.outbound !== undefined
      )
      .map(plugin => plugin.name)
  );
  const named = Object.entries(consent.privateHosts ?? {}).filter(
    ([, hosts]) => hosts.length > 0
  );
  const granted = named.filter(([name]) => reaching.has(name));
  const warnings = named
    .filter(([name]) => !reaching.has(name))
    .map(
      ([name]) =>
        `security.pluginPrivateHosts names "${name}", which matches no enabled plugin that declares capabilities.net.outbound, so it opens nothing. Remove it, or correct the name if it is misspelt.`
    );
  const line =
    granted.length === 0
      ? undefined
      : `Plugins may reach these private hosts, as security.pluginPrivateHosts names them: ${granted
          .map(([name, hosts]) => `"${name}": ${hosts.join(", ")}`)
          .join("; ")}.`;
  return { line, warnings };
}

/**
 * The definition members that are a plugin's own code, read by reference.
 * `contributes` is code too, and is recorded leaf by leaf (`pluginCode`).
 */
const PLUGIN_CODE_KEYS = [
  "init",
  "destroy",
  "setup",
  "onReady",
] as const satisfies readonly (keyof PluginDefinition)[];

/**
 * A copy of each definition that plugin code cannot reach back through.
 *
 * Plain objects and arrays are rebuilt and functions kept, so editing a copy
 * in place, its `capabilities` or `contributes` included, changes nothing the
 * app or the boot holds. An accessor is read once, here, so a manifest that
 * answers differently on a later read is judged on what the copy recorded.
 * A definition that is not a plain object keeps its own data and, read
 * through its prototype, its lifecycle methods. What its resolution recorded
 * of its optional parts comes with the copy, and an accessor that throws is
 * refused naming the plugin (`copyOfDefinition`).
 */
export function copyPluginDefinitions(
  plugins: readonly PluginDefinition[]
): PluginDefinition[] {
  return plugins.map(plugin =>
    copyOfDefinition(plugin, () => {
      if (isPlainObject(plugin)) return copyPlainValues(plugin);
      const copy = copyPlainValues({ ...plugin });
      for (const key of PLUGIN_CODE_KEYS) {
        const code: unknown = plugin[key];
        if (typeof code === "function") Object.assign(copy, { [key]: code });
      }
      return copy;
    })
  );
}

/**
 * What one configured plugin was before any `setup` transformer ran, as
 * frozen data: its name, the capabilities its manifest declared that need
 * the app's consent, and its own code.
 */
export interface PreSetupPlugin {
  readonly name: string;
  /**
   * The `CONSENT_RULES` capabilities the manifest declared, and
   * `capabilities.net.outbound`, which the owner's private hosts are granted
   * through (`PRIVATE_HOSTS_GRANT`).
   */
  readonly declares: readonly string[];
  /**
   * The plugin's code as `[path, value]` pairs: each lifecycle function by
   * reference, and every leaf of `contributes` (a function or other object
   * by reference, a primitive by value) under its path.
   */
  readonly code: readonly (readonly [string, unknown])[];
  /** What became of its optional parts (`partStatesOf`). */
  readonly parts: readonly PluginPartState[];
}

/**
 * Record each plugin as it stands before any `setup` transformer runs.
 *
 * Plain data, frozen, rather than the definitions: a transformer receives
 * definitions, and anything it can reach it can edit in place. The checks
 * after the transformers compare the transformed list with this record, so
 * what a transformer does to the objects it was given cannot change what the
 * record says the app configured.
 */
export function recordPreSetupPlugins(
  plugins: readonly PluginDefinition[]
): readonly PreSetupPlugin[] {
  return Object.freeze(
    plugins.map(plugin =>
      Object.freeze({
        name: plugin.name,
        declares: Object.freeze(
          [...CONSENT_RULES, PRIVATE_HOSTS_GRANT]
            .filter(rule => rule.declares(plugin))
            .map(rule => rule.capability)
        ),
        code: pluginCode(plugin),
        parts: partStatesOf(plugin),
      })
    )
  );
}

/**
 * A plugin's code as frozen `[path, value]` pairs, in a stable order: the
 * lifecycle functions, then every leaf of `contributes` under its path.
 *
 * Leaves rather than the `contributes` object, because the copies the boot
 * hands around are rebuilt: two copies of one definition hold different
 * containers and the same leaves. A container reached a second time is
 * recorded once, as a reference to the path it was first seen at.
 */
function pluginCode(
  plugin: PluginDefinition
): readonly (readonly [string, unknown])[] {
  const entries: (readonly [string, unknown])[] = PLUGIN_CODE_KEYS.map(key =>
    Object.freeze([key, plugin[key]] as const)
  );
  const seen = new Map<object, string>();
  const walk = (value: unknown, path: string): void => {
    if (!Array.isArray(value) && !isPlainObject(value)) {
      entries.push(Object.freeze([path, value] as const));
      return;
    }
    const first = seen.get(value);
    if (first !== undefined) {
      entries.push(Object.freeze([path, `[seen at ${first}]`] as const));
      return;
    }
    seen.set(value, path);
    const keys = Array.isArray(value)
      ? value.map((_, index) => String(index))
      : Object.keys(value);
    entries.push(
      Object.freeze([
        path,
        `[${Array.isArray(value) ? "array" : "object"} ${keys.join(",")}]`,
      ] as const)
    );
    for (const key of keys) {
      walk((value as Record<string, unknown>)[key], `${path}.${key}`);
    }
  };
  walk(plugin.contributes, "contributes");
  return Object.freeze(entries);
}

/**
 * The first path at which `plugin`'s code differs from what `recorded` held
 * before setup, or undefined when it is the same code.
 *
 * Compared by identity for functions and other objects and by value for
 * primitives, over every lifecycle function and every leaf of `contributes`:
 * a definition swapped for one with another `init`, an auth hook added to
 * its `contributes`, or a route handler replaced, is not the plugin the app
 * listed, whatever its name says.
 */
function replacedCode(
  recorded: PreSetupPlugin,
  plugin: PluginDefinition
): string | undefined {
  const now = pluginCode(plugin);
  const length = Math.max(now.length, recorded.code.length);
  for (let index = 0; index < length; index += 1) {
    const before = recorded.code[index];
    const after = now[index];
    if (
      before === undefined ||
      after === undefined ||
      before[0] !== after[0] ||
      !Object.is(before[1], after[1])
    ) {
      return (before ?? after)?.[0];
    }
  }
  return undefined;
}

/**
 * The config a plugin's `setup` transformers start from: a copy of the
 * settings `config` hands plugin code (`setupConfigKeysOf`), with a copy of
 * the resolved `plugins` (`copyPluginDefinitions`) and a `db` block whose
 * `rawSqlPlugins` is frozen. The live handles (`adapter`, `logger`,
 * `hookRegistry`, `passwordHasher`, `rateLimit`, `storagePlugins`,
 * `imageProcessor`) and `pluginConsent` are not in it; the caller puts the
 * app's own back with `withWithheldConfig` once the transformers have run.
 *
 * A transformer is plugin code. Handed the app's own `db` object, one could
 * add its name to `db.rawSqlPlugins` there, and every later read of that
 * config would grant it: the CLI deriving consent from the config it
 * loaded, a boot retried after a failure, the dev server registering again.
 * Handed the resolved definitions themselves, one could rename another
 * plugin or flip its capabilities in place, and handed the adapter, one
 * would hold the live database handle the listing withholds. Whatever a
 * transformer does to the copies stays in the config it returns. The boot
 * and the CLI both start their transformers from this, so neither hands
 * plugin code a grant.
 *
 * Typed as the config it was derived from, because that is the type a
 * transformer's `setup` declares; the withheld keys are absent at runtime.
 */
export function setupTransformerInput<C extends object>(
  config: C,
  plugins: readonly PluginDefinition[]
): C & { plugins: PluginDefinition[] } {
  const input = copyPlainValues(setupConfigKeysOf(config));
  // Each entity's copy carries the place the app declared it, into whatever a transformer returns
  // for it, so the configuration's check finds it there even when a transformer renamed it.
  traceDeclaredEntities(input);
  input.plugins = copyPluginDefinitions(plugins);
  const db = input.db;
  if (isPlainObject(db) && Array.isArray(db.rawSqlPlugins)) {
    db.rawSqlPlugins = Object.freeze([...(db.rawSqlPlugins as unknown[])]);
  }
  // The `auth` block's login listing arrives frozen for the same reason the
  // `db` block's does: it is what the consent rules read, and a transformer
  // that pushed its own name onto it would grant itself on the next read.
  const auth = input.auth;
  if (isPlainObject(auth) && Array.isArray(auth.loginPlugins)) {
    auth.loginPlugins = Object.freeze([...(auth.loginPlugins as unknown[])]);
  }
  // The AI-app pass listing likewise, in the same block.
  if (isPlainObject(auth) && Array.isArray(auth.aiAppPassPlugins)) {
    auth.aiAppPassPlugins = Object.freeze([
      ...(auth.aiAppPassPlugins as unknown[]),
    ]);
  }
  // The owner's private hosts arrive frozen too. The grant is read from the
  // consent taken before any transformer ran, so editing them changes
  // nothing; frozen, an edit in place fails the transformer and the start
  // names it, rather than reading as if it had worked.
  const security = input.security;
  if (isPlainObject(security) && isPlainObject(security.pluginPrivateHosts)) {
    security.pluginPrivateHosts = frozenLists(security.pluginPrivateHosts);
  }
  return input as C & { plugins: PluginDefinition[] };
}

/** A copy of a record of lists, with the record and every list frozen. */
function frozenLists(
  record: Record<string, unknown>
): Readonly<Record<string, unknown>> {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(record).map(([key, value]) => [
        key,
        Array.isArray(value) ? Object.freeze([...(value as unknown[])]) : value,
      ])
    )
  );
}

/**
 * The plugins the boot granted each capability that needs the app's consent,
 * by name. Decided once, when the boot's plugin list is resolved
 * (`decidePluginGrants`), and read by every place that builds a plugin
 * context, so no later read of a manifest can grant what resolution did not.
 */
export interface PluginGrants {
  /** Plugins whose `ctx.db.raw` is the live database handle. */
  readonly rawSql: readonly string[];
  /** Plugins that may finish logins (`AUTH_LOGIN_RULE`). */
  readonly login: readonly string[];
  /**
   * Plugins given `ctx.auth.aiAppPasses` (`AI_APP_PASSES_RULE`): those whose
   * manifest declared `capabilities.auth.aiAppPasses` when the list was
   * resolved, which the app lists in `auth.aiAppPassPlugins`. Optional so a
   * verdict built before it still reads, holding none.
   */
  readonly aiAppPasses?: readonly string[];
}

/** Nothing granted: what a context built outside a boot receives. */
export const NO_PLUGIN_GRANTS: PluginGrants = Object.freeze({
  rawSql: Object.freeze([]),
  login: Object.freeze([]),
  aiAppPasses: Object.freeze([]),
});

/**
 * The grants the boot registered, or none when the container holds no boot:
 * a context built without one is granted nothing.
 */
export function readPluginGrants(
  getService: (name: string) => unknown
): PluginGrants {
  try {
    return (
      (getService("pluginGrants") as PluginGrants | undefined) ??
      NO_PLUGIN_GRANTS
    );
  } catch {
    return NO_PLUGIN_GRANTS;
  }
}

/**
 * The grants a resolved plugin list holds: every enabled plugin that declares
 * a capability needing consent. Called on a list resolution has already
 * checked (`resolveTransformedPlugins`), where each such plugin is listed by
 * the app and declared the capability before setup, so this records the
 * verdict rather than reaching one. Frozen.
 */
export function decidePluginGrants(
  plugins: readonly PluginDefinition[]
): PluginGrants {
  const granted = (rule: ConsentRule): readonly string[] =>
    Object.freeze(
      plugins
        .filter(plugin => plugin.enabled !== false && rule.declares(plugin))
        .map(plugin => plugin.name)
    );
  return Object.freeze({
    rawSql: granted(RAW_SQL_RULE),
    login: granted(AUTH_LOGIN_RULE),
    aiAppPasses: granted(AI_APP_PASSES_RULE),
  });
}

/** The `PluginConsent` keys that list plugins by name. */
export type ConsentKey = "rawSql" | "login" | "aiAppPasses";

/** One capability that needs the app's consent. */
export interface ConsentRule {
  /** The manifest key, as an author writes it. */
  capability: string;
  /** Where `capabilities` holds it, as the group and the key in it. */
  manifestPath: readonly [group: string, key: string];
  /** What holding it gives the plugin, for the refusal. */
  grants: string;
  /** Whether a plugin's manifest declares the capability. */
  declares: (plugin: PluginDefinition) => boolean;
  /** The names the app lists for it. */
  listed: (consent: PluginConsent) => readonly string[];
  /** The `nextly.config.ts` line that lists exactly `names`. */
  configLine: (names: readonly string[]) => string;
  /** The config key the app lists names under. */
  configKey: string;
  /**
   * The `PluginConsent` key the listing is carried under: one of the
   * name lists, never the owner's private hosts, which grant per plugin.
   */
  consentKey: ConsentKey;
}

const RAW_SQL_RULE: ConsentRule = {
  capability: "capabilities.db.rawSql",
  manifestPath: ["db", "rawSql"],
  grants: "the live database handle at ctx.db.raw, which reaches every table",
  declares: plugin => plugin.capabilities?.db?.rawSql === true,
  listed: consent => consent.rawSql,
  configLine: names =>
    `db: { rawSqlPlugins: [${names.map(name => JSON.stringify(name)).join(", ")}] }`,
  configKey: "db.rawSqlPlugins",
  consentKey: "rawSql",
};

/**
 * Whether a plugin's own declaration makes it login-capable: the manifest
 * capability, or a `determineUser` auth hook, which decides who is signed in.
 *
 * The one definition the consent rule and the introspection summary read, so
 * `nextly plugins info` reports what the consent actually grants rather than
 * what one spelling of the declaration says.
 */
export function isLoginCapable(plugin: PluginDefinition): boolean {
  return (
    plugin.capabilities?.auth?.login === true ||
    typeof plugin.contributes?.auth?.hooks?.determineUser === "function"
  );
}

/**
 * Finishing a login signs in whichever account the plugin names, so a plugin
 * holds this only when the app lists it. Declaring the manifest capability is
 * one spelling; a `determineUser` auth hook is the other, because a hook that
 * answers who is signed in decides the question the login capability exists
 * to gate, whatever its manifest says about logins.
 */
const AUTH_LOGIN_RULE: ConsentRule = {
  capability: "capabilities.auth.login or a determineUser auth hook",
  manifestPath: ["auth", "login"],
  grants:
    "the ability to finish logins with ctx.auth.completeLogin, signing in whichever account it names",
  declares: isLoginCapable,
  listed: consent => consent.login ?? [],
  configLine: names =>
    `auth: { loginPlugins: [${names.map(name => JSON.stringify(name)).join(", ")}] }`,
  configKey: "auth.loginPlugins",
  consentKey: "login",
};

/**
 * Issuing AI-app passes lets an AI app act for each person who connects it,
 * with that person's roles, so a plugin holds it only when the app lists it,
 * as it does for logins: a plugin update cannot add the reach quietly.
 */
const AI_APP_PASSES_RULE: ConsentRule = {
  capability: "capabilities.auth.aiAppPasses",
  manifestPath: ["auth", "aiAppPasses"],
  grants:
    "ctx.auth.aiAppPasses, which issues passes that let AI apps act for the people who connect them",
  declares: plugin => plugin.capabilities?.auth?.aiAppPasses === true,
  listed: consent => consent.aiAppPasses ?? [],
  configLine: names =>
    `auth: { aiAppPassPlugins: [${names.map(name => JSON.stringify(name)).join(", ")}] }`,
  configKey: "auth.aiAppPassPlugins",
  consentKey: "aiAppPasses",
};

/** Every capability that needs the app's consent, one rule each. */
export const CONSENT_RULES: readonly ConsentRule[] = [
  RAW_SQL_RULE,
  AUTH_LOGIN_RULE,
  AI_APP_PASSES_RULE,
];

/**
 * The name each resolved plugin copy carried when the boot decided its
 * grants, keyed on that copy.
 *
 * Filled by `resolveTransformedPlugins` after the consent checks, read by
 * `bootNameOf` at every later boundary. A map rather than a frozen property:
 * an `init` that assigns `this.name` is plugin code touching its own
 * definition and must not fail the boot, so the definition stays writable
 * and the recorded answer is what every grant check reads.
 */
const bootNames = new WeakMap<PluginDefinition, string>();

/**
 * The name the boot resolved `plugin` under — the identity its grants were
 * decided against. Falls back to the live name for a plugin no boot
 * resolved, such as a hand-built fixture or a context built outside a boot,
 * which hold no recorded verdict either.
 */
export function bootNameOf(plugin: PluginDefinition): string {
  return bootNames.get(plugin) ?? plugin.name;
}

/** Record the name the boot resolved `plugin` under, for `bootNameOf`. */
export function recordBootName(plugin: PluginDefinition): void {
  bootNames.set(plugin, plugin.name);
}

/**
 * Refuse the boot when an enabled plugin declares a capability the app has
 * not listed it for.
 *
 * Every unlisted plugin is named at once, with the whole line to write: the
 * names already listed plus the missing ones, so pasting it fixes the
 * configuration in one edit. A disabled plugin is skipped, as every other
 * manifest check skips it: it runs nothing, so it holds nothing.
 */
export function assertPluginConsent(
  plugins: readonly PluginDefinition[],
  consent: PluginConsent
): void {
  for (const rule of CONSENT_RULES) {
    const listed = rule.listed(consent);
    const unlisted = plugins
      .filter(plugin => plugin.enabled !== false && rule.declares(plugin))
      .map(plugin => plugin.name)
      .filter(name => !listed.includes(name));
    if (unlisted.length === 0) continue;
    const line = rule.configLine([...new Set([...listed, ...unlisted])]);
    const who =
      unlisted.length === 1
        ? `Plugin "${unlisted[0]}" declares`
        : `Plugins ${unlisted.map(name => `"${name}"`).join(", ")} declare`;
    throw resolutionError(
      "capability-not-listed",
      `${who} ${rule.capability}, which grants ${rule.grants}, but the app does not list ${unlisted.length === 1 ? "it" : "them"}. ` +
        `Review the plugin, then add this line to nextly.config.ts: ${line}`,
      {
        plugins: unlisted,
        capability: rule.capability,
        configLine: line,
        consentKey: rule.consentKey,
      }
    );
  }
}

/**
 * The refusal `assertPluginConsent` raises, reworded for an app whose
 * listing is `createTestNextly`'s `pluginConsent` option rather than
 * `nextly.config.ts`: the same refusal, naming the option to pass, with every
 * name already listed there plus the missing ones. Anything else is returned
 * as it is.
 */
export function namingTestConsentOption(
  error: unknown,
  consent: PluginConsent | undefined
): unknown {
  if (!NextlyError.is(error)) return error;
  const context = error.logContext ?? {};
  if (context.reason !== "capability-not-listed") return error;
  const rule = CONSENT_RULES.find(
    entry => entry.consentKey === context.consentKey
  );
  if (rule === undefined || !Array.isArray(context.plugins)) return error;
  const names = [
    ...new Set([
      ...(consent?.[rule.consentKey] ?? []),
      ...context.plugins.map(String),
    ]),
  ];
  const option = `pluginConsent: { ${rule.consentKey}: [${names.map(name => JSON.stringify(name)).join(", ")}] }`;
  const refusal = resolutionError(
    "capability-not-listed",
    `${error.logMessage ?? error.message} Under createTestNextly the app's listing is its pluginConsent option: pass ${option}.`,
    { ...context, testOption: option }
  );
  return Object.assign(refusal, { cause: error });
}

/**
 * Refuse a capability that needs the app's consent when a `setup` transformer
 * introduced it.
 *
 * The app's listing names a plugin it reviewed: the manifest that plugin
 * declares under that name. On the transformed list a plugin holds the
 * capability only when the plugins recorded before setup
 * (`recordPreSetupPlugins`) had an entry with the same name declaring it. A
 * transformer that renames a plugin onto a listed name, adds a plugin under
 * one, or adds the capability to a plugin that did not declare it would
 * otherwise inherit a grant the app made for something else. A plugin under
 * a listed name whose code differs from the recorded plugin's is refused too
 * (`plugin-code-replaced-by-setup`): a transformer that drops the listed
 * plugin and renames itself onto the name, or swaps in a definition with
 * another `init`, keeps the name and the declaration and replaces what runs
 * under them. Judged against
 * the record rather than the definitions, so an edit a transformer makes in
 * place reaches only the transformed list. Disabled plugins are skipped, as
 * `assertPluginConsent` skips them.
 */
export function assertConsentDeclaredBeforeSetup(
  declared: readonly PreSetupPlugin[],
  transformed: readonly PluginDefinition[],
  consent: PluginConsent = NO_PLUGIN_CONSENT
): void {
  for (const { grant, holds } of setupGuardedGrants(consent)) {
    for (const plugin of transformed) {
      if (plugin.enabled === false || !holds(plugin)) continue;
      const refusal = setupConsentRefusal(grant, plugin, declared);
      if (refusal !== undefined) throw refusal;
    }
  }
}

/** What the check against the pre-setup record reads of a grant. */
type SetupGuardedGrant = Pick<
  ConsentRule,
  "capability" | "grants" | "declares"
>;

/**
 * The owner's private hosts, as a grant the pre-setup record guards.
 *
 * Granted by name, like the listings, so it belongs to the plugin the owner
 * configured under that name: a transformer that drops that plugin and puts
 * itself under the name, or replaces its code, must not inherit the hosts.
 * Recorded as the manifest's `capabilities.net.outbound`, which a plugin must
 * declare for the hosts to reach it at all.
 */
const PRIVATE_HOSTS_GRANT: SetupGuardedGrant = {
  capability: "capabilities.net.outbound",
  grants:
    "ctx.fetch to the loopback and private hosts security.pluginPrivateHosts names for it",
  declares: plugin => plugin.capabilities?.net?.outbound !== undefined,
};

/**
 * Every grant a `setup` transformer is checked against, with which plugins
 * on the transformed list hold it: each consent listing's capability, and
 * `capabilities.net.outbound` for a plugin the owner names private hosts
 * for. One check serves all of them, so a swapped plugin is refused the same
 * way whichever grant it was after.
 */
function setupGuardedGrants(consent: PluginConsent): readonly {
  grant: SetupGuardedGrant;
  holds: (plugin: PluginDefinition) => boolean;
}[] {
  return [
    ...CONSENT_RULES.map(rule => ({ grant: rule, holds: rule.declares })),
    {
      grant: PRIVATE_HOSTS_GRANT,
      holds: plugin =>
        PRIVATE_HOSTS_GRANT.declares(plugin) &&
        privateHostsFor(consent, plugin.name).length > 0,
    },
  ];
}

/**
 * Why `plugin`, which holds `rule`'s capability on the transformed list, may
 * not hold it, or undefined when the record shows it declared the capability
 * under this name, with this code, before setup.
 */
function setupConsentRefusal(
  rule: SetupGuardedGrant,
  plugin: PluginDefinition,
  declared: readonly PreSetupPlugin[]
): NextlyError | undefined {
  const configured = declared.find(entry => entry.name === plugin.name);
  if (configured?.declares.includes(rule.capability)) {
    const replaced = replacedCode(configured, plugin);
    if (replaced === undefined) return undefined;
    return resolutionError(
      "plugin-code-replaced-by-setup",
      `A setup transformer changed the code of plugin "${plugin.name}" (${replaced}), which declares ${rule.capability}. That capability grants ${rule.grants}, and the app's listing covers the plugin it configured, with that plugin's own code. ` +
        `Leave the definitions of plugins that declare ${rule.capability} as configured in setup transformers.`,
      { plugin: plugin.name, capability: rule.capability, path: replaced }
    );
  }
  const what =
    configured === undefined
      ? `A setup transformer added plugin "${plugin.name}", or renamed another plugin to that name, and it declares ${rule.capability}`
      : `A setup transformer added ${rule.capability} to plugin "${plugin.name}", whose own manifest does not declare it`;
  return resolutionError(
    "capability-added-by-setup",
    `${what}. That capability grants ${rule.grants}, and the app's listing covers only a plugin that declares it in its own manifest under the listed name. ` +
      `Declare ${rule.capability} in the manifest of the plugin the app configures, rather than in a setup transformer.`,
    { plugin: plugin.name, capability: rule.capability }
  );
}

/**
 * One warning for each name the app lists that matches no configured plugin.
 *
 * Such an entry grants nothing today, and is not a failure: an app keeps its
 * listing while it removes or renames a plugin. It is named because it is a
 * grant waiting for whatever next arrives under that name, and because a
 * misspelt name reads as a listing that works.
 */
export function unmatchedConsentWarnings(
  plugins: readonly PluginDefinition[],
  consent: PluginConsent
): string[] {
  const configured = new Set(plugins.map(plugin => plugin.name));
  return CONSENT_RULES.flatMap(rule =>
    [...new Set(rule.listed(consent))]
      .filter(name => !configured.has(name))
      .map(
        name =>
          `${rule.configKey} lists "${name}", which matches no configured plugin, so it grants nothing. Remove it, or correct the name if it is misspelt.`
      )
  );
}
