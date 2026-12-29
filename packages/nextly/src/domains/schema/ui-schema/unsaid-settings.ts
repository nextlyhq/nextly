/**
 * A Schema Builder definition read beside the newest migration's record of it: the settings the
 * file does not say although the record does, told apart from the settings somebody cleared.
 *
 * **What the file can leave out without anybody asking for it.** Until the save had one writer,
 * the admin wrote `ui-schema.json` a second time after the server, with an entry that carried no
 * `admin` options and no hooks. The entry then said less than the migration written a moment
 * before, and every command read that as settings cleared: `nextly migrate` and a start that runs
 * migrations refused, and a migration written from it took the icon, the menu group and the rest
 * from the live site.
 *
 * **Why missing is never a clearing here.** A clearing made in the Schema Builder, or by any
 * request, goes through the server's save, which writes the file AND a migration in one step: from
 * then on the newest record does not hold the old value either, so the two agree and there is
 * nothing to judge. And it is said with a value: an emptied icon is `""`, a collection shown again
 * is `false`, removed hooks are `[]`. So an option the newest record holds and the file does not
 * mention was never cleared through a save, whichever release wrote the file. What is left is an
 * edit by hand, which cannot be told from the short entry; it is kept too, and said, with the way
 * to clear it. Nothing is hidden, and nothing is lost by mistake.
 *
 * **Why only these two.** Every other setting was in the short entry as well, so there a missing
 * or different value can be a real change no migration records, and it stays reported as one
 * (`settingsChangesFor`). Only a value that means the same as none is read as none
 * ({@link SAME_AS_ABSENT}): the short entry spelled out defaults the server leaves unsaid.
 *
 * Pure: the record is handed in, and the entry is answered as a new one.
 *
 * @module domains/schema/ui-schema/unsaid-settings
 */
import type {
  UiSchemaEntity,
  UiSchemaManifest,
} from "../../../schemas/_zod/ui-schema";
import { DEFAULT_MAX_PER_DOC } from "../../versions/resolve-config";
import {
  recordedSettingsOf,
  type EntitySettingsRecord,
  type SettingsObject,
} from "../migrate-create/entity-settings";

import type { BuilderEntityKind } from "./merge";

/** A Builder entity's settings the file does not say, taken from the newest migration. */
export interface KeptSettings {
  kind: BuilderEntityKind;
  slug: string;
  /** Each as a path into the entry, `admin.icon` or `hooks`, in the entry's order. */
  settings: string[];
}

/**
 * The settings whose value means the same as leaving the key out, for every kind that has them: the
 * registry row written from either is the same one (`metadata-sql`).
 */
const SAME_AS_ABSENT: Readonly<Record<string, unknown>> = {
  description: "",
  status: false,
  localized: false,
  versions: false,
  versionsMaxPerDoc: DEFAULT_MAX_PER_DOC,
  revalidate: true,
  webhooks: true,
  drafts: false,
};

/** A field's switches whose `false` means the same as leaving the key out. */
const FIELD_SAME_AS_ABSENT: Readonly<Record<string, unknown>> = {
  required: false,
  unique: false,
  index: false,
};

type Entry = Record<string, unknown>;

/**
 * `entity` as the file means it beside `recorded`, the newest migration's record of it, and the
 * settings taken from the record because the file does not say them. Unchanged where there is no
 * record: nothing was ever written down that the file could be short of.
 */
export function withUnsaidSettings(
  entity: UiSchemaEntity,
  recorded: SettingsObject | undefined
): { entity: UiSchemaEntity; kept: string[] } {
  if (recorded === undefined) return { entity, kept: [] };
  const entry = spelledAs(entity, recorded, SAME_AS_ABSENT);
  entry.fields = fieldsSpelledAs(entry.fields, recorded.fields);
  const admin = unsaidAdmin(entry, recorded);
  if (Object.keys(admin).length > 0) {
    entry.admin = { ...admin, ...(isObject(entry.admin) ? entry.admin : {}) };
  }
  const hooks = entry.hooks === undefined ? recorded.hooks : undefined;
  if (hooks !== undefined && hooks !== null) entry.hooks = hooks;
  return {
    entity: entry as unknown as UiSchemaEntity,
    kept: [
      ...Object.keys(admin)
        .filter(key => !isEmptyValue(admin[key]))
        .map(key => `admin.${key}`),
      ...(Array.isArray(hooks) && hooks.length > 0 ? ["hooks"] : []),
    ],
  };
}

/**
 * The `admin` options the record holds and the entry does not mention. An option naming a field the
 * entry no longer has (its title field, a list column) is left out: it went with the field, and the
 * file would be refused holding it.
 */
function unsaidAdmin(entry: Entry, recorded: SettingsObject): Entry {
  const said = isObject(entry.admin) ? entry.admin : {};
  const held = isObject(recorded.admin) ? recorded.admin : {};
  const names = new Set(
    (Array.isArray(entry.fields) ? entry.fields : []).map(
      field => (field as { name?: unknown }).name
    )
  );
  return Object.fromEntries(
    Object.entries(held).filter(
      ([key, value]) =>
        said[key] === undefined &&
        value !== null &&
        namesOnlyFields(key, value, names)
    )
  );
}

/** Whether every field an `admin` option names is one of `names`; true for an option naming none. */
function namesOnlyFields(
  key: string,
  value: unknown,
  names: ReadonlySet<unknown>
): boolean {
  if (key === "useAsTitle") return value === "" || names.has(value);
  if (key === "defaultColumns") {
    return Array.isArray(value) && value.every(name => names.has(name));
  }
  return true;
}

/**
 * Whether a value says that a setting has none: what clears it, and what the new-entity dialog
 * sends for an icon nobody chose. Read back as the record has it, and nothing worth naming.
 */
function isEmptyValue(value: unknown): boolean {
  return (
    value === "" ||
    value === false ||
    (Array.isArray(value) && value.length === 0)
  );
}

/**
 * `entry` with each of `same`'s settings spelled as `recorded` spells it, where the two mean the
 * same: the key taken out where only the entry says the default, and put in where only the record
 * does. A value that means something else is left as it is, and stays a change.
 */
function spelledAs(
  entry: Entry,
  recorded: Readonly<Record<string, unknown>>,
  same: Readonly<Record<string, unknown>>
): Entry {
  const out: Entry = { ...entry };
  for (const [key, absent] of Object.entries(same)) {
    const here = out[key];
    const there = recorded[key];
    if (here === absent && there === undefined) delete out[key];
    else if (here === undefined && there === absent) out[key] = absent;
  }
  return out;
}

/** Each field spelled as the record's field of its name, at every depth. */
function fieldsSpelledAs(fields: unknown, recorded: unknown): unknown {
  if (!Array.isArray(fields) || !Array.isArray(recorded)) return fields;
  const byName = new Map(
    recorded.filter(isObject).map(field => [field.name, field])
  );
  return fields.map((field: unknown) => {
    if (!isObject(field)) return field;
    const there = byName.get(field.name);
    if (field.name === undefined || there === undefined) return field;
    const out = spelledAs(field, there, FIELD_SAME_AS_ABSENT);
    if (out.fields !== undefined) {
      out.fields = fieldsSpelledAs(out.fields, there.fields);
    }
    return out;
  });
}

function isObject(value: unknown): value is Entry {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Each kind as a sentence names it. */
const KIND_WORD: Record<BuilderEntityKind, string> = {
  collection: "collection",
  single: "Single",
  fieldGroup: "field group",
};

/**
 * What clears each option that has an empty value, as it is written into the file. The order has
 * none: 100 is the place an entity without one takes in the admin's menu.
 */
const CLEARED_BY: Readonly<Record<string, string>> = {
  "admin.hidden": '"hidden": false',
  "admin.order": '"order": 100, its place without one',
  "admin.defaultColumns": '"defaultColumns": []',
  hooks: '"hooks": []',
};

/**
 * The line every command gives for one entity whose file leaves settings out that the newest
 * migration records: they are kept, and what to write to clear each.
 */
export function keptSettingsLine(
  definitionFile: string,
  kept: KeptSettings
): string {
  const clear = kept.settings.map(
    setting => CLEARED_BY[setting] ?? `"${setting.replace(/^admin\./, "")}": ""`
  );
  return (
    `${definitionFile} does not mention these settings of the ${KIND_WORD[kept.kind]} '${kept.slug}', but the newest migration does, so they are kept: ${kept.settings.join(", ")}. ` +
    `Nothing needs to be done: the next save in the Schema Builder writes them into the file. To clear one instead, write it with its empty value: ${clear.join("; ")}.`
  );
}

/** The definition's list of each kind. */
const KINDS = [
  { kind: "collection", listed: "collections" },
  { kind: "single", listed: "singles" },
  { kind: "fieldGroup", listed: "components" },
] as const;

/** The Builder's entries by kind, as the definition file lists them. */
export type BuilderEntries = Pick<
  UiSchemaManifest,
  "collections" | "singles" | "components"
>;

/**
 * Each entry of `entries` read beside the newest migration's record of it (`withUnsaidSettings`),
 * and what was kept of each. An entity the record holds as declared in code is left as the file
 * says it: the file is where it moved to, not where it was recorded.
 */
export function entriesWithUnsaidSettings<T extends BuilderEntries>(
  entries: T,
  recorded: EntitySettingsRecord | undefined,
  /** The entity a save is writing: its entry is the save's answer, with nothing to add. */
  saved?: { kind: BuilderEntityKind; slug: string }
): { entries: T; kept: KeptSettings[] } {
  if (recorded === undefined) return { entries, kept: [] };
  const kept: KeptSettings[] = [];
  const out: T = { ...entries };
  for (const { kind, listed } of KINDS) {
    out[listed] = entries[listed].map(entity => {
      if (saved?.kind === kind && saved.slug === entity.slug) return entity;
      const record = recordedSettingsOf(recorded, kind, entity.slug);
      if (record?.source !== "builder") return entity;
      const read = withUnsaidSettings(entity, record.settings);
      if (read.kept.length > 0) {
        kept.push({ kind, slug: entity.slug, settings: read.kept });
      }
      return read.entity;
    }) as T[typeof listed];
  }
  return { entries: out, kept };
}
