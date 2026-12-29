/**
 * Which of a localized document's fields its storage keeps per language: the one answer a save, a
 * publish and a restore read to tell a language's value from a shared one, so none of them judges
 * a value shared that the storage keeps per language, or translated where every language shares
 * it.
 *
 * The storage keeps a value per language where its translations table has a column for it: a
 * field `hasTranslationColumn` names among the fields a row holds (`fieldsStoredOnRow`), a group
 * with no name's among them, as the table is built (`localizedFieldRefs`). A many-to-many relation
 * keeps its links in a junction every language shares, even marked translated.
 *
 * @module domains/i18n/translated-as-stored
 */

import { usesJunctionTable } from "../schema/field-rules";
import { fieldsStoredOnRow } from "../schema/services/field-column-descriptor";

import { translationColumnOf } from "./shared-structure";

/** A field of the translations table, as a companion schema lists it (`localizedFields`). */
export interface TranslationColumnRef {
  readonly name: string;
  /** Set where the field keeps one structure in every language, with text inside. */
  readonly sharedStructure?: unknown;
  /** Set where the field places components inside, which are read with their own fields. */
  readonly placingComponents?: unknown;
}

/** A document's translated fields, as its storage keeps them. */
export interface TranslatedAsStored {
  /**
   * Every field the translations table holds a value or a share of: a field translated whole,
   * and a container keeping translations inside, whose shared structure is judged on its own.
   */
  readonly names: ReadonlySet<string>;
  /** Of those, the fields translated whole: a change to one alone changes nothing shared. */
  readonly whole: ReadonlySet<string>;
}

/**
 * `localizedFields`, the fields a document's translations table holds, as its storage keeps them:
 * each one but a relation kept in a junction. None where the document keeps no translations table
 * (`localizedFields` absent), so every value is shared.
 *
 * @param fields The document's declared fields.
 */
export function translatedAsStored(
  localizedFields: readonly TranslationColumnRef[] | null | undefined,
  fields: readonly unknown[]
): TranslatedAsStored {
  const junctions = junctionFieldNames(fields);
  const kept = (localizedFields ?? []).filter(
    field => !junctions.has(field.name)
  );
  return {
    names: new Set(kept.map(field => field.name)),
    whole: new Set(
      kept
        .filter(
          field =>
            field.sharedStructure === undefined &&
            field.placingComponents === undefined
        )
        .map(field => field.name)
    ),
  };
}

/**
 * The fields a translations table built for `fields` holds, read off the declaration alone: what
 * `localizedFieldRefs` lists for the companion, with what {@link translatedAsStored} reads of each.
 * For a caller with no companion schema to hand.
 */
export function translationColumnsOf(
  fields: readonly unknown[]
): TranslationColumnRef[] {
  // Over the fields a row holds, as the table is built from them.
  return fieldsStoredOnRow(fields).flatMap(field => {
    const column = translationColumnOf(field);
    if (column === null) return [];
    return [
      column.keepsInside
        ? { name: column.name, sharedStructure: true }
        : { name: column.name },
    ];
  });
}

/**
 * The names of the fields among `fields` whose values a junction keeps, a group with no name's
 * among them (`fieldsStoredOnRow`).
 */
function junctionFieldNames(fields: readonly unknown[]): Set<string> {
  return new Set(
    fieldsStoredOnRow(fields).flatMap(field => {
      const { name } = field as { name?: unknown };
      return typeof name === "string" &&
        usesJunctionTable(field as { type?: unknown; options?: unknown })
        ? [name]
        : [];
    })
  );
}
