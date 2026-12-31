/**
 * The audit kinds a plugin declares, checked when its configuration resolves:
 * each under the plugin's own prefix, of one plain shape, short enough for the
 * trail's kind column, and declared once.
 *
 * A module of its own, apart from `plugin-audit.ts`, which writes a plugin's
 * events and reads principals for them: resolving a configuration loads only
 * this check.
 *
 * @module domains/audit/plugin-audit-kinds
 * @since 1.0.0
 */
import { getNextlyLogger } from "../../observability/logger";
import { resolutionError } from "../../plugins/resolution-error";
import { AUDIT_KIND_LENGTH } from "../../schemas/audit/widths";

import {
  ACTIVITY_TYPES,
  isActivityType,
  type ActivityKindReading,
  type ActivityType,
} from "./activity-types";
import { holdsControlCharacter, holdsKnownCredential } from "./attribution";
import { CORE_DOTTED_AUDIT_KINDS } from "./core-dotted-kinds";
import { SAFE_VALUES_FACT } from "./safe-values";

/** What every kind a plugin declares says: its name and the keys it may carry. */
interface PluginAuditKindBase {
  /** The kind's name, under the plugin's own prefix: `<slug>.<name>`. */
  kind: string;
  /** The metadata keys its rows may carry; any other key is dropped. */
  metadataKeys?: string[];
  /**
   * Set where each of its rows names one collection's entry, by the metadata
   * keys `collection` and `entryId`, and is to be read only by who may read
   * that entry, beside the settings read every plugin's kind asks. An owner is
   * shown the row of an entry that is gone without its id. Set `metadataKeys`
   * to carry both keys. While no running plugin declares the kind, every row
   * of it that names an entry is read so.
   */
  heldToEntry?: true;
}

/**
 * @experimental One kind a plugin writes, as `contributes.audit.kinds` lists
 * it: with the Type its rows are filed under and a label in plain words, or,
 * the older way, with neither.
 *
 * Both or neither: a kind giving a `type` without a `label`, or the reverse,
 * matches no member and does not compile. A plugin that gives any kind a Type
 * must give every kind one and a label, which is checked when the app starts
 * (for a plugin written in JavaScript too). A `label` alone does not put a
 * plugin on that contract: in JavaScript, where nothing stops it, it is
 * ignored with a warning. A kind declared the older way is filed under "Data
 * and system" by its raw name.
 */
export type PluginAuditKindDeclaration =
  | (PluginAuditKindBase & {
      /**
       * The Type its rows are filed under: `content`, `settings`, `people`
       * (people and access), `security` (sign-ins and security), `agents`
       * (agents and AI access) or `data` (data and system).
       */
      type: ActivityType;
      /** What the kind is, in plain words, as a reader is shown it. */
      label: string;
    })
  | (PluginAuditKindBase & { type?: never; label?: never });

/** What a plugin says it will write. */
export type PluginAuditKind = PluginAuditKindDeclaration;

/** The longest label a kind may declare. */
const LABEL_MAX = 80;

/**
 * The longest kind the trail's own column can hold: the width the column's
 * declarations are written with, rather than a number restated beside them.
 *
 * Postgres and MySQL declare `kind` as a bounded varchar; SQLite declares
 * text, which holds anything, so the bounded declaration is the one that
 * decides. A kind longer than it is a declaration whose every write fails at
 * the column — and audit writes are fail-safe by design, so the failure is a
 * log line nobody reads and the security event the plugin promised to record
 * simply never exists.
 */
const KIND_COLUMN_MAX = AUDIT_KIND_LENGTH;

/** The whole shape a plugin's kind must have, under its own prefix. */
function kindShape(pluginSlug: string): RegExp {
  // The slug is `[a-z0-9-]` by construction; escaped anyway, so a change to
  // how slugs are made cannot turn one into a pattern.
  const prefix = pluginSlug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${prefix}\\.[a-z0-9][a-z0-9._-]*$`);
}

/**
 * Every kind a plugin may write, and the keys each kind may carry.
 *
 * A kind must start with the plugin's own prefix, so one plugin cannot write
 * rows that read as another's — or as core's.
 *
 * A mis-prefixed kind is REFUSED, not dropped. Dropping it let the application
 * boot with `ctx.audit` present and the declaration apparently accepted, while
 * every write of that kind was discarded at runtime behind a warning nobody
 * reads — so the operator has no trail for exactly the security event the
 * manifest said would be recorded, and nothing before the incident says so. A
 * misspelled prefix is a configuration error like an incompatible version, and
 * it is only observable here. Same treatment, and the same reason, as a hook
 * point declared outside its plugin's prefix.
 */
export function collectPluginAuditKinds(
  pluginSlug: string,
  declared: readonly PluginAuditKind[],
  pluginName: string = pluginSlug
): Map<string, Set<string>> {
  const kinds = new Map<string, Set<string>>();
  const declaresTypes = pluginUsesAuditTypes(declared);
  for (const entry of declared) {
    // A kind core writes itself is never a plugin's, whatever its prefix, so
    // no plugin row can read as one of core's.
    if (CORE_DOTTED_AUDIT_KINDS.has(entry.kind)) {
      throw resolutionError(
        "plugin-audit-kind-reserved",
        `Plugin "${pluginName}" declares the audit kind "${entry.kind}", which core writes itself.`,
        { plugin: pluginName, auditKind: entry.kind }
      );
    }
    if (!entry.kind.startsWith(`${pluginSlug}.`)) {
      throw resolutionError(
        "plugin-audit-kind-outside-prefix",
        `Plugin "${pluginName}" declares the audit kind "${entry.kind}", which must start with "${pluginSlug}.".`,
        {
          plugin: pluginName,
          auditKind: entry.kind,
          expectedPrefix: pluginSlug,
        }
      );
    }
    // The name after the prefix is held to one plain shape. A prefix check
    // alone accepted `acme-auth.\nFAKE login-succeeded`, which renders in a
    // log or an audit view as a second, forged line; nothing a kind names
    // needs more than lowercase letters, digits, `.`, `_` and `-`.
    if (!kindShape(pluginSlug).test(entry.kind)) {
      throw resolutionError(
        "plugin-audit-kind-invalid",
        `Plugin "${pluginName}" declares the audit kind ${JSON.stringify(entry.kind)}; after "${pluginSlug}." a kind may use only lowercase letters, digits, ".", "_" and "-", starting with a letter or digit.`,
        { plugin: pluginName, auditKind: entry.kind }
      );
    }
    // A kind the column cannot hold is refused here, at the same place the
    // prefix is, and for the same reason: this is the only point where the
    // declaration is observable before it silently stops recording.
    if (entry.kind.length > KIND_COLUMN_MAX) {
      throw resolutionError(
        "plugin-audit-kind-too-long",
        `Plugin "${pluginName}" declares the audit kind "${entry.kind}", which is longer than the ${KIND_COLUMN_MAX} characters the audit trail's kind column holds.`,
        {
          plugin: pluginName,
          auditKind: entry.kind,
          maxLength: KIND_COLUMN_MAX,
        }
      );
    }
    // A kind declared TWICE is refused beside the other declarations, because
    // keeping the last entry silently replaced the first one's allowlist: a
    // metadata key only the first entry declared was dropped from every row,
    // and the manifest promised a trail it did not keep. Which entry wins is
    // not something an operator should have to know.
    if (kinds.has(entry.kind)) {
      throw resolutionError(
        "plugin-audit-kind-declared-twice",
        `Plugin "${pluginName}" declares the audit kind "${entry.kind}" more than once; declare it once with the full list of metadata keys.`,
        { plugin: pluginName, auditKind: entry.kind }
      );
    }
    reportReservedFact(entry, pluginName);
    // A plugin that gives any kind a Type gives every kind one: checked
    // after the name, so a refusal names a kind that is otherwise valid.
    if (declaresTypes) assertTypeAndLabel(entry, pluginName);
    kinds.set(entry.kind, new Set(pluginKindFacts(entry)));
  }
  return kinds;
}

/**
 * A kind's declared metadata keys, less `values`: core's own key for the
 * before and after of a short fixed list of safe settings. No plugin kind is
 * on that list, so the key could hold nothing; a plugin that declared it
 * before it was reserved still starts, without it
 * ({@link reportReservedFact}).
 */
function pluginKindFacts(entry: PluginAuditKind): string[] {
  return (entry.metadataKeys ?? []).filter(key => key !== SAFE_VALUES_FACT);
}

/**
 * Say, naming the plugin and the kind, that a kind declared `values` and the
 * key was dropped from it ({@link pluginKindFacts}). A warning, not a
 * refusal: a plugin that declared it before the key was reserved would
 * otherwise stop the app from starting on an upgrade.
 */
function reportReservedFact(entry: PluginAuditKind, pluginName: string): void {
  if (!entry.metadataKeys?.includes(SAFE_VALUES_FACT)) return;
  getNextlyLogger().warn({
    kind: "plugin-audit-fact-reserved",
    plugin: pluginName,
    auditKind: entry.kind,
    metadataKey: SAFE_VALUES_FACT,
  });
}

/**
 * Whether a plugin is on the newer contract: some kind of it gives a Type.
 * Only a Type opts in. A `label` alone, which a JavaScript plugin may carry
 * from before the field meant anything, leaves the plugin on the older
 * contract, so a stray property cannot stop an app from starting.
 */
export function pluginUsesAuditTypes(
  declared: readonly PluginAuditKind[]
): boolean {
  return declared.some(
    entry => (entry as { type?: unknown }).type !== undefined
  );
}

/**
 * Say, once per resolution, that a plugin on the older contract carries a
 * `label` on some kinds and gives no Type, so the labels are ignored: its
 * kinds are filed under "Data and system" by their raw names. Names the
 * plugin and the kinds, never the labels.
 */
export function reportIgnoredAuditLabels(
  pluginName: string,
  declared: readonly PluginAuditKind[]
): void {
  if (pluginUsesAuditTypes(declared)) return;
  const labelled = declared
    .filter(entry => (entry as { label?: unknown }).label !== undefined)
    .map(entry => entry.kind);
  if (labelled.length === 0) return;
  getNextlyLogger().warn({
    kind: "plugin-audit-label-ignored",
    plugin: pluginName,
    auditKinds: labelled,
    reason: "a label is read only beside a type",
  });
}

/**
 * Refuse a kind of a plugin on the newer contract that has no usable Type or
 * label. Refused rather than filed under a default: the plugin said where its
 * kinds belong, so a kind it left out is a mistake in the declaration, and
 * only here is it observable before the kind's rows land somewhere the author
 * did not mean. Read as unknown, since a plugin in JavaScript has no types.
 */
function assertTypeAndLabel(entry: PluginAuditKind, pluginName: string): void {
  const { type, label } = entry as { type?: unknown; label?: unknown };
  const at = { plugin: pluginName, auditKind: entry.kind };
  const types = ACTIVITY_TYPES.join(", ");
  if (type === undefined) {
    throw resolutionError(
      "plugin-audit-kind-type-missing",
      `Plugin "${pluginName}" gives its audit kinds a Type, but ${JSON.stringify(entry.kind)} has none; give every kind a \`type\` (one of ${types}) and a \`label\`.`,
      at
    );
  }
  if (!isActivityType(type)) {
    throw resolutionError(
      "plugin-audit-kind-type-unknown",
      `Plugin "${pluginName}" declares the audit kind ${JSON.stringify(entry.kind)} with the Type ${JSON.stringify(type)}; a Type is one of ${types}.`,
      at
    );
  }
  if (label === undefined) {
    throw resolutionError(
      "plugin-audit-kind-label-missing",
      `Plugin "${pluginName}" gives its audit kinds a Type, but ${JSON.stringify(entry.kind)} has no \`label\`; give every kind a label in plain words.`,
      at
    );
  }
  if (!isUsableLabel(label)) {
    throw resolutionError(
      "plugin-audit-kind-label-invalid",
      `Plugin "${pluginName}" declares the audit kind ${JSON.stringify(entry.kind)} with a label that cannot be shown; a label is 1 to ${LABEL_MAX} characters of plain text.`,
      at
    );
  }
}

/**
 * Whether a label can be shown to a reader as it stands: text, not blank, no
 * longer than {@link LABEL_MAX}, with no control character (which renders as
 * a forged line in a log or a list) and no credential.
 */
function isUsableLabel(label: unknown): label is string {
  if (typeof label !== "string") return false;
  const trimmed = label.trim();
  return (
    trimmed !== "" &&
    trimmed.length <= LABEL_MAX &&
    !holdsControlCharacter(trimmed) &&
    !holdsKnownCredential(trimmed)
  );
}

/**
 * The Type and label of each kind a plugin declares with them, after the
 * declaration has been checked by {@link collectPluginAuditKinds}. A kind
 * declared the older way is absent, and is read as undeclared.
 */
function pluginAuditKindReadings(
  declared: readonly PluginAuditKind[]
): Map<string, ActivityKindReading> {
  const readings = new Map<string, ActivityKindReading>();
  for (const entry of declared) {
    if (entry.type === undefined || entry.label === undefined) continue;
    readings.set(entry.kind, { type: entry.type, label: entry.label.trim() });
  }
  return readings;
}

/** What a running plugin declared about one of its kinds. */
export interface PublishedPluginAuditKind {
  /** Its Type and label, where the plugin gives them; absent the older way. */
  reading?: ActivityKindReading;
  /**
   * The metadata keys its rows may carry (`metadataKeys`), the same keys its
   * events are held to when written (`collectPluginAuditKinds`). Absent on a
   * kind published before facts were, which reads as declaring none.
   */
  facts?: readonly string[];
  /** Whether its rows are read only by who may read the entry they name (`heldToEntry`). */
  heldToEntry?: true;
}

/**
 * What a plugin's declaration publishes about each kind, after it has been
 * checked by {@link collectPluginAuditKinds}: its reading, where it has one.
 */
export function pluginAuditKindsPublished(
  declared: readonly PluginAuditKind[]
): Map<string, PublishedPluginAuditKind> {
  const readings = pluginAuditKindReadings(declared);
  const kinds = new Map<string, PublishedPluginAuditKind>();
  for (const entry of declared) {
    const reading = readings.get(entry.kind);
    const facts = pluginKindFacts(entry);
    kinds.set(entry.kind, {
      ...(reading ? { reading } : {}),
      facts,
      ...(entry.heldToEntry === true ? { heldToEntry: true as const } : {}),
    });
  }
  return kinds;
}

/** The plugins' declared kinds, as the running app resolved them. */
let published: ReadonlyMap<string, PublishedPluginAuditKind> = new Map();
/** Their readings, derived from `published` when it is published. */
let publishedReadings: ReadonlyMap<string, ActivityKindReading> = new Map();

/**
 * Publish the declared kinds of the plugins the app resolved, replacing what
 * an earlier resolution published, so a plugin removed by a reload leaves its
 * kinds undeclared again rather than filed where it last said.
 */
export function publishPluginAuditKinds(
  kinds: ReadonlyMap<string, PublishedPluginAuditKind>
): void {
  if (kindStage !== null) {
    kindStage.kinds = new Map(kinds);
    return;
  }
  install(kinds);
}

/** Puts `kinds` in force, with their readings derived from them. */
function install(kinds: ReadonlyMap<string, PublishedPluginAuditKind>): void {
  published = new Map(kinds);
  const readings = new Map<string, ActivityKindReading>();
  for (const [kind, { reading }] of published) {
    if (reading) readings.set(kind, reading);
  }
  publishedReadings = readings;
}

/**
 * Where publication goes while a dev reload holds it: the reload's own stage,
 * or nowhere when no reload is running.
 */
let kindStage: {
  kinds?: ReadonlyMap<string, PublishedPluginAuditKind>;
} | null = null;

/**
 * Hold publication for the length of a dev reload, as the kinds of signed-in
 * person and webhook event types are held.
 *
 * Resolving the reloaded config publishes its kinds long before the reload
 * knows whether it will land, and the log is read meanwhile. Held, they wait
 * on the stage: rows go on being filed and found by the kinds in force until
 * `commit` installs the new ones, and `abandon` drops them, so a refused
 * configuration never decides what the log reads. Each settles once;
 * whichever comes second does nothing.
 */
export function stagePluginAuditKinds(): {
  commit: () => void;
  abandon: () => void;
} {
  const held: { kinds?: ReadonlyMap<string, PublishedPluginAuditKind> } = {};
  kindStage = held;
  let settled = false;
  const settle = (installing: boolean): void => {
    if (settled) return;
    settled = true;
    if (kindStage === held) kindStage = null;
    if (installing && held.kinds !== undefined) install(held.kinds);
  };
  return { commit: () => settle(true), abandon: () => settle(false) };
}

/**
 * The metadata keys a running plugin declared for `kind`, or `undefined`
 * where no running plugin declares it.
 */
export function publishedPluginAuditKindFacts(
  kind: string
): readonly string[] | undefined {
  const declared = published.get(kind);
  return declared === undefined ? undefined : (declared.facts ?? []);
}

/** What a running plugin declared about `kind`, or `undefined`. */
export function publishedPluginAuditKindReading(
  kind: string
): ActivityKindReading | undefined {
  return publishedReadings.get(kind);
}

/** Every kind the running plugins declared, with its reading. */
export function publishedPluginAuditKinds(): ReadonlyMap<
  string,
  PublishedPluginAuditKind
> {
  return published;
}

/**
 * Every kind the running plugins declared, with its Type and label: what a
 * reader filtering by Type in the database turns a Type into.
 */
export function publishedPluginAuditKindReadings(): ReadonlyMap<
  string,
  ActivityKindReading
> {
  return publishedReadings;
}
