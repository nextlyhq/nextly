/**
 * Which of a document's fields its translation page shows, and how: the text
 * written per language, a row each; the containers whose text is written per
 * language inside them; the shared fields, named and edited in the editor; and
 * the page-builder content, named and translated in its own editor.
 *
 * Read off the document rather than off the schema alone. The server answers a
 * read of every language with the translatable fields the reader may read, and
 * leaves out of it every field they may not, so what it answered is both the
 * classification storage uses and the access rule, and neither is worked out a
 * second time here.
 *
 * A reader whose access stops at the language being written is refused the
 * read of every language. Their page is read off the schema and the read of
 * that language instead: what the schema keeps per language, among the fields
 * that read answered, which leaves out every field they may not read.
 *
 * @module components/features/translations/page/translation-fields
 */

import { isFieldLocalized, type FieldConfig } from "nextly/config";
import { isFieldGroupFieldType } from "nextly/field-group-type";

import { fieldAdminGates } from "@admin/components/features/entries/fields/field-admin-gates";
import { fieldLabel } from "@admin/lib/field-label";
import { addressableFieldsWithin } from "@admin/lib/plugins/document-view-registry";

import { holdsText, OWN_EDITOR_TYPES } from "./nested-text";

/** One field the page names: its declaration, and what it is called. */
export interface TranslationField {
  field: FieldConfig;
  name: string;
  label: string;
  /**
   * The unnamed groups around the field, outermost first: the form passes
   * their gates down to it, so a read-only row makes it read-only and a row
   * whose condition is false hides it.
   */
  within?: readonly FieldConfig[];
}

export interface TranslationFieldSet {
  /** Written here, one value per language. */
  rows: TranslationField[];
  /** Containers holding text per language inside them. */
  nested: TranslationField[];
  /** The rows and the containers together, in the form's order. */
  written: TranslationField[];
  /** The same in every language, and edited in the editor. */
  shared: TranslationField[];
  /** Kept per language, and written in an editor of its own. */
  elsewhere: TranslationField[];
}

/** Each translatable field's stored value in each language the reader may read. */
export type ValuesPerLanguage = Readonly<
  Record<string, Readonly<Record<string, unknown>>>
>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The values per language a read of every language carries. */
export function valuesPerLanguage(
  document: Readonly<Record<string, unknown>>
): ValuesPerLanguage {
  const every = document._allLocales;
  if (!isRecord(every)) return {};
  const values: Record<string, Readonly<Record<string, unknown>>> = {};
  for (const [name, byLanguage] of Object.entries(every)) {
    if (isRecord(byLanguage)) values[name] = byLanguage;
  }
  return values;
}

/** Field types whose value is other fields' values. */
const CONTAINER_TYPES: ReadonlySet<string> = new Set(["group", "repeater"]);

/** Field types whose text is written in an editor of its own. */

function isContainer(field: FieldConfig): boolean {
  // Widened: a plugin contributes types the catalog's own union does not name.
  const type: string = field.type;
  return CONTAINER_TYPES.has(type) || isFieldGroupFieldType(type);
}

function labelOf(field: FieldConfig, name: string): string {
  const label = "label" in field ? field.label : undefined;
  return fieldLabel({
    name,
    label: typeof label === "string" ? label : undefined,
  });
}

/**
 * The fields the page writes, by their declarations alone, for a page that
 * hasn't read the document: text of their own, kept per language.
 */
export function fieldsWrittenPerLanguage(
  fields: readonly FieldConfig[]
): ReadonlySet<string> {
  const written = addressableFieldsWithin(fields).filter(
    ({ field, path }) =>
      path !== "" &&
      !isContainer(field) &&
      !OWN_EDITOR_TYPES.has(field.type) &&
      isFieldLocalized(
        {
          type: field.type,
          name: path,
          localized: (field as { localized?: boolean }).localized,
        },
        true
      )
  );
  return new Set(written.map(({ path }) => path));
}

/** Where the page shows a field. */
type Place = "rows" | "nested" | "shared" | "elsewhere";

/** Where a field kept per language is shown, by what it holds. */
function placeKeptPerLanguage(field: FieldConfig): Place {
  const type: string = field.type;
  if (OWN_EDITOR_TYPES.has(type)) return "elsewhere";
  if (!isContainer(field)) return "rows";
  // A container may be kept per language for a component that turns out to
  // hold no text: then all of it is shared.
  return holdsText(field) ? "nested" : "shared";
}

/**
 * Where the page shows one field, by a read of every language; undefined where
 * the reader may not read it.
 */
function placeOf(
  field: FieldConfig,
  path: string,
  perLanguage: ValuesPerLanguage,
  document: Readonly<Record<string, unknown>>
): Place | undefined {
  if (!Object.hasOwn(perLanguage, path)) {
    return Object.hasOwn(document, path) ? "shared" : undefined;
  }
  return placeKeptPerLanguage(field);
}

/**
 * Whether the schema keeps a field per language: by the test storage reads
 * (`isFieldLocalized`), a container by the text inside it. Nothing an unnamed
 * group saying it is not translated lays out is, as storage keeps it.
 */
function declaredPerLanguage(
  field: FieldConfig,
  path: string,
  within: readonly FieldConfig[]
): boolean {
  const shared = within.some(
    group => (group as { localized?: unknown }).localized === false
  );
  if (shared) return false;
  if (isContainer(field)) return holdsText(field);
  const { localized, virtual, options } = field as {
    localized?: boolean;
    virtual?: boolean;
    options?: unknown;
  };
  return isFieldLocalized(
    { type: field.type, name: path, localized, virtual, options },
    true
  );
}

/**
 * Each field where `placeOf` puts it, in the form's own order; one it puts
 * nowhere is left out. A hidden field is not shown, as in the form.
 */
function fieldSet(
  fields: readonly FieldConfig[],
  placeOf: (
    field: FieldConfig,
    path: string,
    within: readonly FieldConfig[]
  ) => Place | undefined
): TranslationFieldSet {
  const set: TranslationFieldSet = {
    rows: [],
    nested: [],
    written: [],
    shared: [],
    elsewhere: [],
  };
  for (const { field, path, within } of addressableFieldsWithin(fields)) {
    if (path === "") continue;
    if ([...within, field].some(each => fieldAdminGates(each).hidden)) continue;
    const shown: TranslationField = {
      field,
      name: path,
      label: labelOf(field, path),
      ...(within.length === 0 ? {} : { within }),
    };
    const place = placeOf(field, path, within);
    if (place === undefined) continue;
    set[place].push(shown);
    if (place === "rows" || place === "nested") set.written.push(shown);
  }
  return set;
}

/**
 * The document's fields as its translation page shows them, in the form's own
 * order: its top-level fields, those of an unnamed group among them. `document`
 * is a read of every language. A hidden field is not shown, as in the form.
 */
export function translationFields(
  fields: readonly FieldConfig[],
  document: Readonly<Record<string, unknown>>
): TranslationFieldSet {
  const perLanguage = valuesPerLanguage(document);
  return fieldSet(fields, (field, path) =>
    placeOf(field, path, perLanguage, document)
  );
}

/**
 * The same, for a reader refused the read of every language: `written` is the
 * read of the language being written. A field it answered is written here when
 * the schema keeps it per language, and shared otherwise; one it left out the
 * reader may not read.
 */
export function translationFieldsInOneLanguage(
  fields: readonly FieldConfig[],
  written: Readonly<Record<string, unknown>>
): TranslationFieldSet {
  return fieldSet(fields, (field, path, within) => {
    if (!Object.hasOwn(written, path)) return undefined;
    return declaredPerLanguage(field, path, within)
      ? placeKeptPerLanguage(field)
      : "shared";
  });
}
