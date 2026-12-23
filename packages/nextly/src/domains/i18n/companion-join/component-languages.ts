/**
 * The languages of the components placed in a document, and whether each
 * is out of date.
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { and, inArray } from "drizzle-orm";

import { getService } from "../../../di";
import { STORAGE_FORMAT } from "../../../schemas/storage-format";
import {
  addressableFields,
  type AddressableField,
} from "../../../shared/addressable-fields";
import { extractFieldGroupReferences } from "../../field-groups/storage/field-group-field-type";
import { isBlank } from "../blank-value";
import { COMPANION_UPDATED_AT_COLUMN } from "../companion-columns";
import {
  documentLanguageKey,
  type FieldProvenance,
} from "../provenance/field-status";
import {
  cachedCompanionColumn,
  cachedCompanionReadiness,
  isCompanionReady,
  resolveCompanionColumn,
} from "../runtime/companion-readiness";
import { buildCompanionSchema } from "../runtime/companion-schema-build";
import { buildCompanionStampTable } from "../runtime/companion-stamp-table";
import { componentFieldShapesOf } from "../runtime/component-shapes";
import type { StructuredField } from "../shared-structure";

import type { SelectableDb } from "./refs";

/** One document's language in its top-level components (`readComponentLanguages`). */
export interface ComponentLanguage {
  /** Whether a component instance holds a non-blank translated value in the language. */
  content: boolean;
  /**
   * The latest `_updated_at` of the language's rows in the components' translation tables, in
   * epoch milliseconds; absent where no row has one or the stamps were not read.
   */
  updatedAt?: number;
}

/**
 * A write's transaction a read of the components runs on: its handle, which every statement goes
 * through, so it sees what the write has put down. Only what was resolved before the transaction
 * opened is asked of each component's tables (`cachedCompanionReadiness`,
 * `cachedCompanionColumn`): a probe of a table that is not there would abort it on PostgreSQL. A
 * table whose verdict is not remembered is read as not there.
 */
export interface WithinWrite {
  executor: Parameters<DrizzleAdapter["select"]>[2];
}

/** A stamp as Drizzle reads it back, in epoch milliseconds, or undefined for none. */
export function stampMillis(value: unknown): number | undefined {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isNaN(ms) ? undefined : ms;
  }
  return undefined;
}

/** The later of two stamps, either of which may be unknown. */
function laterStamp(
  a: number | undefined,
  b: number | undefined
): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.max(a, b);
}

/**
 * A component placed at an entity's top level whose text some language keeps its own of: its
 * instances are rows of `mainTable` (`_parent_id` / `_parent_table` / `_parent_field` naming the
 * document and the field), and each language's text of an instance a row of `companionTable`,
 * keyed `_parent` = the instance's id.
 */
export interface PlacedComponentTranslations {
  /** The component's own table, whose rows are the documents' instances. */
  mainTable: string;
  /** The component's translation table, read only where it is there. */
  companionTable: string;
  /** The entity's field the component is placed on (`_parent_field`). */
  field: string;
  /** The translation table's localized columns (snake_case). */
  columns: string[];
  /** Those of `columns` that do not store text (`LocalizedFieldRef.nonText`). */
  nonTextColumns: string[];
  /**
   * Whether the translation table physically carries `_updated_at` (`resolveCompanionColumn`),
   * as `readComponentLanguages` asks before reading its stamps: resolved only where the list's
   * `stale` filter is asked. Absent reads as not, and the component's rows then weigh nothing in
   * a language's stamp.
   */
  stamped?: boolean;
}

/**
 * The components placed at the top level of an entity with `fields` whose text a language keeps
 * its own of, and whose translation table is there. One resolution for the overview
 * (`readComponentLanguages`) and the list's language filter
 * (`buildTranslationStatusCondition`'s `components`), so the two read a language's component
 * text from the same tables. Empty for an entity with no such component.
 */
export async function placedComponentTranslations(
  adapter: DrizzleAdapter,
  fields: readonly unknown[],
  /** The write's transaction, where one is open; see {@link WithinWrite}. */
  within?: WithinWrite
): Promise<PlacedComponentTranslations[]> {
  const out: PlacedComponentTranslations[] = [];
  const shapes = await componentFieldShapesOf(fields, within?.executor);
  if (shapes.size === 0) return out;
  // The shapes are read through a group with no name (`componentFieldShapesOf`), so the
  // definitions are looked up through it too: the placement it holds is stored where the group
  // sits, and is named in the flattened fields, never in the top-level ones.
  const addressable = addressableFields(fields);
  for (const field of shapes.keys()) {
    const def = addressable.find(
      (each): each is StructuredField & AddressableField =>
        typeof each === "object" &&
        each !== null &&
        (each as { name?: unknown }).name === field
    );
    if (def === undefined) continue;
    const { single, many } = extractFieldGroupReferences(def);
    const slugs = many ?? (single === undefined ? [] : [single]);
    for (const slug of slugs) {
      const meta = await getService(
        "fieldGroupRegistryService"
      ).getComponentBySlug(slug, within?.executor);
      if (meta === null) continue;
      const companion = buildCompanionSchema({
        slug: meta.slug,
        tableName: meta.tableName,
        fields: meta.fields as Parameters<
          typeof buildCompanionSchema
        >[0]["fields"],
        dialect: adapter.dialect,
        status: false,
      });
      if (companion === null) continue;
      const name = companion.companionTableName;
      const ready =
        cachedCompanionReadiness(adapter, name) === "ready" ||
        (within === undefined && (await isCompanionReady(adapter, name)));
      if (!ready) continue;
      out.push({
        mainTable: meta.tableName,
        companionTable: name,
        field,
        columns: companion.localizedFields.map(ref => ref.column),
        nonTextColumns: companion.localizedFields
          .filter(ref => ref.nonText === true)
          .map(ref => ref.column),
      });
    }
  }
  return out;
}

/**
 * Each page document's languages' text in its top-level components — a component placed at the
 * document's top level keeps its instances as rows of their own tables, and each language's text
 * of an instance on that component's translation table, keyed `_parent` = the instance's id —
 * by {@link documentLanguageKey}. Batched over the page: per placed component, one read of the
 * instances of every document (`_parent_id IN ids`), one of their translation rows, and, with
 * `stamps`, one of those rows' `_updated_at`. A component whose translation table is not there,
 * or whose text no language keeps its own of, is not read; an entity with no such component
 * reads nothing and gets an empty map.
 */
export async function readComponentLanguages(args: {
  adapter: DrizzleAdapter;
  /** The documents' own table, which each instance names. */
  parentTable: string;
  /** The entity's own fields, the component fields among them. */
  fields: readonly unknown[];
  ids: readonly (string | number)[];
  locales: readonly string[];
  /** Whether to read the rows' `_updated_at` too: false where staleness is not reported. */
  stamps: boolean;
  /** The entity's placed components, where the caller has resolved them already. */
  placed?: readonly PlacedComponentTranslations[];
  /** The write's transaction, where one is open; see {@link WithinWrite}. */
  within?: WithinWrite;
}): Promise<Map<string, ComponentLanguage>> {
  const out = new Map<string, ComponentLanguage>();
  if (args.ids.length === 0 || args.locales.length === 0) return out;
  const { within } = args;
  const placed =
    args.placed ??
    (await placedComponentTranslations(args.adapter, args.fields, within));
  if (placed.length === 0) return out;
  const parentIds = args.ids.map(String);
  const entryOf = (key: string): ComponentLanguage => {
    let entry = out.get(key);
    if (entry === undefined) {
      entry = { content: false };
      out.set(key, entry);
    }
    return entry;
  };
  for (const { mainTable, companionTable: name, field, columns } of placed) {
    const instances = await args.adapter.select<Record<string, unknown>>(
      mainTable,
      {
        columns: ["id", STORAGE_FORMAT.columns.parentId],
        where: {
          and: [
            {
              column: STORAGE_FORMAT.columns.parentId,
              op: "IN",
              value: parentIds,
            },
            {
              column: STORAGE_FORMAT.columns.parentTable,
              op: "=",
              value: args.parentTable,
            },
            {
              column: STORAGE_FORMAT.columns.parentField,
              op: "=",
              value: field,
            },
          ],
        },
      },
      within?.executor
    );
    // Each instance's document, by the instance's id as its translation rows name it.
    const documentOf = new Map<string, string>();
    for (const instance of instances) {
      const id = instance.id;
      const parent = instance[STORAGE_FORMAT.columns.parentId];
      if (typeof id !== "string" && typeof id !== "number") continue;
      if (typeof parent !== "string" && typeof parent !== "number") continue;
      documentOf.set(String(id), String(parent));
    }
    if (documentOf.size === 0) continue;
    const instanceIds = instances
      .map(instance => instance.id)
      .filter(
        (id): id is string | number =>
          typeof id === "string" || typeof id === "number"
      );
    const rows = await args.adapter.select<Record<string, unknown>>(
      name,
      {
        columns: ["_parent", "_locale", ...columns],
        where: {
          and: [
            { column: "_parent", op: "IN", value: instanceIds },
            { column: "_locale", op: "IN", value: [...args.locales] },
          ],
        },
      },
      within?.executor
    );
    for (const row of rows) {
      const document = documentOf.get(String(row._parent));
      if (document === undefined) continue;
      const entry = entryOf(documentLanguageKey(document, String(row._locale)));
      if (columns.some(column => !isBlank(row[column]))) {
        entry.content = true;
      }
    }
    // The stamps through their own narrow handle, as the entity's are, and only where the
    // translation table physically carries the column: one that predates it has none to give,
    // and its languages are then judged by the entity's own rows alone. Inside a write, only the
    // verdict remembered from before it opened is asked.
    if (!args.stamps) continue;
    const carriesStamp =
      within === undefined
        ? await resolveCompanionColumn(
            args.adapter,
            name,
            COMPANION_UPDATED_AT_COLUMN
          )
        : cachedCompanionColumn(
            args.adapter,
            name,
            COMPANION_UPDATED_AT_COLUMN
          ) === true;
    if (!carriesStamp) continue;
    const stamp = buildCompanionStampTable(name, args.adapter.dialect);
    const db =
      within === undefined
        ? args.adapter.getDrizzle<SelectableDb>()
        : (within.executor as SelectableDb);
    const stamped = await db
      .select({
        _parent: stamp.parent,
        _locale: stamp.locale,
        updatedAt: stamp.updatedAt,
      })
      .from(stamp.table)
      .where(
        and(
          inArray(stamp.parent as never, instanceIds.map(String)),
          inArray(stamp.locale as never, [...args.locales])
        )
      );
    for (const row of stamped) {
      const document = documentOf.get(String(row._parent));
      if (document === undefined) continue;
      const entry = entryOf(documentLanguageKey(document, String(row._locale)));
      entry.updatedAt = laterStamp(entry.updatedAt, stampMillis(row.updatedAt));
    }
  }
  return out;
}

/**
 * Whether a document's language is stale once its top-level components' text is weighed beside
 * its own row: {@link readStaleLocales}' rule, with each language's stamp the latest of its own
 * row's and its component rows'. Where its values' provenance is recorded, those decide
 * (`languageOutOfDateSql`): stale when one of them is out of date, and by the stamps only where
 * none is recorded or one's source cannot be told; the stamps are compared with the source the
 * records claim (the greatest, as `stampSourceLocaleSql` takes it), else the default language.
 * Strict, and unknown (never stale) where either stamp is missing.
 */
export function componentLanguageStale(args: {
  entryId: string;
  code: string;
  defaultLocale: string;
  provenance: boolean;
  fields: Record<string, FieldProvenance> | undefined;
  entityStamps: ReadonlyMap<string, number>;
  components: ReadonlyMap<string, ComponentLanguage>;
}): boolean {
  const records = Object.values(args.fields ?? {}).flatMap(field => [
    field,
    ...Object.values(field.texts ?? {}),
  ]);
  if (
    args.provenance &&
    Object.values(args.fields ?? {}).some(field => field.outOfDate === true)
  ) {
    return true;
  }
  const claimed = args.provenance
    ? records
        .map(record => record.sourceLocale)
        .filter((locale): locale is string => typeof locale === "string")
        .sort()
        .pop()
    : undefined;
  const source = claimed ?? args.defaultLocale;
  const stampOf = (locale: string): number | undefined => {
    const key = documentLanguageKey(args.entryId, locale);
    return laterStamp(
      args.entityStamps.get(key),
      args.components.get(key)?.updatedAt
    );
  };
  const target = stampOf(args.code);
  const from = stampOf(source);
  const byStamp = target !== undefined && from !== undefined && from > target;
  if (!byStamp) return false;
  if (!args.provenance || records.length === 0) return true;
  // A record whose source cannot be compared leaves the language to its stamp.
  return records.some(
    record => record.origin !== "original" && record.outOfDate === undefined
  );
}
