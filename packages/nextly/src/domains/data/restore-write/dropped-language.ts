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
  shapeOfRow,
  type SharedStructureShape,
} from "../../i18n/shared-structure";

/** Whether `value` is a plain record of named values. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * `value` with every translated value its shape names emptied, at every
 * depth: a record's own (`texts`), and those inside the groups and rows it
 * keeps (`inner`); a list's rows each the same way.
 */
function withoutTranslations(
  value: unknown,
  shape: SharedStructureShape
): unknown {
  if (Array.isArray(value)) {
    return value.map(row => withoutTranslations(row, shape));
  }
  if (!isRecord(value)) return value;
  // Its own type's shape, where a field holds several.
  const own = shapeOfRow(value, shape);
  const out = { ...value };
  for (const name of own.texts) {
    if (name in out) out[name] = null;
  }
  for (const [name, inner] of Object.entries(own.inner)) {
    if (name in out) out[name] = withoutTranslations(out[name], inner);
  }
  return out;
}

/**
 * The field groups `held` holds in a dropped language, each instance with
 * its translated values emptied at every depth (`shapes`, by field, from
 * `fieldGroupShapes`): the values to judge that language by, one per
 * field-group field it holds a value for.
 */
export function droppedLanguageValues(
  held: Record<string, unknown>,
  shapes: ReadonlyMap<string, SharedStructureShape>
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const [name, shape] of shapes) {
    const value = held[name];
    if (value === undefined || value === null) continue;
    values[name] = withoutTranslations(value, shape);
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
