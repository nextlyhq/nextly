/**
 * A localized Single as it stands live, for the comparison that keeps a
 * publish from reverting a newer shared value: its main row and its
 * components, in the shape a version snapshot holds, and the fields every
 * language shares in it.
 *
 * One reader for the Single's three paths that compare (its publish, taking
 * the live values, and publishing every language), so they cannot come to
 * judge different documents.
 *
 * @module domains/singles/services/live-shared-single
 */

import type {
  SupportedDialect,
  TransactionContext,
} from "@nextlyhq/adapter-drizzle/types";

import { isFieldGroupField } from "../../../collections/fields/guards";
import type { FieldConfig } from "../../../collections/fields/types";
import type { FieldGroupFieldConfig } from "../../../collections/fields/types/component";
import type { DynamicSingleRecord } from "../../../schemas/dynamic-singles/types";
import type { FieldGroupDataService } from "../../../services/field-groups/field-group-data-service";
import { addressableFields } from "../../../shared/addressable-fields";
import { convertTimestampsToCamelCase } from "../../../shared/lib/case-conversion";
import { storedAtThisLevel } from "../../../shared/lib/field-level-registry";
import { withDecimalsByValue } from "../../field-groups/decimals-by-value";
import { instanceHeld } from "../../field-groups/one-instance";
import { readComponentSubtrees } from "../../field-groups/read-component-subtrees";
import { fieldGroupSlugList } from "../../field-groups/storage/field-group-field-type";
import { readFieldGroupType } from "../../field-groups/storage/field-group-type-key";
import { populateCompanionFields } from "../../i18n/companion-join";
import { perLanguageFieldNames } from "../../i18n/per-language-fields";
import type { CompanionSchema } from "../../i18n/runtime/companion-io";
import {
  cachedCompanionReadiness,
  type ReadinessScope,
} from "../../i18n/runtime/companion-readiness";
import {
  sharedStructureShape,
  splitSharedStructure,
} from "../../i18n/shared-structure";
import {
  translatedAsStored,
  translationColumnsOf,
} from "../../i18n/translated-as-stored";
import {
  asIdSet,
  sharedFieldNames,
  type SharedViews,
} from "../../versions/shared-publish-base";
import {
  resolveComponentFieldMap,
  tagComponentTypes,
  tagNestedComponentTypes,
} from "../../versions/tag-component-types";

/**
 * `row`, the Single's main row, with each repeater or group that keeps one
 * structure across languages read in `locale` alone: its structure with that
 * language's own text laid on it, no other language's filling in. What a held
 * share of such a field is laid over, so a publish writes back the text the
 * language holds and never another's in its place. Read on the caller's
 * transaction; `scope` is what the companion's readiness was settled on.
 *
 * With `components`, the Single's components are read in `locale` too, each
 * instance with its id and type, as a held component share is laid over them.
 */
export async function withLiveStructures(
  tx: TransactionContext,
  scope: ReadinessScope,
  live: Record<string, unknown>,
  companion: CompanionSchema | null,
  locale: string,
  components?: {
    fieldGroupDataService?: FieldGroupDataService;
    singleMeta: DynamicSingleRecord;
  }
): Promise<Record<string, unknown>> {
  const row = components
    ? {
        ...live,
        ...(await liveComponentsIn(tx, components, String(live.id), locale)),
      }
    : live;
  const structured =
    companion?.localizedFields.filter(f => f.sharedStructure) ?? [];
  if (!companion || structured.length === 0) return row;
  const read: Record<string, unknown> = {
    id: row.id,
    ...Object.fromEntries(
      structured.map(f => [f.name, row[f.column] ?? row[f.name]])
    ),
  };
  await populateCompanionFields({
    db: tx.getDrizzle<Parameters<typeof populateCompanionFields>[0]["db"]>(),
    companionTable: companion.table,
    localizedFields: structured,
    rows: [read],
    localeChain: [locale],
    readiness: cachedCompanionReadiness(scope, companion.companionTableName),
  });
  return { ...row, ...read };
}

/** The Single's components in `locale`, tagged as a draft holds them, read on `tx`. */
async function liveComponentsIn(
  tx: TransactionContext,
  deps: {
    fieldGroupDataService?: FieldGroupDataService;
    singleMeta: DynamicSingleRecord;
  },
  entryId: string,
  locale: string
): Promise<Record<string, unknown>> {
  const service = deps.fieldGroupDataService;
  const fields = deps.singleMeta.fields;
  const executor = tx.getDrizzle();
  const componentFields = service
    ? await resolveComponentFieldMap(fields, slug =>
        service.getComponentFields(slug, executor)
      )
    : new Map<string, FieldConfig[]>();
  return tagComponentTypes(
    await readComponentSubtrees({
      fieldGroupDataService: service,
      tx,
      entryId,
      parentTable: deps.singleMeta.tableName,
      fieldConfigs: fields,
      locale,
      reason: "shared-structure-live-read",
      logContext: { single: deps.singleMeta.slug },
    }),
    fields,
    slug => componentFields.get(slug)
  );
}

/** The Single's live document as a version holds it, and how another copy is compared with it. */
export interface LiveSharedSingle extends SharedComparison {
  live: Record<string, unknown>;
  /**
   * A document as a version records it: each field group tagged with its type, one held in a group
   * or a repeater too, whose value is on the Single's own row. What `live` went through, and so what
   * a copy compared with it goes through.
   */
  asRecorded: (document: Record<string, unknown>) => Record<string, unknown>;
}

/**
 * Read the Single's live document under the row lock the caller holds.
 *
 * @param deserialize Puts the main row in read shape, as the Single's query
 *   service does for every read.
 * @param translated The fields its translations table holds.
 */
export async function liveSharedSingle(
  tx: TransactionContext,
  deps: {
    fieldGroupDataService?: FieldGroupDataService;
    deserialize: (row: Record<string, unknown>) => Record<string, unknown>;
    /** The database's, which decides how an earlier save left a list of values in it. */
    dialect: SupportedDialect;
  },
  args: {
    singleMeta: DynamicSingleRecord;
    entryId: string;
    locale: string | null;
    translated: ReadonlySet<string>;
  }
): Promise<LiveSharedSingle> {
  const { singleMeta, entryId } = args;
  const fields = singleMeta.fields;
  const service = deps.fieldGroupDataService;
  const executor = tx.getDrizzle();
  const row = await tx.selectOne<Record<string, unknown>>(
    singleMeta.tableName,
    { where: { and: [{ column: "id", op: "=", value: entryId }] } }
  );
  const componentFields = service
    ? await resolveComponentFieldMap(fields, slug =>
        service.getComponentFields(slug, executor)
      )
    : new Map<string, FieldConfig[]>();
  const asRecorded = (document: Record<string, unknown>) =>
    tagNestedComponentTypes(document, fields, slug =>
      componentFields.get(slug)
    ) as Record<string, unknown>;
  const live = asRecorded({
    ...deps.deserialize(convertTimestampsToCamelCase({ ...(row ?? {}) })),
    // Components live in tables of their own.
    ...(await readComponentSubtrees({
      fieldGroupDataService: service,
      tx,
      entryId,
      parentTable: singleMeta.tableName,
      fieldConfigs: fields,
      locale: args.locale ?? undefined,
      reason: "shared-publish-base-component-read",
      logContext: { single: singleMeta.slug },
    })),
  });
  return {
    live,
    asRecorded,
    ...(await sharedComparison({
      fields,
      translated: args.translated,
      document: live,
      componentFields,
      dialect: deps.dialect,
      isComponentLocalized: slug =>
        service
          ? service.isComponentLocalized(slug, executor)
          : Promise.resolve(false),
    })),
  };
}

/**
 * A document's shared fields as the comparison judges them: their names, the
 * view some are compared through, and those no take of the live values copies.
 */
export interface SharedComparison {
  shared: string[];
  views: SharedViews;
  byHand: ReadonlySet<string>;
}

/**
 * Which of a localized document's fields every language shares, and how each
 * is compared.
 *
 * - A translated field belongs to its language.
 * - A component kept per language belongs to its language too, except for its
 *   instances (how many, of which type, in which order) and the sub-fields it
 *   marks shared, which every language shares: the field is compared through
 *   those alone, and left for the editor to copy by hand, since a take cannot
 *   match its instances to the change's safely.
 * - A junction's ids are compared as a set: a junction keeps no order.
 *
 * Whether a component is translated is asked once per distinct component the
 * fields reference, however many fields reference it.
 *
 * @param componentFields Each referenced component's fields, by slug.
 * @param unordered The fields kept in a junction.
 */
export async function sharedComparison(args: {
  fields: readonly FieldConfig[];
  translated: ReadonlySet<string>;
  document: Record<string, unknown>;
  componentFields: ReadonlyMap<string, FieldConfig[]>;
  dialect: SupportedDialect;
  isComponentLocalized: (slug: string) => Promise<boolean>;
  unordered?: readonly string[];
}): Promise<SharedComparison> {
  // The fields stored at the document's own level, those laid out in a group with no name among
  // them: each is a value of the document as a top-level field is.
  const fields = addressableFields(args.fields) as unknown as FieldConfig[];
  const asked = new Map<string, Promise<boolean>>();
  const isLocalized = (slug: string): Promise<boolean> => {
    let answer = asked.get(slug);
    if (!answer) {
      answer = args.isComponentLocalized(slug);
      asked.set(slug, answer);
    }
    return answer;
  };
  // The components placed directly in each, whose values are rows of their own.
  const fieldsOf = (slug: string) =>
    Promise.resolve(args.componentFields.get(slug) ?? null);
  const perLanguage = await perLanguageFieldNames(
    fields,
    args.translated,
    isLocalized,
    fieldsOf
  );
  const views = new Map<string, (value: unknown) => unknown>();
  const byHand = new Set<string>();
  const excluded = new Set(args.translated);
  for (const field of fields) {
    if (!field.name || args.translated.has(field.name)) continue;
    if (!isFieldGroupField(field)) continue;
    if (!perLanguage.has(field.name)) {
      // Compared whole: one instance is the same given in a list or by itself.
      if (!field.repeatable) views.set(field.name, instanceHeld);
      continue;
    }
    // Compared even with no shared sub-fields: its instances are shared, and
    // a publish writes the change's set of them over everyone's.
    views.set(
      field.name,
      await componentView(field, {
        componentFields: args.componentFields,
        isLocalized,
        fieldsOf,
        open: new Set(),
      })
    );
    byHand.add(field.name);
  }
  for (const name of args.unordered ?? []) views.set(name, asIdSet);
  return {
    shared: sharedFieldNames(fields, excluded, args.document),
    // The same decimal written another way is the same shared value, and so is a checkbox kept
    // as 1 or 0 where another copy keeps it as true or false.
    views: withCheckboxesByValue(
      withDecimalsByValue(views, fields, args.componentFields, args.dialect),
      fields
    ),
    byHand,
  };
}

/**
 * The views a document's shared fields are compared through, with each top-level checkbox read as
 * the yes or no it stands for: a store or a snapshot may keep it as 1 or 0, another copy as true or
 * false, and the two are the same value.
 */
function withCheckboxesByValue(
  views: SharedViews,
  fields: readonly FieldConfig[]
): SharedViews {
  const all = new Map(views);
  const asBoolean = (value: unknown): unknown =>
    value === 1 || value === "1"
      ? true
      : value === 0 || value === "0"
        ? false
        : value;
  for (const field of fields) {
    if (!field.name || field.type !== "checkbox") continue;
    const then = views.get(field.name);
    all.set(field.name, then ? value => then(asBoolean(value)) : asBoolean);
  }
  return all;
}

/**
 * A component's fields whose values its instance holds: those at the top of its fields, and those
 * in a group with no name, which only lays them out where it sits.
 */
function storedOnInstance(fields: readonly FieldConfig[]): FieldConfig[] {
  return addressableFields(fields, {
    descendInto: storedAtThisLevel,
  }) as FieldConfig[];
}

/** What projecting a component value to its shared parts reads. */
interface SharedProjection {
  componentFields: ReadonlyMap<string, FieldConfig[]>;
  isLocalized: (slug: string) => Promise<boolean>;
  fieldsOf: (slug: string) => Promise<readonly FieldConfig[] | null>;
  /** The component types being projected on this path, so one that holds itself ends it. */
  open: ReadonlySet<string>;
}

/**
 * A component value as its shared parts, instance by instance: each instance's type, in order, and
 * its shared sub-fields. Not its row id, which a publish rewrites. A field that holds one instance
 * is compared by that one, whether it is given in a list, as a read gives it, or by itself.
 *
 * A sub-field is shared when the component is kept whole, or when a translated component marks it
 * shared. A component placed directly in it that holds values per language is a sub-field of the
 * same kind as the field itself: compared through its own shared parts, the same way, rather than
 * whole, since what it holds in one language is not another's to compare.
 */
async function componentView(
  field: FieldGroupFieldConfig,
  projection: SharedProjection
): Promise<(value: unknown) => unknown> {
  const slugs = fieldGroupSlugList(field);
  const kept = new Map<
    string,
    Map<string, ((value: unknown) => unknown) | null>
  >();
  for (const slug of slugs) {
    const shared = await sharedSubFields(slug, projection);
    if (shared.size > 0) kept.set(slug, shared);
  }
  const instance = (value: unknown): unknown => {
    if (!value || typeof value !== "object") return value ?? null;
    const row = value as Record<string, unknown>;
    // Whichever spelling the row stores its type under.
    const type = readFieldGroupType(row) ?? slugs[0];
    const subs = type ? kept.get(type) : undefined;
    return {
      type: type ?? null,
      shared: Object.fromEntries(
        Object.entries(row).flatMap(([key, sub]) => {
          if (subs?.has(key) !== true) return [];
          const view = subs.get(key);
          return [[key, view ? view(sub) : sub]];
        })
      ),
    };
  };
  return value => {
    const held = field.repeatable ? value : instanceHeld(value);
    return Array.isArray(held) ? held.map(instance) : instance(held);
  };
}

/**
 * One component type's shared sub-fields, each with the view it is compared through: none for one
 * compared whole, the shared-parts view of a component placed in it that holds values per language,
 * and the structure alone of a group or a repeater with text inside it. Empty when none.
 */
async function sharedSubFields(
  slug: string,
  projection: SharedProjection
): Promise<Map<string, ((value: unknown) => unknown) | null>> {
  const shared = new Map<string, ((value: unknown) => unknown) | null>();
  const translated = await projection.isLocalized(slug);
  const open = new Set([...projection.open, slug]);
  const own = projection.componentFields.get(slug) ?? [];
  // Translated whole as the component's translations table keeps them (`translatedAsStored`): a
  // sub-field laid out in a group with no name is stored on the instance's shared row.
  const translatedWhole = translated
    ? translatedAsStored(translationColumnsOf(own), own).whole
    : new Set<string>();
  for (const sub of storedOnInstance(own)) {
    const name = sub.name;
    if (!name) continue;
    if (translatedWhole.has(name)) continue;
    const perLanguage =
      isFieldGroupField(sub) &&
      !fieldGroupSlugList(sub).some(inner => open.has(inner)) &&
      (
        await perLanguageFieldNames(
          [sub],
          new Set(),
          projection.isLocalized,
          projection.fieldsOf
        )
      ).has(name);
    shared.set(
      name,
      perLanguage
        ? await componentView(sub, { ...projection, open })
        : sharedPartView(sub, translated, projection.componentFields)
    );
  }
  return shared;
}

/**
 * The view a shared sub-field that holds no instances per language is compared through, or `null`
 * for one compared as it is. Text inside a group or a repeater of a translated component belongs
 * to a language, so one language's copy never differs by it: its rows and shared values alone are
 * compared, as the shared part of a change holds them.
 */
function sharedPartView(
  field: FieldConfig,
  translated: boolean,
  componentFields: ReadonlyMap<string, FieldConfig[]>
): ((value: unknown) => unknown) | null {
  if (isFieldGroupField(field)) return field.repeatable ? null : instanceHeld;
  if (!translated) return null;
  const shape = sharedStructureShape(field, slug => componentFields.get(slug));
  return shape && (value => splitSharedStructure(value, shape).structure);
}

// Which fields hold values per language is one question with one answer, and
// the collection paths ask it as well, so it is kept beside the rest of the
// language code. Re-exported here, where this reader first held it.
export { perLanguageFieldNames };
