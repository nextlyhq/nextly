/**
 * Which media items a stored document uses, read from what its tables hold,
 * and the record of it rewritten.
 *
 * Read rather than taken from what a write path had in hand: there are many
 * write paths, and a partial update, a promotion or a publish of every
 * language each holds a different part of the document. Reading the stored
 * rows on the write's own transaction, after the write, sees exactly what it
 * left, whichever path made it; and the rebuild command reads them the same
 * way, so a rebuilt record and a written one cannot disagree.
 *
 * A document's values come from three places, and each gives its references
 * a language:
 *
 *   - its main row holds the values every language shares, recorded under "",
 *     the rows and shared values of a repeater or a group with text inside it
 *     among them;
 *   - its translations table, where there is one, holds each language's own
 *     translatable values, recorded under that language, the text inside such
 *     a repeater or group among them;
 *   - its field groups' tables hold their instances per language: a
 *     translated field group's translatable fields recorded under the
 *     language, and every other value in it, which each language reads the
 *     same, under "".
 *
 * @module domains/media/usage/stored-document-usage
 */

import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { isFieldGroupField } from "../../../collections/fields/guards";
import type { FieldConfig } from "../../../collections/fields/types";
import type { FieldGroupDataService } from "../../../services/field-groups/field-group-data-service";
import { readComponentSubtreesByLocale } from "../../field-groups/read-component-subtrees";
import type { LocalizedFieldRef } from "../../i18n/companion-join";
import { withComponentShapes } from "../../i18n/runtime/component-shapes";
import { assembleStoredValue } from "../../i18n/shared-structure";
import {
  fieldsStoredOnRow,
  toSnakeCase,
} from "../../schema/services/field-column-descriptor";
import type { ComponentSchemas } from "../../versions/restore-snapshot";
import { resolveComponentSchemas } from "../../versions/restore-version";

import { declaredJsonReferencesOf } from "./json-media-references";
import {
  collectFieldGroupReferences,
  collectMediaReferences,
  type FieldGroupSchemas,
  type DeclaredJsonReferences,
} from "./media-references";
import {
  recordedLanguages,
  removeDocumentUsage,
  replaceDocumentUsage,
  type LocatedMediaReference,
  type UsageSubject,
} from "./media-usage-store";

/** A document's translations table, when its translatable values are there. */
export interface UsageTranslations {
  companionTableName: string;
  /**
   * Each field with a column there: a translated field's own value, or, for a
   * repeater or a group keeping one structure in every language
   * (`sharedStructure`), the text inside it alone.
   */
  localizedFields: readonly LocalizedFieldRef[];
}

/** Where one document is stored. */
export interface StoredDocumentSource {
  /** The document's main table. */
  tableName: string;
  /** The id of its row there. */
  rowId: string;
  fields: readonly FieldConfig[];
  /**
   * Its translations table, when it is there to read: absent before the
   * translations migration has run, when the translatable values are still
   * on the main row.
   */
  translations: UsageTranslations | null;
}

/** What reading a document needs besides the transaction. */
export interface StoredUsageDeps {
  /** Absent when no field-group service is registered. */
  fieldGroupDataService: FieldGroupDataService | undefined;
  /**
   * Every language whose content the site keeps: the active ones and any
   * removed in Settings and kept inactive (`storedLanguageCodes`). Empty when
   * it has no localization. A document's field groups are read in every
   * language its record names besides, since one that left the configuration
   * keeps its content.
   */
  locales: readonly string[];
  /**
   * Languages to read field groups in besides, for a rebuild, which has
   * emptied the record a save would find them in (`fieldGroupLanguages`).
   */
  heldLanguages?: readonly string[];
  /** The adapter's `maxParamsPerQuery`, which no statement passes. */
  maxParams: number;
}

/** A field's name, or "" for a field that has none. */
function nameOf(field: FieldConfig): string {
  const name = (field as { name?: unknown }).name;
  return typeof name === "string" ? name : "";
}

/** A stored value, under its field's name or its column's. */
function storedValue(row: Record<string, unknown>, name: string): unknown {
  return row[name] !== undefined ? row[name] : row[toSnakeCase(name)];
}

/**
 * The references the main row's shared values make: every field's but those
 * `translated` names, whose whole value is each language's own.
 */
function mainRowReferences(
  row: Record<string, unknown>,
  fields: readonly FieldConfig[],
  translated: ReadonlySet<string>,
  schemas: FieldGroupSchemas,
  declared: DeclaredJsonReferences
): LocatedMediaReference[] {
  const shared = fields.filter(
    field =>
      !isFieldGroupField(field as { type: string }) &&
      !translated.has(nameOf(field))
  );
  const values: Record<string, unknown> = {};
  for (const field of shared) {
    const name = nameOf(field);
    if (name !== "") values[name] = storedValue(row, name);
  }
  return collectMediaReferences(shared, values, schemas, declared).map(ref => ({
    ...ref,
    locale: "",
  }));
}

/** A reference, and where it sits, as a key two readings of it share. */
function referenceKey({ locale: _locale, ...ref }: LocatedMediaReference) {
  return JSON.stringify(Object.entries(ref).sort());
}

/**
 * The references each language's translated values make. A repeater's or a
 * group's text is read laid on the structure the main row holds, as a read of
 * the document lays it (`assembleStoredValue`), and what the structure makes
 * by itself (`shared`) belongs to no language, so it is left out here.
 */
async function translationReferences(
  tx: TransactionContext,
  main: Record<string, unknown>,
  source: StoredDocumentSource,
  shared: readonly LocatedMediaReference[],
  schemas: FieldGroupSchemas,
  declared: DeclaredJsonReferences
): Promise<LocatedMediaReference[]> {
  const translations = source.translations;
  if (translations === null || translations.localizedFields.length === 0) {
    return [];
  }
  const rows = await tx.select<Record<string, unknown>>(
    translations.companionTableName,
    { where: { and: [{ column: "_parent", op: "=", value: source.rowId }] } }
  );
  const names = new Set(translations.localizedFields.map(f => f.name));
  const fields = source.fields.filter(field => names.has(nameOf(field)));
  const refs: LocatedMediaReference[] = [];
  const everyLanguages = new Set(shared.map(referenceKey));
  for (const row of rows) {
    const stored = row._locale ?? row.locale;
    const locale = typeof stored === "string" ? stored : "";
    const values: Record<string, unknown> = {};
    for (const field of translations.localizedFields) {
      const own =
        row[field.name] !== undefined ? row[field.name] : row[field.column];
      values[field.name] = field.sharedStructure
        ? assembleStoredValue(
            storedValue(main, field.name),
            [own],
            field.sharedStructure
          )
        : own;
    }
    for (const ref of collectMediaReferences(
      fields,
      values,
      schemas,
      declared
    )) {
      const located = { ...ref, locale };
      if (!everyLanguages.has(referenceKey(located))) refs.push(located);
    }
  }
  return refs;
}

/** The references the document's field-group instances make, per language. */
async function fieldGroupReferences(
  tx: TransactionContext,
  deps: StoredUsageDeps,
  source: StoredDocumentSource,
  schemas: ComponentSchemas,
  subject: UsageSubject
): Promise<LocatedMediaReference[]> {
  const groupFields = source.fields.filter(field =>
    isFieldGroupField(field as { type: string })
  );
  if (groupFields.length === 0 || deps.fieldGroupDataService === undefined) {
    return [];
  }
  const refs: LocatedMediaReference[] = [];
  const languages = new Set<string | undefined>([
    ...(deps.locales.length > 0 ? deps.locales : [undefined]),
    ...(deps.heldLanguages ?? []),
    // On the write's own transaction, before its rows are replaced.
    ...(await recordedLanguages(tx, subject)),
  ]);
  const byLanguage = await readComponentSubtreesByLocale({
    fieldGroupDataService: deps.fieldGroupDataService,
    tx,
    entryId: source.rowId,
    parentTable: source.tableName,
    fieldConfigs: [...source.fields],
    locales: [...languages],
    // A removed language's instances are kept, and read as stored: what
    // they use stays recorded until adding the language again shows them.
    exactLanguage: true,
    reason: "media-usage-field-group-read",
    logContext: { kind: subject.kind, slug: subject.slug },
  });
  for (const [language, subtrees] of byLanguage) {
    // A shared value is read the same in every language and recorded once,
    // under "": the rows are keyed by field, language and item.
    for (const field of groupFields) {
      const found = collectFieldGroupReferences(
        field,
        subtrees[nameOf(field)],
        schemas
      );
      for (const { translated, ...ref } of found) {
        refs.push({
          ...ref,
          locale: translated && language !== undefined ? language : "",
        });
      }
    }
  }
  return refs;
}

/**
 * Every reference the stored document makes, in every language, read on
 * `tx`; or `null` when its row is not there.
 */
async function storedDocumentReferences(
  tx: TransactionContext,
  deps: StoredUsageDeps,
  subject: UsageSubject,
  stored: StoredDocumentSource
): Promise<LocatedMediaReference[] | null> {
  // The fields the document's row holds, those inside a group with no name
  // among them, so each reader below finds a value where it is stored.
  // A container's text is found by the fields of the field groups it holds.
  const source: StoredDocumentSource = {
    ...stored,
    fields: fieldsStoredOnRow(stored.fields),
    translations: stored.translations && {
      ...stored.translations,
      localizedFields: await withComponentShapes(
        stored.translations.localizedFields,
        tx.getDrizzle()
      ),
    },
  };
  const row = await tx.selectOne<Record<string, unknown>>(source.tableName, {
    where: { and: [{ column: "id", op: "=", value: source.rowId }] },
  });
  if (row === null || row === undefined) return null;
  // Read on the transaction's connection: the registry lookup would
  // otherwise wait for a pooled one this transaction may be holding.
  const schemas = await resolveComponentSchemas(
    [...source.fields],
    tx.getDrizzle()
  );
  const translated = new Set(
    source.translations?.localizedFields.flatMap(field =>
      field.sharedStructure ? [] : [field.name]
    ) ?? []
  );
  // What the document's own `json` fields declare they name by id, as this
  // boot's configuration declares it.
  const declared = declaredJsonReferencesOf(subject);
  const shared = mainRowReferences(
    row,
    source.fields,
    translated,
    schemas,
    declared
  );
  return [
    ...shared,
    ...(await translationReferences(
      tx,
      row,
      source,
      shared,
      schemas,
      declared
    )),
    ...(await fieldGroupReferences(tx, deps, source, schemas, subject)),
  ];
}

/**
 * Rewrite the record of `subject` from what its tables hold now, on `tx`,
 * the transaction of the write that changed it. A document whose row is gone
 * keeps no record.
 */
export async function recordStoredDocumentUsage(
  tx: TransactionContext,
  deps: StoredUsageDeps,
  subject: UsageSubject,
  source: StoredDocumentSource
): Promise<void> {
  const refs = await storedDocumentReferences(tx, deps, subject, source);
  if (refs === null) {
    await removeDocumentUsage(tx, subject);
    return;
  }
  await replaceDocumentUsage(tx, subject, refs, deps.maxParams);
}
