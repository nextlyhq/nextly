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
 * field both have under another type is one, since its values would not fit.
 *
 * Pure: it reads the two descriptions and writes nothing, so an import that
 * calls it first refuses before any write.
 *
 * @module domains/environments/moves/schema-fit
 * @experimental
 */

import type { z } from "zod";

import { NextlyError } from "../../../errors/nextly-error";
import type { ArchiveManifest } from "../../data/archive/schemas/manifest";
import type { schemaPartSchema } from "../../data/archive/schemas/parts";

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
}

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
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The parts of a field definition this check reads, or `undefined` for a
 * value that is not one. `component` and `fieldGroup` are one type under its
 * older and newer spelling.
 */
function shapeOf(value: unknown): FieldShape | undefined {
  if (!isRecord(value) || typeof value.type !== "string") return undefined;
  const fieldGroups = [
    ...(typeof value.component === "string" ? [value.component] : []),
    ...(Array.isArray(value.components)
      ? value.components.filter(
          (each): each is string => typeof each === "string"
        )
      : []),
  ];
  return {
    ...(typeof value.name === "string" && value.name !== ""
      ? { name: value.name }
      : {}),
    type: value.type === "fieldGroup" ? "component" : value.type,
    fields: Array.isArray(value.fields) ? value.fields : [],
    fieldGroups,
  };
}

/**
 * Every named field at one level, by name, with a nameless group's fields
 * read at the level that holds it, as the group stores them on its row.
 */
function namedFields(fields: readonly unknown[]): Map<string, FieldShape> {
  const out = new Map<string, FieldShape>();
  for (const each of fields) {
    const shape = shapeOf(each);
    if (shape === undefined) continue;
    if (shape.name === undefined) {
      if (shape.type === "group") {
        for (const [name, inner] of namedFields(shape.fields)) {
          out.set(name, inner);
        }
      }
      continue;
    }
    out.set(shape.name, shape);
  }
  return out;
}

/** What one comparison collects, and the field groups still to compare. */
interface Comparison {
  readonly gaps: SchemaGap[];
  readonly fieldGroupsUsed: Set<string>;
}

/** Compare the copy's fields with the target's at one level, and below it. */
function compareFields(
  where: { readonly kind: SchemaGapKind; readonly slug: string },
  copy: readonly unknown[],
  target: readonly unknown[],
  prefix: string,
  into: Comparison
): void {
  const here = namedFields(target);
  for (const [name, field] of namedFields(copy)) {
    const path = prefix === "" ? name : `${prefix}.${name}`;
    for (const slug of field.fieldGroups) into.fieldGroupsUsed.add(slug);
    const own = here.get(name);
    if (own === undefined) {
      into.gaps.push({ ...where, field: path });
      continue;
    }
    if (own.type !== field.type) {
      into.gaps.push({
        ...where,
        field: path,
        types: { copy: field.type, target: own.type },
      });
      continue;
    }
    compareFields(where, field.fields, own.fields, path, into);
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
  // An entity the archive carries content for but does not describe is the
  // archive's fault, not the target's: the reader refuses a damaged file
  // before this runs, so only its own description is compared.
  if (described === undefined) return;
  const own = target.get(slug);
  if (own === undefined) {
    into.gaps.push({ kind, slug });
    return;
  }
  compareFields({ kind, slug }, described.fields, own.fields, "", into);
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
  return gap.types === undefined
    ? field
    : `${field}, a ${gap.types.target} here and a ${gap.types.copy} in the copy`;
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
