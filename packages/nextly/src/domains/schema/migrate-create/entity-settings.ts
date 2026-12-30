/**
 * Every entity's settings, as a migration snapshot records them, and what
 * changed between two records.
 *
 * "Settings" are everything stored with a collection, Single or field group
 * other than its columns: labels, description, icon, sidebar group and the
 * other admin options, versioning and Draft/Published, the localisation flag,
 * and the field settings that change no column (help text, placeholder,
 * hidden). The table diff sees none of them, so a change to one alone would
 * otherwise produce no migration and never reach a deployed database.
 *
 * The record is the entity AS DECLARED — the code-first config entry, or the
 * Builder's `ui-schema.json` entry — kept whole rather than projected onto a
 * list of known keys. A projection has to learn every option added later, and
 * each one it missed would be a setting that silently never travels. Kept
 * whole, the cost of a key that is not really a setting is a migration that
 * names it, which is visible; the cost of a missed one is production quietly
 * disagreeing with the code. The registry's own projections read the same
 * declaration, so a writer working from a snapshot derives the row from it as
 * boot derives it from the config.
 *
 * Two things are left out, because neither is stored with the entity:
 * functions (hooks, validators, conditions, computed defaults), which run in
 * the process and cannot be serialised, and code-defined `access`, which is
 * decided by code on each request. Site content settings (general settings,
 * the email setup) are not entities at all, so nothing here reads them.
 *
 * @module domains/schema/migrate-create/entity-settings
 */

import { canonicalJson } from "../../../shared/lib/canonical-json";

/** A JSON value, as a snapshot file stores it. */
export type SettingsValue =
  | string
  | number
  | boolean
  | null
  | SettingsValue[]
  | { [key: string]: SettingsValue };

/** A JSON object, as a snapshot file stores it. */
export type SettingsObject = { [key: string]: SettingsValue };

/**
 * Where an entity is declared. A change of home is a change worth naming: the
 * registry records which surface owns a row.
 */
export type SettingsSource = "code" | "builder";

/** One entity's record: who declares it, and its declaration. */
export interface RecordedEntitySettings {
  source: SettingsSource;
  settings: SettingsObject;
  /**
   * The plugin that contributes the entity, by name, where a plugin does. A plugin's entity is
   * declared in the configuration like the app's own, so only this says, once the plugin has left
   * the configuration, that the entity is the plugin's and stays (`departed-plugin-entities.ts`).
   * Never compared as a setting: it changes nothing stored with the entity. Absent from a record
   * written before it was kept, and from every entity of the app's own.
   */
  plugin?: string;
}

/** The three kinds of entity a snapshot records settings for. */
export type SettingsEntityKind = "collection" | "single" | "fieldGroup";

/**
 * Every entity's settings, by kind and then by slug.
 *
 * Keyed by slug rather than listed, so the file is stable however the config
 * orders its entries; a slug is unique within its kind, and the same slug may
 * name a collection, a Single and a field group at once.
 */
export interface EntitySettingsRecord {
  collections: Record<string, RecordedEntitySettings>;
  singles: Record<string, RecordedEntitySettings>;
  fieldGroups: Record<string, RecordedEntitySettings>;
}

/** What changed in one entity's settings. */
export interface EntitySettingsChange {
  kind: SettingsEntityKind;
  slug: string;
  /**
   * Each change, as a path into the declaration: `description`,
   * `admin.group`, `fields.title.admin.placeholder`. A cleared setting reads
   * `description (cleared)`, a field `fields.excerpt (added)` or
   * `(removed)`, an entity new to the record `added`, and an entity the
   * previous snapshot predates recording settings for `settings recorded`.
   */
  changes: string[];
}

const RECORD_KEYS: Record<SettingsEntityKind, keyof EntitySettingsRecord> = {
  collection: "collections",
  single: "singles",
  fieldGroup: "fieldGroups",
};

/** One entity's declaration as `record` holds it, if it holds one. */
export function recordedSettingsOf(
  record: EntitySettingsRecord | undefined,
  kind: SettingsEntityKind,
  slug: string
): RecordedEntitySettings | undefined {
  const ofKind = record?.[RECORD_KEYS[kind]];
  // Own keys only: a slug such as `constructor` is not a declaration the record holds.
  return ofKind !== undefined && Object.hasOwn(ofKind, slug)
    ? ofKind[slug]
    : undefined;
}

const KIND_ORDER: readonly SettingsEntityKind[] = [
  "collection",
  "single",
  "fieldGroup",
];

/**
 * Arrays whose entries are declarations of their own: fields, and blocks.
 * Only inside a declaration; a list of the same name in a plugin option is
 * that option's data.
 */
const DECLARATION_LISTS = new Set(["fields", "blocks"]);

/**
 * The keys a declaration holds that no snapshot records, by who declares it.
 * Code-defined `access` is decided by code on each request, and code-first
 * hooks are functions, so an entity that lists none and one whose list is
 * empty declare the same settings. A Builder entity's `hooks` are stored
 * configs the registry runs, so they are recorded.
 */
const RUNTIME_KEYS: Record<SettingsSource, ReadonlySet<string>> = {
  code: new Set(["access", "hooks"]),
  builder: new Set(["access"]),
};

/** Removed, because a function or nothing serialisable was all it held. */
const DROPPED = Symbol("dropped");

/**
 * An entity's declaration as a snapshot stores it.
 *
 * Functions are dropped wherever they occur, and so is a container left empty
 * only because everything in it was a function: `hooks: { beforeChange: [fn] }`
 * says nothing a snapshot can hold. The keys `RUNTIME_KEYS` names for
 * `source` are dropped on the entity and on every field and block it
 * declares. Keys are kept as written; the snapshot writer sorts them.
 */
export function settingsOf(
  declaration: unknown,
  source: SettingsSource
): SettingsObject {
  const value = normalize(declaration, RUNTIME_KEYS[source], new Set());
  return value !== DROPPED &&
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
    ? value
    : {};
}

/**
 * `runtime` is the keys to leave out when `value` is a declaration, or a list
 * of them, and null for anything else.
 */
function normalize(
  value: unknown,
  runtime: ReadonlySet<string> | null,
  path: Set<object>
): SettingsValue | typeof DROPPED {
  if (value === null || typeof value !== "object")
    return normalizeScalar(value);
  if (value instanceof Date) return value.toISOString();
  // A reference back to an object on the current path has no JSON form.
  if (path.has(value)) return DROPPED;
  path.add(value);
  try {
    return Array.isArray(value)
      ? normalizeList(value, runtime, path)
      : normalizeObject(value as Record<string, unknown>, runtime, path);
  } finally {
    path.delete(value);
  }
}

/** A value that is not an object, as JSON can hold it, or dropped. */
function normalizeScalar(value: unknown): SettingsValue | typeof DROPPED {
  switch (typeof value) {
    case "string":
    case "boolean":
      return value;
    case "number":
      return Number.isFinite(value) ? value : null;
    case "bigint":
      return value.toString();
    case "object":
      return null;
    default:
      // undefined, a function or a symbol: nothing a snapshot can hold.
      return DROPPED;
  }
}

function normalizeList(
  value: readonly unknown[],
  runtime: ReadonlySet<string> | null,
  path: Set<object>
): SettingsValue[] | typeof DROPPED {
  const items = value
    .map(item => normalize(item, runtime, path))
    .filter((item): item is SettingsValue => item !== DROPPED);
  return items.length === 0 && value.length > 0 ? DROPPED : items;
}

function normalizeObject(
  value: Record<string, unknown>,
  runtime: ReadonlySet<string> | null,
  path: Set<object>
): SettingsObject | typeof DROPPED {
  // A null prototype, so an own `__proto__` key (a parsed manifest can hold
  // one in plugin options) is recorded as a key rather than setting the
  // accumulator's prototype and vanishing.
  const out = Object.create(null) as SettingsObject;
  let dropped = 0;
  for (const [key, child] of Object.entries(value)) {
    if (runtime?.has(key)) continue;
    // A declaration's fields and blocks are declarations too; anything else it
    // holds, an option's own `fields` list included, is data.
    const normalized = normalize(
      child,
      runtime !== null && DECLARATION_LISTS.has(key) && Array.isArray(child)
        ? runtime
        : null,
      path
    );
    if (normalized === DROPPED) dropped += 1;
    else out[key] = normalized;
  }
  return Object.keys(out).length === 0 && dropped > 0 ? DROPPED : out;
}

/** An empty record: the state before any entity existed. */
function emptySettingsRecord(): EntitySettingsRecord {
  return { collections: {}, singles: {}, fieldGroups: {} };
}

/** An entity as the generator holds it, with its recorded settings if known. */
export interface EntityWithSettings {
  slug: string;
  settings?: RecordedEntitySettings;
}

/**
 * The record for the entities a migration is generated from.
 *
 * An entity handed in without its declaration contributes nothing, and a set
 * in which none carries one yields no record at all, which a later run reads
 * as a snapshot that says nothing about settings — never as settings cleared.
 */
export function settingsRecordOf(entities: {
  collections: readonly EntityWithSettings[];
  singles: readonly EntityWithSettings[];
  components: readonly EntityWithSettings[];
}): EntitySettingsRecord | undefined {
  const record = emptySettingsRecord();
  let any = false;
  const add = (
    list: readonly EntityWithSettings[],
    into: Record<string, RecordedEntitySettings>
  ) => {
    for (const entity of list) {
      if (entity.settings === undefined) continue;
      into[entity.slug] = entity.settings;
      any = true;
    }
  };
  add(entities.collections, record.collections);
  add(entities.singles, record.singles);
  add(entities.components, record.fieldGroups);
  return any ? record : undefined;
}

/**
 * What changed from `previous` to `desired`, entity by entity, in a stable
 * order: collections, then Singles, then field groups, each by slug.
 *
 * `previous` is `null` when there is no earlier snapshot at all, so every
 * entity is new, and `undefined` when the earlier snapshot predates recording
 * settings: it says nothing about them, so every entity's settings are named
 * as recorded for the first time rather than as changed.
 *
 * `declared` is which slugs each kind declares now. An entity the previous
 * record holds and the config no longer declares is named `removed`; one the
 * config still declares but whose settings are not known this run is left
 * alone rather than read as gone.
 */
function settingsChanges(
  previous: EntitySettingsRecord | null | undefined,
  desired: EntitySettingsRecord | undefined,
  declared: Record<SettingsEntityKind, ReadonlySet<string>>
): EntitySettingsChange[] {
  if (desired === undefined) return [];
  const changes: EntitySettingsChange[] = [];
  for (const kind of KIND_ORDER) {
    const key = RECORD_KEYS[kind];
    const before = previous?.[key] ?? {};
    const after = desired[key];
    const slugs = [
      ...new Set([...Object.keys(before), ...Object.keys(after)]),
    ].sort();
    for (const slug of slugs) {
      const found = entityChanges(
        before[slug],
        after[slug],
        previous !== undefined,
        declared[kind].has(slug)
      );
      if (found.length > 0) changes.push({ kind, slug, changes: found });
    }
  }
  return changes;
}

/**
 * What changed in the settings of `entities` since `previous`: the one delta
 * `migrate:create` writes a migration for and `migrate:check` reports as not
 * yet written. Which slugs each kind declares is read from the lists, so an
 * entity whose settings are unknown this run is never named removed.
 */
export function settingsChangesFor(
  entities: {
    collections: readonly EntityWithSettings[];
    singles: readonly EntityWithSettings[];
    components: readonly EntityWithSettings[];
  },
  previous: EntitySettingsRecord | null | undefined
): EntitySettingsChange[] {
  const slugs = (list: readonly EntityWithSettings[]) =>
    new Set(list.map(entity => entity.slug));
  return settingsChanges(previous, settingsRecordOf(entities), {
    collection: slugs(entities.collections),
    single: slugs(entities.singles),
    fieldGroup: slugs(entities.components),
  });
}

/**
 * What a migration changed in the settings of the entities its snapshot
 * records, from the newest snapshot before it (`previous`, with the meaning
 * `settingsChanges` gives it). The same delta `migrate:create` wrote the
 * migration for, read back from the two records: an entity the snapshot no
 * longer records is not named, since the migration recorded nothing for it.
 */
export function settingsChangesBetween(
  previous: EntitySettingsRecord | null | undefined,
  recorded: EntitySettingsRecord
): EntitySettingsChange[] {
  const slugs = (kind: SettingsEntityKind) =>
    new Set(Object.keys(recorded[RECORD_KEYS[kind]]));
  const declared = {
    collection: slugs("collection"),
    single: slugs("single"),
    fieldGroup: slugs("fieldGroup"),
  };
  // `settingsChanges` names an entity it finds only in `previous` removed.
  return settingsChanges(previous, recorded, declared).filter(change =>
    declared[change.kind].has(change.slug)
  );
}

/** One entity's changes; see `settingsChanges` for what each word means. */
/**
 * The one change named for an entity whose previous snapshot predates recording settings: what it
 * declares is recorded for the first time, which is no change of what it declared before.
 */
export const SETTINGS_RECORDED = "settings recorded";

function entityChanges(
  was: RecordedEntitySettings | undefined,
  now: RecordedEntitySettings | undefined,
  previousKnown: boolean,
  declaredNow: boolean
): string[] {
  if (now === undefined) return declaredNow ? [] : ["removed"];
  if (!previousKnown) return [SETTINGS_RECORDED];
  if (was === undefined) return ["added"];
  return [
    ...(was.source !== now.source ? ["source"] : []),
    ...diffSettings(was.settings, now.settings, ""),
  ];
}

/**
 * What to do besides writing a migration where a change takes a setting off a field that stays, or
 * undefined where none does. A definition file an earlier release wrote can have lost a field's
 * options (a number's `integer`, say) with nobody changing them. They are named rather than kept,
 * since an option may decide the field's column, so the reader is told the way back as well.
 */
export function lostFieldSettingsAdvice(
  changes: readonly EntitySettingsChange[]
): string | undefined {
  const lost = changes.some(({ changes: named }) =>
    named.some(change => /^fields\..+ \(cleared\)$/.test(change))
  );
  return lost
    ? "If nobody removed the field settings named as cleared, write no migration: put each back where the field is declared, with the value the newest snapshot in the migrations folder's `meta` records."
    : undefined;
}

/** `posts: description, admin.group`, with the kind named for a non-collection. */
export function describeSettingsChange(change: EntitySettingsChange): string {
  return `${entityLabel(change.kind, change.slug)}: ${change.changes.join(", ")}`;
}

/**
 * An entity as every report names it: a collection by its slug, a Single or a field group with its
 * kind beside it. One wording, so a report that groups changes by entity names each entity as a
 * settings line does.
 */
export function entityLabel(kind: SettingsEntityKind, slug: string): string {
  return kind === "collection"
    ? slug
    : `${slug} (${kind === "single" ? "single" : "field group"})`;
}

function joinPath(path: string, key: string): string {
  return path === "" ? key : `${path}.${key}`;
}

function isObject(value: SettingsValue | undefined): value is SettingsObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Whether `value` is an `admin` object holding no option: the defaults, as no `admin` is. */
function isEmptyAdmin(key: string, value: SettingsValue | undefined): boolean {
  return key === "admin" && isObject(value) && Object.keys(value).length === 0;
}

/** Whether two recorded values are the same, key order aside (`canonicalJson`). */
function sameValue(a: SettingsValue, b: SettingsValue): boolean {
  return a === b || canonicalJson(a) === canonicalJson(b);
}

/**
 * The key a list of declarations is matched by, when every entry has one and
 * no two share it: `name` for fields, `slug` for blocks. Null for any other
 * list, which is compared whole — two entries named alike are not one entry,
 * and matching them by name would compare each with the wrong one.
 */
function identityKey(list: readonly SettingsValue[]): "name" | "slug" | null {
  for (const key of ["name", "slug"] as const) {
    const names = list.map(item =>
      isObject(item) && typeof item[key] === "string" ? item[key] : undefined
    );
    if (
      list.length > 0 &&
      names.every(name => name !== undefined) &&
      new Set(names).size === names.length
    ) {
      return key;
    }
  }
  return null;
}

/**
 * The key two lists are matched by: the one each side is keyed by, or the
 * other side's when one is empty, so a first field reads as added.
 */
function sharedIdentityKey(
  before: readonly SettingsValue[],
  after: readonly SettingsValue[]
): "name" | "slug" | null {
  if (before.length === 0) return identityKey(after);
  if (after.length === 0) return identityKey(before);
  const key = identityKey(before);
  return key !== null && key === identityKey(after) ? key : null;
}

function diffSettings(
  before: SettingsValue,
  after: SettingsValue,
  path: string
): string[] {
  if (sameValue(before, after)) return [];
  if (isObject(before) && isObject(after)) {
    const keys = [
      ...new Set([...Object.keys(before), ...Object.keys(after)]),
    ].sort();
    return keys.flatMap(key => {
      const where = joinPath(path, key);
      // An object set or cleared whole is named by what it holds, so a field
      // gaining its first admin option reads `admin.placeholder`, not `admin`.
      // An empty `admin` is the defaults, the same as none, so beside an absent
      // one it is no change: the Schema Builder writes `admin: {}` into its
      // definition where the snapshot its save records has no `admin`, and
      // naming that would report a change after every Builder create. Any
      // other key's empty object can mean something (`versions: {}` turns
      // versioning on with its defaults), so it stays a change.
      if (!(key in after)) {
        if (isEmptyAdmin(key, before[key])) return [];
        return isObject(before[key]) && Object.keys(before[key]).length > 0
          ? diffSettings(before[key], {}, where)
          : [`${where} (cleared)`];
      }
      if (!(key in before)) {
        if (isEmptyAdmin(key, after[key])) return [];
        return isObject(after[key]) && Object.keys(after[key]).length > 0
          ? diffSettings({}, after[key], where)
          : [where];
      }
      return diffSettings(before[key], after[key], where);
    });
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    const id = sharedIdentityKey(before, after);
    if (id !== null) return diffDeclarationList(before, after, id, path);
  }
  return [path === "" ? "settings" : path];
}

/** Fields (or blocks) matched by name: each one added, removed, changed, and the order. */
function diffDeclarationList(
  before: readonly SettingsValue[],
  after: readonly SettingsValue[],
  id: "name" | "slug",
  path: string
): string[] {
  const keyOf = (item: SettingsValue) => (item as SettingsObject)[id] as string;
  const was = new Map(before.map(item => [keyOf(item), item]));
  const now = new Map(after.map(item => [keyOf(item), item]));
  const out: string[] = [];
  for (const item of after) {
    const name = keyOf(item);
    const where = joinPath(path, name);
    const previous = was.get(name);
    if (previous === undefined) out.push(`${where} (added)`);
    else out.push(...diffSettings(previous, item, where));
  }
  for (const item of before) {
    const name = keyOf(item);
    if (!now.has(name)) out.push(`${joinPath(path, name)} (removed)`);
  }
  const keptBefore = before.map(keyOf).filter(name => now.has(name));
  const keptAfter = after.map(keyOf).filter(name => was.has(name));
  if (keptBefore.some((name, i) => keptAfter[i] !== name)) {
    out.push(`${path} (order)`);
  }
  return out;
}

/** Structural check of a snapshot file's `entities`, for the snapshot reader. */
export function isEntitySettingsRecord(
  value: unknown
): value is EntitySettingsRecord {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return Object.values(RECORD_KEYS).every(key => {
    const byslug = record[key];
    if (byslug === null || typeof byslug !== "object" || Array.isArray(byslug))
      return false;
    return Object.values(byslug).every(entry => {
      if (entry === null || typeof entry !== "object") return false;
      const { source, settings } = entry as Record<string, unknown>;
      return (
        (source === "code" || source === "builder") &&
        settings !== null &&
        typeof settings === "object" &&
        !Array.isArray(settings)
      );
    });
  });
}
