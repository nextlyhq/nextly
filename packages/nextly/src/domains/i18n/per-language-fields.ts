/**
 * Which fields of a collection or Single hold values per language.
 *
 * @module domains/i18n/per-language-fields
 */
import { addressableFieldsOf } from "../../shared/addressable-fields";
import { directComponentFields } from "../field-groups/direct-component-fields";
import { fieldGroupSlugList } from "../field-groups/storage/field-group-field-type";

import type { SanitizedLocalizationConfig } from "./config/types";
import {
  contentDiffersByLanguage,
  publishesPerLanguage,
  storesPerLanguage,
} from "./per-language-storage";
import { translationColumnOf } from "./shared-structure";

/**
 * What these read of a field: its type, its name, and, for a field group, the
 * group it references. A stored definition and a code-defined config both
 * carry them.
 */
type FieldShape = {
  readonly type: string;
  readonly name?: string;
  /** A container's fields: a group with no name lays them out where it sits. */
  readonly fields?: readonly FieldShape[];
};

/**
 * The fields judged per language when every language is published: the
 * translated fields, and each field whose component is translated, or holds,
 * placed directly in it at any depth, a component that is: such a component's
 * values are rows of its own, stored per language. A dynamic zone counts when
 * any type it permits does. References are read through `fieldGroupSlugList`,
 * so a definition stored under the migrated `fieldGroup` / `fieldGroups` keys
 * counts as the field-group saver sees it. Without `fieldsOf`, only the
 * components a field names are asked.
 */
export async function perLanguageFieldNames(
  fieldConfigs: readonly FieldShape[],
  localizedFieldNames: ReadonlySet<string>,
  isComponentLocalized: (slug: string) => Promise<boolean>,
  fieldsOf?: (slug: string) => Promise<readonly FieldShape[] | null>
): Promise<Set<string>> {
  const names = new Set(localizedFieldNames);
  // Through groups with no name, which only lay fields out: the field groups in one are stored
  // where it sits, as those beside it are.
  for (const field of directComponentFields(fieldConfigs)) {
    if (field.name === undefined) continue;
    if (
      await holdsPerLanguageComponent(
        fieldGroupSlugList(field),
        isComponentLocalized,
        fieldsOf
      )
    ) {
      names.add(field.name);
    }
  }
  return names;
}

/**
 * Whether any of `slugs`, or a component placed directly in one of them at any depth, stores its
 * values per language. Each component is asked once, so one that holds itself ends the walk.
 */
async function holdsPerLanguageComponent(
  slugs: readonly string[],
  isComponentLocalized: (slug: string) => Promise<boolean>,
  fieldsOf:
    | ((slug: string) => Promise<readonly FieldShape[] | null>)
    | undefined
): Promise<boolean> {
  const reached = [...slugs];
  const asked = new Set<string>();
  for (const slug of reached) {
    if (asked.has(slug)) continue;
    asked.add(slug);
    if (await isComponentLocalized(slug)) return true;
    // Those placed directly in it, a group with no name included, are rows of their own.
    const placed = directComponentFields(
      (fieldsOf ? await fieldsOf(slug) : null) ?? []
    );
    for (const field of placed) reached.push(...fieldGroupSlugList(field));
  }
  return false;
}

/** A field group's definition, as {@link reachesLocalizedFieldGroupIn} reads it. */
export interface FieldGroupDefinition {
  readonly localized?: boolean;
  readonly fields?: readonly FieldShape[] | null;
}

/**
 * Whether `fieldConfigs` reach a field group whose definition is localized:
 * one they reference, or one inside a group they reference, at any depth. A
 * localized group stores its values per language, in its own table, whatever
 * languages the collection, Single or group around it stores.
 *
 * Each group's definition comes from `groupOf`: `null` for a group that is
 * not defined, and `undefined` for one not read yet, which is answered as
 * `{ unread: slug }` so a caller reading definitions as it goes reads that
 * one and asks again. Each group is looked at once, so a group that holds
 * itself ends the walk. The one walk for this question, on the registered
 * configuration and on the stored definitions alike.
 */
export function reachesLocalizedFieldGroupIn(
  fieldConfigs: readonly FieldShape[],
  groupOf: (slug: string) => FieldGroupDefinition | null | undefined
): boolean | { unread: string } {
  // Those at the top of `fields` and in a group with no name, which only lays them out: the same
  // walk the per-language question takes.
  const groupsIn = (fields: readonly FieldShape[]): string[] =>
    directComponentFields(fields).flatMap(field => fieldGroupSlugList(field));
  // Every group reached so far, in the order it was reached; the ones a group
  // holds join the end as it is looked at.
  const reached = groupsIn(fieldConfigs);
  const looked = new Set<string>();
  for (const slug of reached) {
    if (looked.has(slug)) continue;
    const group = groupOf(slug);
    if (group === undefined) return { unread: slug };
    looked.add(slug);
    if (group?.localized === true) return true;
    reached.push(...groupsIn(group?.fields ?? []));
  }
  return false;
}

/**
 * {@link reachesLocalizedFieldGroupIn}, reading each group it reaches through
 * `readGroup` once, as the walk first needs it.
 */
export function reachesLocalizedFieldGroup(
  fieldConfigs: readonly FieldShape[],
  readGroup: (slug: string) => Promise<FieldGroupDefinition | null>
): Promise<boolean> {
  return answeredReadingEachGroup(
    groupOf => reachesLocalizedFieldGroupIn(fieldConfigs, groupOf),
    readGroup
  );
}

/**
 * The answer of `ask`, reading each field group it names as unread through `readGroup` once, as it
 * first needs it, and asking again until it answers.
 */
async function answeredReadingEachGroup(
  ask: (
    groupOf: (slug: string) => FieldGroupDefinition | null | undefined
  ) => boolean | { unread: string },
  readGroup: (slug: string) => Promise<FieldGroupDefinition | null>
): Promise<boolean> {
  const read = new Map<string, FieldGroupDefinition | null>();
  for (;;) {
    const answer = ask(slug => read.get(slug));
    if (typeof answer === "boolean") return answer;
    read.set(answer.unread, await readGroup(answer.unread));
  }
}

/**
 * Whether a collection or Single keeps any of its content per language, so a rule judging it is
 * told the language a write names: marked translated; under per-language storage, holding a
 * translatable value or a field group anywhere its own fields are stored, inside a group with no
 * name included (`contentDiffersByLanguage` of its addressable fields); or reaching a localized
 * field group at any depth (`reachesLocalizedFieldGroupIn`). Such a document's other values are
 * every language's, so each is judged told every language.
 *
 * The one answer the rules' language (`languagesOfContent`) and every shared-value check of an
 * entry and a Single read, so no rule is told one language where no shared check stands in for
 * the others. `{ unread }` names a field group `groupOf` has not read yet.
 */
export function keepsContentPerLanguageIn(
  entity:
    | { localized?: unknown; fields?: readonly FieldShape[] }
    | null
    | undefined,
  groupOf: (slug: string) => FieldGroupDefinition | null | undefined
): boolean | { unread: string } {
  const fields = entity?.fields ?? [];
  if (
    contentDiffersByLanguage({
      localized: entity?.localized,
      fields: addressableFieldsOf(fields),
    })
  ) {
    return true;
  }
  return reachesLocalizedFieldGroupIn(fields, groupOf);
}

/**
 * {@link keepsContentPerLanguageIn}, reading each field group it reaches through `readGroup` once,
 * as the walk first needs it.
 */
export function keepsContentPerLanguage(
  entity:
    | { localized?: unknown; fields?: readonly FieldShape[] }
    | null
    | undefined,
  readGroup: (slug: string) => Promise<FieldGroupDefinition | null>
): Promise<boolean> {
  return answeredReadingEachGroup(
    groupOf => keepsContentPerLanguageIn(entity, groupOf),
    readGroup
  );
}

/**
 * Whether the site has one language alone, so a value its languages share is shown in no other:
 * `localization` is its list as it is now, the one the rules are told (`appLocalization`). A site
 * that never set languages up has one, the language its values are stored under
 * (`IMPLICIT_LANGUAGE`). A language Settings removed is in no list and is served to nobody, so it
 * does not count, though its rows are kept. Only the checks of a shared change ask this: whether
 * content is kept per language (`keepsContentPerLanguage`) stays the storage's answer, however
 * many languages there are.
 *
 * A stored list that cannot be read never reaches here: bringing it up to date
 * (`LanguageRegistry.refresh`) fails the start, or the request, that needed it. A caller holding no
 * list at all is answered no, so the checks run.
 */
export function hasOneLanguage(
  localization: SanitizedLocalizationConfig | undefined
): boolean {
  return localization?.locales.length === 1;
}

/**
 * `readGroup`, answered first from the field groups' schemas a caller already resolved (`known`):
 * a save resolves them before its transaction opens, so a field group they hold needs no read of
 * the registry, outside that transaction, to be told again. One they hold unresolved, or don't
 * hold, is read.
 */
export function resolvedGroupsFirst(
  known:
    | ReadonlyMap<
        string,
        {
          readonly resolved: boolean;
          readonly localized: boolean;
          readonly fields: readonly FieldShape[];
        }
      >
    | null
    | undefined,
  readGroup: (slug: string) => Promise<FieldGroupDefinition | null>
): (slug: string) => Promise<FieldGroupDefinition | null> {
  return slug => {
    const schema = known?.get(slug);
    return schema?.resolved === true
      ? Promise.resolve({ localized: schema.localized, fields: schema.fields })
      : readGroup(slug);
  };
}

/**
 * Whether a collection or Single is given a translations table where it runs: its translatable
 * values kept per language (`storesPerLanguage`), and one of the fields at the top of its
 * definition with a column on that table (`translationColumnOf`), the list and the question the
 * runtime's companion is built from (`localizedFieldRefs`). A translatable field inside a group
 * with no name is stored on the shared row, as `translatedAsStored` reads it, so it gives none.
 * This is where a language's own status is kept, so it is what decides who may move it; the
 * migration side's `hasTranslationsTable` answers for the tables a migration writes.
 */
function buildsTranslationsTable(
  entity:
    | { localized?: unknown; fields?: readonly unknown[] | null }
    | null
    | undefined
): boolean {
  if (entity === null || entity === undefined) return false;
  if (!storesPerLanguage(entity)) return false;
  return (entity.fields ?? []).some(
    field => translationColumnOf(field) !== null
  );
}

/**
 * Whether a collection or Single keeps a status of its own in each language, as its storage does:
 * Draft/Published on a document marked translated (`publishesPerLanguage`), with a translations
 * table to hold each language's status as the runtime builds one (`buildsTranslationsTable`). One
 * without that table, its values shared, kept in field groups or laid out in groups with no name,
 * keeps its one status on its own row, every language's.
 *
 * The one answer every decision about a language's own status reads, the rules' language
 * included (`languagesOfContent`); `publishesPerLanguage` alone says what a translations table
 * carries where there is one, for building it.
 */
export function keepsStatusPerLanguageIn(
  entity:
    | {
        localized?: unknown;
        status?: unknown;
        fields?: readonly unknown[] | null;
      }
    | null
    | undefined
): boolean {
  return (
    entity !== null &&
    entity !== undefined &&
    publishesPerLanguage(entity) &&
    buildsTranslationsTable(entity)
  );
}

/**
 * Whether a collection or Single is marked translated, with Draft/Published, yet keeps one status
 * for every language (`keepsStatusPerLanguageIn` false): its languages go live, and come down,
 * together, with its shared part.
 */
export function keepsOneStatusForEveryLanguageIn(
  entity:
    | {
        localized?: unknown;
        status?: unknown;
        fields?: readonly unknown[] | null;
      }
    | null
    | undefined
): boolean {
  return (
    entity !== null &&
    entity !== undefined &&
    publishesPerLanguage(entity) &&
    !keepsStatusPerLanguageIn(entity)
  );
}
