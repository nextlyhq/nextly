/**
 * What a plugin declares it may do, provides, and needs.
 *
 * Nextly runs plugins as trusted code in the host's own process; nothing here
 * is a sandbox, and it is not trying to be one. A manifest is a REVIEWABLE
 * CONTRACT: it makes the reach of a plugin legible before it is installed, and
 * it is what the runtime surfaces enforce — `ctx.fetch` exists only for a
 * plugin that declared the hosts it calls, and the settings store encrypts
 * exactly the keys named as secrets.
 *
 * Every refusal here is a boot failure. A manifest that is wrong is wrong
 * before anything runs, and starting anyway means discovering it later through
 * a surface that quietly did not exist.
 *
 * @module plugins/capabilities
 * @since 1.0.0
 */
import { z } from "zod";

import {
  AI_CAPABILITY,
  AI_LOCK_OFF,
  AI_SERVICE,
} from "../domains/ai/ai-contract";
import {
  forgetAILock,
  recordAILock,
  type AILockSources,
} from "../domains/ai/ai-switch";
import { SCHEMA_VERSION_SHAPE } from "../domains/schema/migrate/plugin/schema-version-shape";
import {
  PAGE_METADATA_CAPABILITY,
  PAGE_METADATA_SERVICE,
} from "../runtime/seo/page-metadata-contract";
import {
  PLUGIN_SETTING_KEY_LENGTH,
  PLUGIN_SETTING_OWNER_LENGTH,
} from "../schemas/plugin-settings/widths";

import type { PluginDefinition } from "./plugin-context";
import { resolutionError } from "./resolution-error";
import { outboundEntry } from "./runtime/address-rules";
import {
  describedTimeout,
  isOutboundTimeout,
  MAX_TIMEOUT_SECONDS,
} from "./runtime/outbound-timeout";
import { isValidRange, satisfiesRange } from "./semver-range";

/**
 * The SHAPE of a manifest, strict at every level.
 *
 * Checked before anything reads it, because each semantic check below assumes
 * the shape: `outbound: "api.stripe.com"` as a string was iterated by
 * character and reported the host "a", and a misspelled nested key —
 * `net: { outBound }`, `db: { rawSQL }` — was simply not read, so the plugin
 * booted without the `ctx.fetch` it declared. A key the manifest does not
 * define is a typo, at any depth.
 */
const MANIFEST_SHAPE = z.object({
  capabilities: z
    .strictObject({
      // `timeoutSeconds` is judged before the shape (`assertOutboundTimeout`),
      // so here it needs only to be a known key.
      net: z
        .strictObject({
          outbound: z.array(z.string()),
          timeoutSeconds: z.number().optional(),
        })
        .optional(),
      db: z.strictObject({ rawSql: z.boolean().optional() }).optional(),
      secrets: z.array(z.string().min(1)).optional(),
      auth: z.strictObject({ login: z.boolean().optional() }).optional(),
      // `ctx.publicDocuments`, which the app must also list the plugin for
      // (`security.publicDocumentPlugins`, checked in `plugin-consent.ts`).
      publicDocuments: z.boolean().optional(),
    })
    .optional(),
  provides: z.array(z.string().min(1)).optional(),
  requires: z
    .record(
      z.string().min(1),
      // Non-empty first: semver reads "" as "*", which would accept any
      // provider version for a range nobody wrote.
      z.string().min(1).refine(isValidRange, { message: "not a semver range" })
    )
    .optional(),
  // The rule every migration module's version is held to as well.
  schemaVersion: SCHEMA_VERSION_SHAPE.optional(),
});

/** Refuse a manifest whose shape is not the one the runtime reads. */
function assertManifestShape(plugin: PluginDefinition): void {
  const parsed = MANIFEST_SHAPE.safeParse({
    capabilities: plugin.capabilities,
    provides: plugin.provides,
    requires: plugin.requires,
    schemaVersion: plugin.schemaVersion,
  });
  if (parsed.success) return;
  const issue = parsed.error.issues[0];
  const at = issue.path.join(".");
  // The two refusals that had their own reasons before the shape was checked
  // whole keep them, so an operator's log search still finds them.
  if (at === "capabilities" && issue.code === "unrecognized_keys") {
    const key = issue.keys[0];
    throw resolutionError(
      "unknown-capability",
      `Plugin "${plugin.name}" declares an unknown capability "${key}".`,
      { plugin: plugin.name, capability: key }
    );
  }
  if (at === "schemaVersion") {
    throw resolutionError(
      "invalid-schema-version",
      `Plugin "${plugin.name}" declares schemaVersion ${String(plugin.schemaVersion)}; it must be a positive integer.`,
      { plugin: plugin.name, schemaVersion: plugin.schemaVersion }
    );
  }
  throw resolutionError(
    "invalid-manifest",
    `Plugin "${plugin.name}" declares an invalid manifest at "${at}": ${issue.message}.`,
    { plugin: plugin.name, path: at, issue: issue.message }
  );
}

/** A dotted-quad, which the hostname pattern would otherwise accept. */
const IP_LITERAL = /^\d{1,3}(\.\d{1,3}){3}$/;

/**
 * A hostname, or one leading `*.` wildcard.
 *
 * IP literals are refused deliberately. An allowlist is a statement about WHO
 * a plugin talks to, and an address is not who anybody is — it changes hands,
 * and `ctx.fetch` resolves names to addresses itself precisely so the answer
 * cannot be swapped underneath the check.
 */
const OUTBOUND_HOST =
  /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;

/**
 * The one name with no dot that a manifest may still declare.
 *
 * The pattern above requires a dot, so `capabilities.net.outbound:
 * ["localhost"]` failed BOOT — which made the documented development-only
 * loopback exception unreachable through a real manifest: no plugin could
 * declare the host it needs to reach a fake provider in its own tests.
 *
 * Accepting the name here is not what permits the connection. `ctx.fetch`
 * still resolves it and refuses a loopback address outside development, so
 * production is unchanged by this.
 */
const LOOPBACK_HOST = "localhost";

function plugins(all: PluginDefinition[]): PluginDefinition[] {
  // A disabled plugin contributes nothing, so it neither provides a capability
  // another plugin could require nor has a manifest worth enforcing.
  return all.filter(plugin => plugin.enabled !== false);
}

/**
 * Refuse an outbound entry that is not a hostname, optionally with a port.
 *
 * Split by the same parser `ctx.fetch` matches with, so an entry the manifest
 * accepts is one the runtime reads the same way.
 */
function assertOutboundHosts(plugin: PluginDefinition): void {
  for (const entry of plugin.capabilities?.net?.outbound ?? []) {
    if (!isOutboundEntry(entry)) {
      throw resolutionError(
        "invalid-outbound-host",
        `Plugin "${plugin.name}" declares an outbound host that is not a hostname with an optional port: "${entry}".`,
        { plugin: plugin.name, host: entry }
      );
    }
  }
}

/**
 * Refuse an outbound time limit declared without outbound hosts, or one that
 * is not a whole number of seconds from 1 to 300.
 *
 * Run before the shape check, so a limit declared without hosts is refused by
 * its own name rather than as a missing `outbound`. Only `ctx.fetch` reads the
 * limit, so without hosts it raises nothing and would read as reach the plugin
 * does not have. Read through optional chaining, since the shape is not yet
 * known to be right.
 */
function assertOutboundTimeout(plugin: PluginDefinition): void {
  const declared: unknown = plugin.capabilities?.net?.timeoutSeconds;
  if (declared === undefined) return;
  const outbound: unknown = plugin.capabilities?.net?.outbound;
  if (outbound === undefined) {
    throw resolutionError(
      "invalid-outbound-timeout",
      `Plugin "${plugin.name}" declares capabilities.net.timeoutSeconds without capabilities.net.outbound.`,
      { plugin: plugin.name, problem: "without-outbound" }
    );
  }
  if (isOutboundTimeout(declared)) return;
  const shown = describedTimeout(declared);
  throw resolutionError(
    "invalid-outbound-timeout",
    `Plugin "${plugin.name}" declares capabilities.net.timeoutSeconds ${shown}; it must be a whole number of seconds from 1 to ${MAX_TIMEOUT_SECONDS}.`,
    { plugin: plugin.name, problem: "out-of-range", timeoutSeconds: shown }
  );
}

/** Whether an outbound entry is a hostname, optionally with a valid port. */
function isOutboundEntry(entry: string): boolean {
  const { pattern: host, port } = outboundEntry(entry);
  // An IP literal is a valid hostname as far as the pattern is concerned —
  // every label is digits — so it is refused explicitly. An allowlist is a
  // statement about WHO a plugin talks to, and an address is not who anybody
  // is.
  if (IP_LITERAL.test(host)) return false;
  if (host !== LOOPBACK_HOST && !OUTBOUND_HOST.test(host)) return false;
  return port === undefined || (port >= 1 && port <= 65_535);
}

/**
 * Refuse a secret path that is empty, repeated, absent from the schema, or
 * names a group or a value that cannot be a string.
 */
function assertSecretPaths(plugin: PluginDefinition): void {
  const secrets = plugin.capabilities?.secrets ?? [];
  // Secrets name settings, so they mean nothing without a settings schema:
  // nothing would ever be stored for them to encrypt.
  if (secrets.length > 0 && !plugin.contributes?.settings) {
    throw resolutionError(
      "secrets-without-settings",
      `Plugin "${plugin.name}" declares secret paths but no settings schema (contributes.settings) for them to name.`,
      { plugin: plugin.name }
    );
  }
  const seen = new Set<string>();
  for (const path of secrets) {
    assertSecretPath(plugin, path, seen);
    seen.add(path);
  }
}

/**
 * Refuse one secret path that is empty, repeated, unknown, a group, or a
 * value that cannot be a string.
 */
function assertSecretPath(
  plugin: PluginDefinition,
  path: string,
  seen: ReadonlySet<string>
): void {
  if (typeof path !== "string" || path.length === 0) {
    throw resolutionError(
      "invalid-secret-path",
      `Plugin "${plugin.name}" declares an empty secret path.`,
      { plugin: plugin.name }
    );
  }
  if (seen.has(path)) {
    throw resolutionError(
      "invalid-secret-path",
      `Plugin "${plugin.name}" declares the secret path "${path}" twice.`,
      { plugin: plugin.name, path }
    );
  }
  // A secret path the schema does not have is a credential stored in plain
  // text, because nothing matches it on the way in and nothing redacts it on
  // the way out — and it fails silently, which is the worst way for that to
  // be wrong.
  if (!schemaHasPath(plugin, path)) {
    throw resolutionError(
      "unknown-secret-path",
      `Plugin "${plugin.name}" declares the secret path "${path}", which its settings schema does not contain.`,
      { plugin: plugin.name, path }
    );
  }
  // A secret is a credential, which is a string. A path naming a group or a
  // number booted, and then every save failed with "A secret setting must be
  // a string" — found by the operator, not the author.
  const target = secretPathTarget(
    plugin.contributes?.settings,
    path.split(".")
  );
  if (target === "group") {
    throw resolutionError(
      "secret-path-names-group",
      `Plugin "${plugin.name}" declares the secret path "${path}", which names a group of settings rather than one value; name the value inside it.`,
      { plugin: plugin.name, path }
    );
  }
  if (target === "non-string") {
    throw resolutionError(
      "secret-path-not-string",
      `Plugin "${plugin.name}" declares the secret path "${path}", which names a value that cannot be a string; a secret is stored as a string.`,
      { plugin: plugin.name, path }
    );
  }
}

/** What a secret path reaches, where the walk is certain of it. */
type SecretPathTarget = "group" | "non-string" | null;

/**
 * What a path, followed through object shapes, records and arrays, ends at:
 * `"group"` for an object, record or array, `"non-string"` for a leaf that
 * cannot hold a string, and null for anything else.
 *
 * A `*` over an object shape stands for every member, so each member is
 * followed and the path is refused when any of them ends badly: `mapSecrets`
 * hands each one to the sealer. A member that does not contain the rest of
 * the path is not one the path names.
 *
 * Answers null where the walk is not certain. A union, a pipe or a lazy schema
 * on the way is left to the existence check above and to the write-time
 * refusal of a non-string secret.
 */
function secretPathTarget(
  node: unknown,
  segments: readonly string[]
): SecretPathTarget {
  if (!node) return null;
  if (segments.length === 0) return finalTarget(node);
  const [segment, ...rest] = segments;
  const shape = objectShape(node);
  if (shape === null) {
    return segment === "*"
      ? secretPathTarget(
          recordValueSchema(node) ?? arrayElementSchema(node),
          rest
        )
      : null;
  }
  if (segment !== "*") {
    return Object.hasOwn(shape, segment)
      ? secretPathTarget(shape[segment], rest)
      : null;
  }
  return worstTarget(
    Object.values(shape).map(member => secretPathTarget(member, rest))
  );
}

/** What the node a secret path ends at is, where that is certain. */
function finalTarget(node: unknown): SecretPathTarget {
  if (isGroupSchema(node)) return "group";
  return isNonStringLeaf(node) ? "non-string" : null;
}

/** The answer for a wildcard: a group anywhere first, then a non-string. */
function worstTarget(targets: readonly SecretPathTarget[]): SecretPathTarget {
  if (targets.includes("group")) return "group";
  return targets.includes("non-string") ? "non-string" : null;
}

/** Whether a schema node is an object, record or array. */
function isGroupSchema(node: unknown): boolean {
  return (
    objectShape(node) !== null ||
    recordValueSchema(node) !== null ||
    arrayElementSchema(node) !== null
  );
}

/**
 * The identifier widths the settings storage declares on MySQL — the bounded
 * one of the three dialects, and therefore the ceiling a portable manifest has
 * to fit. The widths the column declarations are written with, not restated,
 * so a widened column loosens the refusal with it.
 */
const SETTINGS_OWNER_MAX = PLUGIN_SETTING_OWNER_LENGTH;
const SETTINGS_KEY_MAX = PLUGIN_SETTING_KEY_LENGTH;

/**
 * Refuse settings identifiers the storage cannot hold.
 *
 * The owner column carries the plugin's name and the key column a top-level
 * schema key, both bounded on MySQL: a longer one booted normally on every
 * dialect and failed its first `ctx.settings.set()` under MySQL's strict
 * mode — or truncated into a collision under permissive modes. A bound the
 * narrowest dialect enforces is a property of the storage, not of MySQL, so
 * the refusal holds on all three.
 */
function assertSettingsIdentifiers(plugin: PluginDefinition): void {
  const schema = plugin.contributes?.settings;
  if (!schema) return;
  if (plugin.name.length > SETTINGS_OWNER_MAX) {
    throw resolutionError(
      "plugin-name-too-long-for-settings",
      `Plugin "${plugin.name}" stores settings, and its name is longer than the ${SETTINGS_OWNER_MAX} characters the settings storage holds.`,
      { plugin: plugin.name, maxLength: SETTINGS_OWNER_MAX }
    );
  }
  for (const key of Object.keys(schema.shape)) {
    if (key.length > SETTINGS_KEY_MAX) {
      throw resolutionError(
        "settings-key-too-long",
        `Plugin "${plugin.name}" declares the settings key "${key}", which is longer than the ${SETTINGS_KEY_MAX} characters the settings storage holds.`,
        { plugin: plugin.name, key, maxLength: SETTINGS_KEY_MAX }
      );
    }
  }
}

/**
 * Check every plugin's own manifest: its outbound time limit, its shape
 * (schema version included), the hosts it names, the secrets it lists, and
 * its settings identifiers.
 */
export function validateCapabilities(all: PluginDefinition[]): void {
  for (const plugin of plugins(all)) {
    assertOutboundTimeout(plugin);
    assertManifestShape(plugin);
    assertOutboundHosts(plugin);
    assertSecretPaths(plugin);
    assertSettingsIdentifiers(plugin);
  }
}

/**
 * The object shape a schema node exposes, or null when it has none.
 *
 * Optionals, nullables and defaults wrap the type they decorate, so the shape
 * lives one or more levels in; a record has no enumerable keys at all and is
 * reported as null rather than as an empty object, which would refuse every
 * key under it.
 */
function objectShape(node: unknown): Record<string, unknown> | null {
  let current = node;
  // Bounded rather than `while (true)`: a malformed schema must not spin.
  for (let depth = 0; depth < 10; depth += 1) {
    const shape = (current as { shape?: unknown }).shape;
    if (shape !== null && typeof shape === "object") {
      return shape as Record<string, unknown>;
    }
    const def = (current as { _zod?: { def?: { innerType?: unknown } } })._zod
      ?.def;
    if (def?.innerType === undefined) return null;
    current = def.innerType;
  }
  return null;
}

/**
 * The schema a record's VALUES carry, or null when this is not a record.
 *
 * Unwrapped the same way {@link objectShape} unwraps, because a record is just
 * as likely to be optional or defaulted as an object is.
 */
function recordValueSchema(node: unknown): unknown {
  let current = node;
  for (let depth = 0; depth < 10; depth += 1) {
    const def = (
      current as {
        _zod?: { def?: { innerType?: unknown; valueType?: unknown } };
      }
    )._zod?.def;
    if (def?.valueType !== undefined) return def.valueType;
    if (def?.innerType === undefined) return null;
    current = def.innerType;
  }
  return null;
}

/**
 * The schema an ARRAY's elements carry, or null when this is not an array.
 *
 * Unwrapped like its siblings, because an array is no less likely to arrive
 * optional or defaulted than an object is.
 */
function arrayElementSchema(node: unknown): unknown {
  let current = node;
  for (let depth = 0; depth < 10; depth += 1) {
    const def = (
      current as {
        _zod?: { def?: { element?: unknown; innerType?: unknown } };
      }
    )._zod?.def;
    if (def?.element !== undefined) return def.element;
    if (def?.innerType === undefined) return null;
    current = def.innerType;
  }
  return null;
}

/**
 * Zod type names whose instances cannot have anything BENEATH them, so a path
 * still holding segments at one of them names a place that does not exist.
 *
 * Anything absent from this set — a union, a pipe, a lazy schema, `unknown` —
 * keeps the "cannot enumerate, accept" answer below, because refusing a
 * declaration this feature exists to support is the worse error. Membership is
 * about what CAN be proven: a string is provably a leaf; what a lazy schema
 * produces is provably nothing until it is asked.
 */
const LEAF_SCHEMA_TYPES = new Set([
  "string",
  "number",
  "int",
  "boolean",
  "bigint",
  "date",
  "symbol",
  "null",
  "undefined",
  "literal",
  "nan",
  "file",
  "blob",
]);

/**
 * The type name of a schema node that is a LEAF no further segment can
 * descend into, or null when it is not one.
 *
 * Unwraps the same wrappers the probes above unwrap before reading the type
 * name, so an optional string is a leaf exactly where a required one is.
 */
function leafType(node: unknown): string | null {
  let current = node;
  for (let depth = 0; depth < 10; depth += 1) {
    const def = (
      current as {
        _zod?: { def?: { innerType?: unknown; type?: unknown } };
      }
    )._zod?.def;
    if (def?.innerType !== undefined) {
      current = def.innerType;
      continue;
    }
    return typeof def?.type === "string" && LEAF_SCHEMA_TYPES.has(def.type)
      ? def.type
      : null;
  }
  return null;
}

/**
 * Leaf types that may hold a string. A literal is kept here whatever its
 * value: telling a string literal from a numeric one is not worth a second
 * reading of the definition, and the write-time check still refuses it.
 */
const STRING_LEAF_TYPES = new Set(["string", "literal"]);

/** Whether a schema node is a leaf that can never hold a string. */
function isNonStringLeaf(node: unknown): boolean {
  const type = leafType(node);
  return type !== null && !STRING_LEAF_TYPES.has(type);
}

/**
 * The alternatives a union offers, or null when this is not a union.
 *
 * Unwrapped like its siblings, because a union is no less likely to arrive
 * optional or defaulted than an object is. Discriminated unions carry the
 * same `options` array in their definition, so both spellings answer here.
 */
function unionOptions(node: unknown): unknown[] | null {
  let current = node;
  for (let depth = 0; depth < 10; depth += 1) {
    const def = (
      current as {
        _zod?: { def?: { innerType?: unknown; options?: unknown } };
      }
    )._zod?.def;
    if (Array.isArray(def?.options)) return def.options;
    if (def?.innerType === undefined) return null;
    current = def.innerType;
  }
  return null;
}

/**
 * Whether a plugin's declared settings schema contains a path.
 *
 * Every CONCRETE segment is resolved, not just the first. Checking only the
 * head accepted `providers.google.clientSecrett` on the strength of
 * `providers` existing — and a secret path that matches nothing is not an
 * inert typo: `mapSecrets` then never finds the real `clientSecret`, so that
 * credential is stored in plain text and returned unredacted by
 * `getRedacted()`. The silent failure this check exists to prevent is
 * precisely the one a head-only check waves through.
 *
 * A `*` and a record key both match any NAME, which says nothing about what
 * lies beneath them: `providers.*.clientSecrett` is the same typo one level
 * down, and stopping at the wildcard waved it through exactly as stopping at
 * the head did. So a wildcard descends into the record's value schema and the
 * remaining concrete segments are checked against it.
 *
 * Acceptance is reserved for what genuinely cannot be enumerated — a shape
 * that is neither an object nor a record — because refusing there would
 * reject declarations this feature exists to support.
 */
function schemaHasPath(plugin: PluginDefinition, path: string): boolean {
  const schema = plugin.contributes?.settings;
  // Unreachable through `assertSecretPaths`, which refuses secrets without a
  // schema first; kept so the walk below never reads an absent schema.
  if (!schema) return true;
  return schemaHasPathFrom(schema, path);
}

/**
 * What a segment meets at a schema node that is neither object nor array nor
 * record: descend into the record's values, or a final yes/no.
 *
 * A DISJOINT return rather than a boolean, because the record case has to
 * hand the loop its next node — a `null | unknown` shape would read as
 * "refuse" the moment a record's value schema is itself null.
 */
type NonObjectStep = { descend: unknown } | { match: boolean };

/**
 * Resolve one segment against a node that is not a plain object shape.
 *
 * An array holds its elements under a def of their own, which none of the
 * other probes read: `recordValueSchema` answers null for one, and accepting
 * on that let `providers.*.clientSecrett` pass over a list — the same typo
 * the object walk refuses, waved through because the list spelled its
 * children differently. A `*` means each element, so the rest of the path is
 * checked against the element schema; a NAME matches no element, because
 * none of them has one.
 *
 * A leaf with segments left is a typo of the same kind the object walk
 * refuses: `clientSecret.typo` over `clientSecret: z.string()` names a place
 * inside a string, which does not exist — and accepting it left `mapSecrets`
 * matching nothing, so the real credential was stored in plain text and
 * returned unredacted.
 *
 * A union's alternatives ARE enumerable — each is a schema a value may take —
 * so the remaining path is checked against every option and held only when
 * one of them contains it. Treating unions as opaque let `credentials.clientSecrett`
 * pass over a union whose every variant spells `clientSecret`, the same silent
 * credential exposure the other probes close.
 *
 * What remains is genuinely not enumerable — a pipe, a lazy schema or
 * `unknown` — and refusing there would reject declarations this feature
 * exists to support.
 */
function nonObjectStep(
  node: unknown,
  segment: string,
  rest: string
): NonObjectStep {
  const elementSchema = arrayElementSchema(node);
  if (elementSchema !== null) {
    if (segment !== "*") return { match: false };
    if (rest === "") return { match: true };
    return { match: schemaHasPathFrom(elementSchema, rest) };
  }
  const valueSchema = recordValueSchema(node);
  if (valueSchema !== null) return { descend: valueSchema };
  const options = unionOptions(node);
  if (options !== null) {
    const suffix = rest === "" ? segment : `${segment}.${rest}`;
    return { match: options.some(option => schemaHasPathFrom(option, suffix)) };
  }
  if (leafType(node) !== null) return { match: false };
  return { match: true };
}

/**
 * The same walk, entered partway down rather than at a plugin's root.
 *
 * Split out so the wildcard branches above can ask the question of each value
 * in turn; `schemaHasPath` takes a plugin because that is what its callers
 * hold, and re-deriving the traversal here would be a second implementation
 * of it.
 */
function schemaHasPathFrom(node: unknown, path: string): boolean {
  let current: unknown = node;
  const segments = path.split(".");
  for (let at = 0; at < segments.length; at += 1) {
    const segment = segments[at];
    const rest =
      at + 1 < segments.length ? segments.slice(at + 1).join(".") : "";
    const shape = objectShape(current);
    if (shape === null) {
      const step = nonObjectStep(current, segment, rest);
      if ("descend" in step) {
        current = step.descend;
        continue;
      }
      return step.match;
    }
    if (segment === "*") {
      if (rest === "") return true;
      return Object.values(shape).some(value => schemaHasPathFrom(value, rest));
    }
    if (!Object.hasOwn(shape, segment)) return false;
    current = shape[segment];
  }
  return true;
}

/** Which plugin provides each capability name, and at what version. */
export function resolveProvides(
  all: PluginDefinition[]
): Map<string, { plugin: string; version: string }> {
  const provided = new Map<string, { plugin: string; version: string }>();
  for (const plugin of plugins(all)) {
    for (const capability of plugin.provides ?? []) {
      const existing = provided.get(capability);
      if (existing) {
        // REFUSED rather than overwritten. Replacing the first provider made
        // the winner depend on the order the plugins happen to sit in the
        // config array, so a consumer's version requirement passed or failed
        // for a reason no manifest records — and nothing downstream can tell
        // which implementation it actually got. Both names, because with one
        // the reader has to go and find the other.
        throw resolutionError(
          "capability-provided-twice",
          `Plugins "${existing.plugin}" and "${plugin.name}" both provide the capability "${capability}".`,
          { capability, providers: [existing.plugin, plugin.name] }
        );
      }
      provided.set(capability, {
        plugin: plugin.name,
        version: plugin.version,
      });
    }
  }
  return provided;
}

/** A recorded provider: the started plugin's name and its version. */
interface RecordedProvider {
  plugin: string;
  version: string;
}

const globalForCapabilityProviders = globalThis as unknown as {
  __nextly_capabilityProviders?: ReadonlyMap<string, RecordedProvider>;
  __nextly_aiProviderPermissions?: ReadonlySet<string>;
};

/** One permission's key in {@link aiProviderPermissions}. */
export function permissionKey(permission: {
  action: string;
  resource: string;
}): string {
  return `${permission.action}\u0000${permission.resource}`;
}

/** The site settings the boot records beside its providers. */
export interface CapabilitySettings {
  /** The config's AI setting, as written: only `"off"` locks AI off. */
  ai?: unknown;
  /**
   * The lock's sources as the start copied them before any plugin's `setup`
   * ran (`aiLockSnapshot`). Given, the lock is recorded from them, so nothing
   * a `setup` or `init` did to the environment or the config since can lift
   * it; without them, from `ai` and the environment as they are now.
   */
  aiLock?: AILockSources;
}

/**
 * Record which started plugin provides each capability, for code that acts on
 * a capability at request time rather than at boot, such as the route helpers
 * asking the page-metadata provider for a page's head.
 *
 * Given the plugins whose `init` ran, and written by the same boot step that
 * records them, so the answer is this boot's and never the configuration's: a
 * plugin enabled by a config reload never started, so it contributes no
 * service and cannot be the provider asked. On globalThis, like the other boot
 * registries, so it survives the module re-evaluation Next.js does. An empty
 * list clears it, as a boot that started no plugins must.
 *
 * Built by {@link resolveProvides}, so a capability two plugins provide is
 * refused here as it is at boot validation.
 *
 * @throws NextlyError for a page-metadata provider that contributes no
 * resolver service: the route helpers would ask it for every page.
 * @throws NextlyError for an AI provider that contributes no `ai` service:
 * every AI run and status would ask it.
 */
export function recordCapabilityProviders(
  started: PluginDefinition[],
  settings: CapabilitySettings = {}
): void {
  const provided = resolveProvides(started);
  const pageMetadata = provided.get(PAGE_METADATA_CAPABILITY);
  if (pageMetadata !== undefined) {
    const definition = started.find(
      candidate => candidate.name === pageMetadata.plugin
    );
    // The declaration is read rather than the service resolved: resolving it
    // runs the plugin's factory, which belongs to the first page that needs it.
    if (
      typeof definition?.contributes?.services?.[PAGE_METADATA_SERVICE] !==
      "function"
    ) {
      throw resolutionError(
        "page-metadata-service-missing",
        `Plugin "${pageMetadata.plugin}" provides "${PAGE_METADATA_CAPABILITY}" but contributes no "${PAGE_METADATA_SERVICE}" service to answer it.`,
        { plugin: pageMetadata.plugin, capability: PAGE_METADATA_CAPABILITY }
      );
    }
  }
  const ai = provided.get(AI_CAPABILITY);
  if (ai !== undefined) {
    const definition = started.find(candidate => candidate.name === ai.plugin);
    // Read, not resolved, for the reason page metadata's is: resolving runs
    // the plugin's factory, which belongs to the first AI call.
    if (typeof definition?.contributes?.services?.[AI_SERVICE] !== "function") {
      throw resolutionError(
        "ai-service-missing",
        `Plugin "${ai.plugin}" provides "${AI_CAPABILITY}" but contributes no "${AI_SERVICE}" service to answer it.`,
        { plugin: ai.plugin, capability: AI_CAPABILITY }
      );
    }
  }
  // The permissions the AI provider contributes, read from its definition as
  // its service is: the permissions its service names for using AI, bulk
  // jobs and settings must be among them, so no provider can make AI use
  // follow a permission core or another plugin owns.
  const aiDefinition =
    ai === undefined
      ? undefined
      : started.find(candidate => candidate.name === ai.plugin);
  globalForCapabilityProviders.__nextly_aiProviderPermissions = new Set(
    (aiDefinition?.contributes?.permissions ?? []).map(permissionKey)
  );
  globalForCapabilityProviders.__nextly_capabilityProviders = provided;
  // The AI lock is decided by the same boot step, once, so the answer every
  // AI check reads is this boot's and cannot change under a running site:
  // from the start's copy taken before any plugin ran, when it hands one in.
  // The config's `ai: "off"` locks it too; the environment's `off` locks it
  // whatever the config says, and no config value lifts it.
  recordAILock(
    settings.aiLock ?? {
      environment: process.env,
      configuration: settings.ai === AI_LOCK_OFF,
    }
  );
}

/**
 * Forget the recorded providers, for a process whose services have been
 * cleared. Back to unknown rather than none: until the next boot records its
 * own, a route asking must not take "no provider" for an answer and skip a
 * provider that boot is about to start.
 */
export function forgetCapabilityProviders(): void {
  globalForCapabilityProviders.__nextly_capabilityProviders = undefined;
  globalForCapabilityProviders.__nextly_aiProviderPermissions = undefined;
  forgetAILock();
}

/**
 * The permissions the started AI provider contributes, as
 * {@link permissionKey}s; empty when none is started or before a boot.
 */
export function aiProviderPermissions(): ReadonlySet<string> {
  return (
    globalForCapabilityProviders.__nextly_aiProviderPermissions ?? new Set()
  );
}

/**
 * The started plugin that provides `capability`, by name, or undefined when
 * none does or no boot has recorded its providers yet.
 */
export function capabilityProvider(capability: string): string | undefined {
  return globalForCapabilityProviders.__nextly_capabilityProviders?.get(
    capability
  )?.plugin;
}

/**
 * The started provider of `capability` as one string, its name and version
 * (`name@version`), or undefined when none is recorded. What an answer cached
 * from a provider is keyed by, so a replaced or upgraded provider never reads
 * the answer another one cached.
 */
export function capabilityProviderIdentity(
  capability: string
): string | undefined {
  const recorded =
    globalForCapabilityProviders.__nextly_capabilityProviders?.get(capability);
  return recorded === undefined
    ? undefined
    : `${recorded.plugin}@${recorded.version}`;
}

/**
 * Whether a boot has recorded its providers. Until one has, "no provider" is
 * unknown rather than none: a route whose reader boots on its first query asks
 * before that boot, and must not take the answer for "none".
 */
export function capabilityProvidersRecorded(): boolean {
  return (
    globalForCapabilityProviders.__nextly_capabilityProviders !== undefined
  );
}

/**
 * Check that everything a plugin requires is provided, at a compatible version.
 *
 * The range is matched against the PROVIDING PLUGIN's version, not against a
 * version of the capability itself: a capability is a shape its provider
 * publishes, so the provider's version is the only thing that can change it.
 */
export function validateRequires(all: PluginDefinition[]): void {
  const provided = resolveProvides(all);

  for (const plugin of plugins(all)) {
    for (const [capability, range] of Object.entries(plugin.requires ?? {})) {
      const provider = provided.get(capability);
      if (!provider) {
        throw resolutionError(
          "missing-capability",
          `Plugin "${plugin.name}" requires the capability "${capability}", which no enabled plugin provides.`,
          { plugin: plugin.name, capability, range }
        );
      }
      if (!satisfiesRange(provider.version, range)) {
        throw resolutionError(
          "capability-version-incompatible",
          `Plugin "${plugin.name}" requires "${capability}" ${range}, but "${provider.plugin}" provides it at ${provider.version}.`,
          {
            plugin: plugin.name,
            capability,
            range,
            provider: provider.plugin,
            providerVersion: provider.version,
          }
        );
      }
    }
  }
}
