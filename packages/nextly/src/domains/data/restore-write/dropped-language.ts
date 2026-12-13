/**
 * What a language a restore drops is left holding, for the field access it
 * is judged by.
 *
 * A restore writes the languages it is given and removes the rest: a
 * dropped language's translated values go, while what every language shares
 * stays as the restored languages write it. For the values a translation
 * table keeps, the seams judge each one as removed. A field group keeps its
 * translated values per instance, beside the values its instances share, so
 * here each instance the language holds is taken as it is, with its
 * translated values emptied: judged against the instance as held, only what
 * the language loses differs.
 *
 * @module domains/data/restore-write/dropped-language
 */
import {
  directComponentFields,
  type DirectField,
} from "../../field-groups/direct-component-fields";
import { fieldGroupSlugList } from "../../field-groups/storage/field-group-field-type";
import { readFieldGroupType } from "../../field-groups/storage/field-group-type-key";
import { resolveLocalizedFieldNames } from "../../i18n/classify-fields";

/** A field group's definition, as the field-group service reads it. */
export type FieldGroupDefinitionOf = (slug: string) => Promise<{
  localized: boolean;
  fields: readonly { name?: string; type: string; localized?: boolean }[];
} | null>;

/** Whether `value` is a plain record of named values. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The field groups `held` holds in a dropped language, each instance with
 * its translated values emptied: the values to judge that language by, one
 * per field-group field it holds a value for.
 */
export async function droppedLanguageValues(
  held: Record<string, unknown>,
  fields: readonly DirectField[],
  definitionOf: FieldGroupDefinitionOf
): Promise<Record<string, unknown>> {
  const translatedOf = new Map<string, readonly string[]>();
  const translated = async (slug: string): Promise<readonly string[]> => {
    const known = translatedOf.get(slug);
    if (known) return known;
    const definition = await definitionOf(slug);
    // Its named fields, each kept per language or shared as its own flag
    // and the group's say.
    const named = (definition?.fields ?? []).flatMap(field =>
      typeof field.name === "string" ? [{ ...field, name: field.name }] : []
    );
    const names = definition
      ? resolveLocalizedFieldNames(named, definition.localized)
      : [];
    translatedOf.set(slug, names);
    return names;
  };
  const emptied = async (
    instance: unknown,
    field: DirectField
  ): Promise<unknown> => {
    if (!isRecord(instance)) return instance;
    const slug = readFieldGroupType(instance) ?? fieldGroupSlugList(field)[0];
    if (slug === undefined) return instance;
    const out = { ...instance };
    for (const name of await translated(slug)) {
      if (name in out) out[name] = null;
    }
    return out;
  };
  const values: Record<string, unknown> = {};
  for (const field of directComponentFields(fields)) {
    const name = field.name;
    const value = name === undefined ? undefined : held[name];
    if (name === undefined || value === undefined || value === null) continue;
    values[name] = Array.isArray(value)
      ? await Promise.all(value.map(instance => emptied(instance, field)))
      : await emptied(value, field);
  }
  return values;
}

/**
 * What a restore drops of a document kept per language: the site's languages
 * the given documents are not in, and the translated fields of its
 * translation table, whose values those languages lose. Nothing for a
 * document with no languages.
 */
export function droppedLanguages(
  siteLanguages: readonly { code: string }[] | undefined,
  documents: readonly { locale: string | null }[],
  companion: { localizedFields: readonly { name: string }[] } | null
): { locales: string[]; translated: string[] } {
  const restored = new Set(documents.map(document => document.locale));
  if (restored.has(null)) return { locales: [], translated: [] };
  return {
    locales: (siteLanguages ?? [])
      .map(language => language.code)
      .filter(locale => !restored.has(locale)),
    translated: (companion?.localizedFields ?? []).map(field => field.name),
  };
}
