/**
 * Whether a site has every collection, Single, field group and field that a
 * copy's content needs, checked before the copy writes anything.
 *
 * Schema never moves through a copy. It reaches a site through git and the
 * deploy's `migrate`, so a copy whose content holds a field the target lacks
 * cannot be written there without losing that field's values, and the
 * answer is to deploy the schema first, not to make the field from the copy.
 * The archive describes the schema its content was written with (its schema
 * part); this compares that description with the target's own, described the
 * same way (`schemaPart`), and names each thing the target lacks.
 *
 * Only what the copy carries counts: a collection or Single with content in
 * the archive, and the field groups their fields use. A field the target has
 * and the copy lacks is not a gap: the copy simply has no value for it. A
 * field both have under another type is one, since its values would not fit,
 * as is one holding a single value on one side and a list on the other, and
 * so is a field of field groups whose target takes fewer groups than the
 * copy's, since the target drops an instance of a group its field does not
 * take, and so is a field the copy keeps in each language and the target
 * keeps once, since the target would keep one language's value of it, and
 * a field the copy stores that the target declares virtual, which stores
 * nothing.
 *
 * Pure: it reads the two descriptions and writes nothing, so an import that
 * calls it first refuses before any write. An archive carrying content its
 * own schema part does not describe is refused as damaged.
 *
 * @module domains/environments/moves/schema-fit
 * @experimental
 */

import type { z } from "zod";

import type { FieldConfig } from "../../../collections/fields/types";
import { isVirtualField } from "../../../collections/fields/virtual";
import { NextlyError } from "../../../errors/nextly-error";
import { STORAGE_FORMAT } from "../../../schemas/storage-format";
import type { ArchiveManifest } from "../../data/archive/schemas/manifest";
import type { schemaPartSchema } from "../../data/archive/schemas/parts";
import { linkTargets } from "../../data/references/content-references";
import {
  fieldGroupSlugList,
  isFieldGroupFieldType,
} from "../../field-groups/storage/field-group-field-type";
import { isFieldLocalized } from "../../i18n/classify-fields";
import { storesPerLanguage } from "../../i18n/per-language-storage";
import {
  sharedStructureShape,
  type SharedStructureShape,
  type StructuredField,
} from "../../i18n/shared-structure";
import { relationHoldsReferenceList } from "../../schema/field-rules";
import {
  fieldsStoredOnRow,
  numberFieldStoresFractions,
  relationStorageShape,
} from "../../schema/services/field-column-descriptor";

/** A schema as an archive's schema part describes it. */
export type DescribedSchema = z.infer<typeof schemaPartSchema>;

/** One collection, Single or field group, as described. */
type DescribedEntity = DescribedSchema["collections"][number];

/** What kind of thing a gap is in. */
export type SchemaGapKind = "collection" | "single" | "field group";

/** One thing the copy's content needs that the target does not have. */
export interface SchemaGap {
  readonly kind: SchemaGapKind;
  readonly slug: string;
  /**
   * The field, by its name after the names of the groups and repeaters it
   * sits in (`hero.subtitle`); absent when the target lacks the whole
   * collection, Single or field group.
   */
  readonly field?: string;
  /** For a field both have under another type: the copy's and the target's. */
  readonly types?: { readonly copy: string; readonly target: string };
  /**
   * For a field of field groups both have: the field groups the copy's takes
   * and the target's does not, whose instances the target would drop.
   */
  readonly fieldGroups?: readonly string[];
  /**
   * For a relationship or upload both have: the collections the copy's
   * points at and the target's does not, whose references the target
   * cannot hold.
   */
  readonly collections?: readonly string[];
  /**
   * For a field both have holding one value on one side and many on the
   * other (`hasMany`, a repeatable field group): each side's. A value of one
   * shape cannot be written as the other.
   */
  readonly cardinality?: {
    readonly copy: Cardinality;
    readonly target: Cardinality;
  };
  /**
   * For a field the copy keeps a value of in each language and the target
   * keeps one value of for them all: the target would keep one language's.
   */
  readonly languages?: {
    readonly copy: LanguageLayout;
    readonly target: LanguageLayout;
  };
  /**
   * For a field the copy stores and the target declares virtual: the target
   * stores nothing of it, so it would drop every value the copy holds.
   */
  readonly virtual?: true;
}

/** Whether a field holds one value or a list of them. */
export type Cardinality = "one" | "many";

/** Whether a field keeps a value in each language or one for them all. */
export type LanguageLayout = "each language" | "one value";

/** The collections and Singles a copy carries content for. */
export interface CarriedEntities {
  readonly collections: readonly string[];
  readonly singles: readonly string[];
}

/**
 * The collections and Singles an archive carries content for: those with
 * entries, a saved Single, or version history in it.
 *
 * @experimental
 */
export function carriedEntities(manifest: ArchiveManifest): CarriedEntities {
  const collections = new Set<string>();
  const singles = new Set<string>();
  for (const part of manifest.parts) {
    if (part.kind === "content") collections.add(part.collection);
    if (part.kind === "single") singles.add(part.single);
    if (part.kind === "versions") {
      (part.scope === "collection" ? collections : singles).add(part.of);
    }
  }
  return { collections: [...collections].sort(), singles: [...singles].sort() };
}

/** A field definition as JSON, read for the parts this check needs. */
interface FieldShape {
  readonly name?: string;
  readonly type: string;
  readonly fields: readonly unknown[];
  /** The field groups a field-group field holds instances of. */
  readonly fieldGroups: readonly string[];
  /** Whether it holds a list: `hasMany`, or a repeatable field group. */
  readonly cardinality: Cardinality;
  /** A number field whose storage holds fractions (a decimal, a float). */
  readonly fractions: boolean;
  /** How a relationship's or upload's column stores it; else `undefined`. */
  readonly relation: RelationShape | undefined;
  /** The collections a relationship or upload points at. */
  readonly relationTo: readonly string[];
  /** Whether it stores nothing (`isVirtualField`, either spelling). */
  readonly virtual: boolean;
  /** Whether its entity keeps its value in each language. */
  readonly perLanguage: boolean;
  /** For a group or repeater, what its entity keeps per language inside it. */
  readonly inside: SharedStructureShape | undefined;
}

/**
 * What one level of an entity keeps in each language: the fields there
 * whose value it keeps per language, and what each group or repeater there
 * keeps per language inside it.
 */
interface LevelLanguages {
  readonly texts: ReadonlySet<string>;
  readonly inside: ReadonlyMap<string, SharedStructureShape>;
}

/** A level's fields, and what its entity keeps per language there. */
interface Level {
  readonly fields: readonly unknown[];
  readonly languages: LevelLanguages;
}

/** How a relation column stores its value, as the column descriptor says. */
type RelationShape = NonNullable<ReturnType<typeof relationStorageShape>>;

/** Each relation shape in words, for a refusal. */
const RELATION_SHAPES: Readonly<Record<RelationShape, string>> = {
  one: "relation holding one id",
  list: "relation holding a list of ids",
  targets: "relation holding a reference to one of several collections",
  targetList: "relation holding a list of references to several collections",
};

/** Whether a field definition is a relationship or an upload. */
function isRelation(value: Record<string, unknown>): boolean {
  return value.type === "relationship" || value.type === "upload";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether a value is a field definition as the schema registry stores one,
 * which the schema part holds as stored: an object naming its type, read by
 * the field readers the rest of the site reads its definitions with.
 */
function isFieldDefinition(value: unknown): value is FieldConfig {
  return isRecord(value) && typeof value.type === "string";
}

/**
 * The collections a relationship or upload points at, read by the one
 * policy every reader of a field's targets shares (`linkTargets`); none for
 * any other field.
 */
function targetsOf(value: Record<string, unknown>): string[] {
  return isRelation(value) && isFieldDefinition(value)
    ? linkTargets(value)
    : [];
}

/** A field definition as JSON, read for what the translation rules read. */
function structuredOf(
  value: Record<string, unknown> & { readonly type: string }
): StructuredField {
  return {
    type: value.type,
    ...(typeof value.name === "string" ? { name: value.name } : {}),
    ...(typeof value.localized === "boolean"
      ? { localized: value.localized }
      : {}),
    ...(typeof value.virtual === "boolean" ? { virtual: value.virtual } : {}),
    options: value.options,
    ...(Array.isArray(value.fields)
      ? {
          fields: value.fields.flatMap(child =>
            isRecord(child) && typeof child.type === "string"
              ? [structuredOf({ ...child, type: child.type })]
              : []
          ),
        }
      : {}),
  };
}

/**
 * What an entity keeps in each language at its top level, as its storage
 * decides it (`storesPerLanguage`): each field the classifier translates
 * (`isFieldLocalized`), and what each group or repeater keeps per language
 * inside it (`sharedStructureShape`), the rules its tables and its reads of
 * every language are built by. Nothing where it keeps nothing per language.
 */
function entityLanguages(entity: DescribedEntity): LevelLanguages {
  const texts = new Set<string>();
  const inside = new Map<string, SharedStructureShape>();
  if (!storesPerLanguage(entity)) return { texts, inside };
  for (const field of fieldsStoredOnRow(entity.fields)) {
    if (!isRecord(field) || typeof field.type !== "string") continue;
    const { name } = field;
    if (typeof name !== "string" || name === "") continue;
    const structured = structuredOf({ ...field, type: field.type });
    if (isFieldLocalized({ ...structured, name }, true)) texts.add(name);
    const shape = sharedStructureShape(structured);
    if (shape !== null) inside.set(name, shape);
  }
  return { texts, inside };
}

/** What a group or repeater keeps per language at its own level. */
function containerLanguages(
  shape: SharedStructureShape | undefined
): LevelLanguages {
  return {
    texts: new Set(shape?.texts ?? []),
    inside: new Map(Object.entries(shape?.inner ?? {})),
  };
}

/**
 * The parts of a field definition this check reads, or `undefined` for a
 * value that is not one. A field of field groups is read by the one resolver
 * every stored spelling goes through (`component`, `components`,
 * `fieldGroup`, `fieldGroups`, `componentSlug`), and its type under any
 * spelling is the one type.
 */
function shapeOf(
  value: unknown,
  inFieldGroup: boolean
): Omit<FieldShape, "perLanguage" | "inside"> | undefined {
  if (!isRecord(value) || typeof value.type !== "string") return undefined;
  const relation = isRelation(value);
  const ofFieldGroups = isFieldGroupFieldType(value.type);
  return {
    ...(typeof value.name === "string" && value.name !== ""
      ? { name: value.name }
      : {}),
    type: ofFieldGroups ? STORAGE_FORMAT.fieldType : value.type,
    fields: Array.isArray(value.fields) ? value.fields : [],
    fieldGroups: ofFieldGroups ? fieldGroupSlugList(value) : [],
    // A relation's by the one list rule (a many-to-many among it); any other
    // field's by `hasMany`, or a repeatable field group.
    cardinality: (
      relation
        ? relationHoldsReferenceList(value)
        : value.hasMany === true || value.repeatable === true
    )
      ? "many"
      : "one",
    // Each answered where the column and the walker answer it, from the same
    // declaration, so this check and the stored values cannot disagree: a
    // field group's relation is read as the row-backed column it is.
    fractions: value.type === "number" && numberFieldStoresFractions(value),
    relation: relationStorageShape(value, inFieldGroup),
    relationTo: targetsOf(value),
    virtual: isVirtualField(value),
  };
}

/**
 * Every named field at one level, by name: the fields stored on that level's
 * row, read by the walk the columns and the stored-reference rewrite read
 * (`fieldsStoredOnRow`), so a container that only lays fields out is read
 * the same way here as where the values are stored.
 */
function namedFields(
  level: Level,
  inFieldGroup: boolean
): Map<string, FieldShape> {
  const out = new Map<string, FieldShape>();
  for (const each of fieldsStoredOnRow(level.fields)) {
    const shape = shapeOf(each, inFieldGroup);
    if (shape?.name === undefined) continue;
    // What its entity keeps per language, read for the level as a whole.
    out.set(shape.name, {
      ...shape,
      perLanguage: level.languages.texts.has(shape.name),
      inside: level.languages.inside.get(shape.name),
    });
  }
  return out;
}

/** What one comparison collects, and the field groups still to compare. */
interface Comparison {
  readonly gaps: SchemaGap[];
  readonly fieldGroupsUsed: Set<string>;
}

/**
 * What makes a field the target has unable to take the copy's values, or
 * `undefined` when it can: no storage for them (a virtual field), another
 * type, a decimal into a whole number, one value against a list,
 * collections or field groups the target's field does not take, or a value
 * in each language the target keeps once.
 */
function fieldMismatch(
  field: FieldShape,
  own: FieldShape
): Omit<SchemaGap, "kind" | "slug" | "field"> | undefined {
  // A virtual field stores nothing, so the target keeps no value of one the
  // copy stores; a virtual one in the copy holds none to keep.
  if (own.virtual && !field.virtual) return { virtual: true };
  if (own.type !== field.type) {
    return { types: { copy: field.type, target: own.type } };
  }
  // Fractions a whole-number field refuses; a whole number fits a field that
  // holds fractions, so only that way round is a gap.
  if (field.fractions && !own.fractions) {
    return { types: { copy: "fractional number", target: "whole number" } };
  }
  if (own.cardinality !== field.cardinality) {
    return {
      cardinality: { copy: field.cardinality, target: own.cardinality },
    };
  }
  // A reference naming its collection cannot be made from a bare id, nor
  // turned back into one, so a relation stored another way is a gap.
  if (field.relation !== undefined && field.relation !== own.relation) {
    return {
      types: {
        copy: RELATION_SHAPES[field.relation],
        target:
          own.relation === undefined ? own.type : RELATION_SHAPES[own.relation],
      },
    };
  }
  return reachMismatch(field, own);
}

/**
 * What the copy's values reach that the target's field does not keep: the
 * collections it points at, the field groups it holds, or the languages it
 * keeps a value in; `undefined` when the target keeps them all.
 */
function reachMismatch(
  field: FieldShape,
  own: FieldShape
): Omit<SchemaGap, "kind" | "slug" | "field"> | undefined {
  const pointedAt = new Set(own.relationTo);
  const elsewhere = field.relationTo.filter(slug => !pointedAt.has(slug));
  if (elsewhere.length > 0) return { collections: elsewhere };
  // A field of field groups takes instances of the groups it names alone,
  // and the target drops one of a group its own field does not name.
  const taken = new Set(own.fieldGroups);
  const refused = field.fieldGroups.filter(slug => !taken.has(slug));
  if (refused.length > 0) return { fieldGroups: refused };
  // A value kept once fits where each language keeps one, the copy's going
  // to the language it is read in; each language's kept once would leave
  // one, so only that way round is a gap.
  return field.perLanguage && !own.perLanguage
    ? { languages: { copy: "each language", target: "one value" } }
    : undefined;
}

/** Compare the copy's fields with the target's at one level, and below it. */
function compareFields(
  where: { readonly kind: SchemaGapKind; readonly slug: string },
  copy: Level,
  target: Level,
  prefix: string,
  into: Comparison
): void {
  // A field group's fields are stored on its own rows, where a relation's
  // column has a shape of its own (`relationStorageShape`).
  const inFieldGroup = where.kind === "field group";
  const here = namedFields(target, inFieldGroup);
  for (const [name, field] of namedFields(copy, inFieldGroup)) {
    const path = prefix === "" ? name : `${prefix}.${name}`;
    for (const slug of field.fieldGroups) into.fieldGroupsUsed.add(slug);
    const own = here.get(name);
    if (own === undefined) {
      into.gaps.push({ ...where, field: path });
      continue;
    }
    const mismatch = fieldMismatch(field, own);
    if (mismatch !== undefined) {
      into.gaps.push({ ...where, field: path, ...mismatch });
      continue;
    }
    // Inside a group or repeater, each side keeps per language what its
    // entity keeps there (`sharedStructureShape`), level by level.
    compareFields(
      where,
      { fields: field.fields, languages: containerLanguages(field.inside) },
      { fields: own.fields, languages: containerLanguages(own.inside) },
      path,
      into
    );
  }
}

/** Compare one carried entity, or name it as missing. */
function compareEntity(
  kind: SchemaGapKind,
  slug: string,
  copy: ReadonlyMap<string, DescribedEntity>,
  target: ReadonlyMap<string, DescribedEntity>,
  into: Comparison
): void {
  const described = copy.get(slug);
  if (described === undefined) {
    // Content the archive's own schema does not describe cannot be checked
    // against the target, so the file is refused rather than trusted: the
    // reader checks each part against the manifest, not one part against
    // another. The file's names go to the log, never into the message.
    throw NextlyError.invalidInput({
      message:
        "This archive is damaged: it holds content its schema doesn't describe.",
      logContext: { kind, slug },
    });
  }
  const own = target.get(slug);
  if (own === undefined) {
    into.gaps.push({ kind, slug });
    return;
  }
  compareFields(
    { kind, slug },
    { fields: described.fields, languages: entityLanguages(described) },
    { fields: own.fields, languages: entityLanguages(own) },
    "",
    into
  );
}

function bySlug(
  entities: readonly DescribedEntity[]
): Map<string, DescribedEntity> {
  return new Map(entities.map(entity => [entity.slug, entity]));
}

/**
 * Everything the copy's content needs that the target lacks, in the order
 * the copy carries it: collections, then Singles, then the field groups
 * their fields use, each field group once, however deep.
 *
 * @experimental
 */
export function schemaGaps(args: {
  /** The archive's schema part. */
  readonly copy: DescribedSchema;
  /** The target's schema, described as the archive describes one. */
  readonly target: DescribedSchema;
  readonly carried: CarriedEntities;
}): SchemaGap[] {
  const into: Comparison = { gaps: [], fieldGroupsUsed: new Set() };
  const { copy, target, carried } = args;
  const copyCollections = bySlug(copy.collections);
  const targetCollections = bySlug(target.collections);
  for (const slug of carried.collections) {
    compareEntity("collection", slug, copyCollections, targetCollections, into);
  }
  const copySingles = bySlug(copy.singles);
  const targetSingles = bySlug(target.singles);
  for (const slug of carried.singles) {
    compareEntity("single", slug, copySingles, targetSingles, into);
  }
  // A field group may use another, so the set grows while it is read; each
  // is compared once, which also ends a field group that uses itself.
  const copyGroups = bySlug(copy.fieldGroups);
  const targetGroups = bySlug(target.fieldGroups);
  const compared = new Set<string>();
  for (const slug of into.fieldGroupsUsed) {
    if (compared.has(slug)) continue;
    compared.add(slug);
    compareEntity("field group", slug, copyGroups, targetGroups, into);
  }
  return into.gaps;
}

/** How one gap reads in words, its names quoted as the file spells them. */
function describeGap(gap: SchemaGap): string {
  const owner = `the ${gap.kind} ${JSON.stringify(gap.slug)}`;
  if (gap.field === undefined) return owner;
  const field = `the field ${JSON.stringify(gap.field)} of ${owner}`;
  if (gap.types !== undefined) {
    return `${field}, a ${gap.types.target} here and a ${gap.types.copy} in the copy`;
  }
  if (gap.cardinality !== undefined) {
    const { copy, target } = gap.cardinality;
    return `${field}, which holds ${target} value${target === "many" ? "s" : ""} here and ${copy} in the copy`;
  }
  if (gap.collections !== undefined) {
    const names = gap.collections.map(slug => JSON.stringify(slug)).join(", ");
    const what = gap.collections.length > 1 ? "collections" : "collection";
    return `${field}, which doesn't point at the ${what} ${names} here`;
  }
  if (gap.fieldGroups !== undefined) {
    const names = gap.fieldGroups.map(slug => JSON.stringify(slug)).join(", ");
    const groups = gap.fieldGroups.length > 1 ? "field groups" : "field group";
    return `${field}, which doesn't take the ${groups} ${names} here`;
  }
  if (gap.languages !== undefined) {
    return `${field}, which keeps one value for every language here and a value per language in the copy`;
  }
  if (gap.virtual === true) {
    return `${field}, which stores nothing here and holds values in the copy`;
  }
  return field;
}

/** How many gaps the refusal names before it counts the rest. */
const NAMED_GAPS = 10;

/**
 * Refuse a copy whose content needs a collection, Single, field group or
 * field the target lacks, naming each, before anything is written.
 *
 * @experimental
 */
export function assertSchemaFits(args: Parameters<typeof schemaGaps>[0]): void {
  const gaps = schemaGaps(args);
  if (gaps.length === 0) return;
  const named = gaps.slice(0, NAMED_GAPS).map(describeGap);
  const more = gaps.length - named.length;
  const list =
    more > 0 ? `${named.join("; ")}; and ${more} more` : named.join("; ");
  throw NextlyError.conflict({
    reason: "state",
    message: `This site's schema doesn't have what the copied content needs: ${list}. Schema never moves with a copy, so deploy the schema first, then copy again.`,
    logContext: { gaps },
  });
}
