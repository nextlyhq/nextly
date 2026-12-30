/**
 * Whether the project's code describes the content a database holds, asked
 * before the record of where media is used is rebuilt.
 *
 * The rebuild reads each document by the definitions the database stores, and
 * asks the project's code which media a `json` value names. Run from other
 * code than the site's, it could leave uses out, and media still in use would
 * read as unused. So the two are compared by field:
 *
 * - a type the code declares and the database does not hold;
 * - a field only one of them has, or one the two describe differently.
 *
 * Only what decides where a field's values are stored and which media they
 * hold counts (`shapeOf`), so a label, a length or a validation changed since
 * the last migration never stops a site's own code. Nor does the order of
 * fields. What the database does not store can't be compared: whether a `json`
 * field names its media (`mediaReferences`), which is told instead
 * (`silentJsonFields`). A type made in
 * the Schema Builder is nobody's code. A type from code that this code does
 * not declare is named apart (`notInCode`): a site keeps the stored definition
 * of a type its code has removed, so it says nothing by itself. Its `json`
 * fields are named with it, since only code says which media they name.
 *
 * @module domains/media/usage/code-and-database
 */
import type { FieldConfig } from "../../../collections/fields/types";
import type { FieldDefinition } from "../../../schemas/dynamic-collections";
import { extractFieldGroupReferences } from "../../field-groups/storage/field-group-field-type";
import { fieldGroupPlacements } from "../../field-groups/storage/field-group-placements";
import {
  classifyFieldKind,
  fieldsStoredOnRow,
  isTextStorageKind,
} from "../../schema/services/field-column-descriptor";

/** The kinds of type the comparison reads. */
export type DefinitionKind = "collection" | "single" | "field group";

/** A type as the code declares it, in the form the registry stores. */
export interface DeclaredDefinition {
  kind: DefinitionKind;
  slug: string;
  fields: readonly FieldConfig[];
}

/** A type as the database stores it. */
export interface StoredDefinition extends DeclaredDefinition {
  /** Whether it is the Schema Builder's: made there, or handed over to it. */
  builder: boolean;
}

/** A type the code and the database describe differently. */
export interface DefinitionDifference {
  kind: DefinitionKind;
  slug: string;
  /** Whether the database holds the type at all. */
  stored: boolean;
  onlyInCode: string[];
  onlyInDatabase: string[];
  changed: string[];
}

/** A type from code the database holds and this code does not declare. */
export interface UndeclaredDefinition {
  kind: DefinitionKind;
  slug: string;
  /** Its `json` fields a declaration in code could name media for. */
  jsonFields: string[];
}

/** What comparing the two found. */
export interface DefinitionComparison {
  differences: DefinitionDifference[];
  notInCode: UndeclaredDefinition[];
}

/**
 * The `json` fields of a collection or a Single whose media code may name
 * (`json-media-references`): those stored on its own row. A field group's are
 * never asked.
 */
function jsonFieldsOf({ kind, fields }: StoredDefinition): string[] {
  if (kind === "field group") return [];
  return fieldsStoredOnRow(fields).flatMap(field => {
    const { type, name } = field as { type?: unknown; name?: unknown };
    return type === "json" && typeof name === "string" ? [name] : [];
  });
}

/** What a field without a name is called: the group its fields sit in unnamed. */
const UNNAMED = "(a group without a name)";

/** What of a field decides where its values are stored and which media they hold. */
function shapeOf(field: FieldConfig): string {
  const { type, localized, hasMany, relationTo, options, fields } = field as {
    type?: unknown;
    localized?: unknown;
    hasMany?: unknown;
    relationTo?: unknown;
    options?: unknown;
    fields?: unknown;
  };
  const { target, relationType, junctionTable } = (options ?? {}) as Record<
    string,
    unknown
  >;
  // The one rule for a field's column, a `virtual` field's having none included.
  const column = classifyFieldKind(
    field as unknown as FieldDefinition,
    "codeFirst"
  );
  const { single, many } = extractFieldGroupReferences(field);
  return JSON.stringify([
    type,
    // How wide a text column is says nothing of what it holds.
    isTextStorageKind(column) ? "text" : column,
    // Left out and `false` are stored apart, and say the same.
    localized ?? false,
    hasMany ?? false,
    relationTo,
    target,
    relationType,
    junctionTable,
    single,
    many,
    Array.isArray(fields) ? [...shapesByName(fields)].sort() : undefined,
  ]);
}

/** The shape of each field by name; fields without a name are taken together. */
function shapesByName(fields: readonly FieldConfig[]): Map<string, string> {
  const byName = new Map<string, string[]>();
  for (const field of fields) {
    const name = (field as { name?: unknown }).name;
    const key = typeof name === "string" && name !== "" ? name : UNNAMED;
    byName.set(key, [...(byName.get(key) ?? []), shapeOf(field)]);
  }
  return new Map(
    [...byName].map(([name, shapes]) => [name, shapes.sort().join()])
  );
}

/**
 * The `json` fields of a type's own row that this code names no media for: a
 * rebuild finds only what they hold by its address. Told, never refused, since
 * the database does not store whether the deployed code names any.
 */
export function silentJsonFields(type: DeclaredDefinition): string[] {
  if (type.kind === "field group") return [];
  return fieldsStoredOnRow(type.fields).flatMap(field => {
    const {
      type: is,
      name,
      mediaReferences,
    } = field as {
      type?: unknown;
      name?: unknown;
      mediaReferences?: unknown;
    };
    return is === "json" &&
      typeof name === "string" &&
      typeof mediaReferences !== "function"
      ? [`${type.slug}.${name}`]
      : [];
  });
}

/** Compares every type the code declares with what the database stores of it. */
export function compareDefinitions(
  declared: readonly DeclaredDefinition[],
  stored: readonly StoredDefinition[]
): DefinitionComparison {
  const keyOf = (type: Pick<DeclaredDefinition, "kind" | "slug">) =>
    `${type.kind}\u0000${type.slug}`;
  const held = new Map(stored.map(type => [keyOf(type), type]));
  const differences: DefinitionDifference[] = [];
  for (const type of declared) {
    const row = held.get(keyOf(type));
    // Handed to the Schema Builder: its stored definition is the one in force.
    if (row?.builder === true) continue;
    const code = shapesByName(type.fields);
    const database = shapesByName(row?.fields ?? []);
    const onlyInCode = [...code.keys()].filter(name => !database.has(name));
    const onlyInDatabase = [...database.keys()].filter(name => !code.has(name));
    const changed = [...code].flatMap(([name, shape]) =>
      database.has(name) && database.get(name) !== shape ? [name] : []
    );
    if (
      row === undefined ||
      onlyInCode.length + onlyInDatabase.length + changed.length > 0
    ) {
      const { kind, slug } = type;
      const isStored = row !== undefined;
      differences.push({
        kind,
        slug,
        stored: isStored,
        onlyInCode,
        onlyInDatabase,
        changed,
      });
    }
  }
  const inCode = new Set(declared.map(keyOf));
  return {
    differences,
    notInCode: stored
      .filter(type => !type.builder && !inCode.has(keyOf(type)))
      .map(type => ({
        kind: type.kind,
        slug: type.slug,
        jsonFields: jsonFieldsOf(type),
      })),
  };
}

/**
 * The field groups the collections `slugs` hold, those inside a field group they hold included,
 * by the code's description and by the database's. Of a type handed over to the Schema Builder
 * only the stored description counts, the one in force. Each field group is followed once, so one
 * that holds itself ends the walk.
 */
export function fieldGroupsOfCollections(
  slugs: ReadonlySet<string>,
  declared: readonly DeclaredDefinition[],
  stored: readonly StoredDefinition[]
): Set<string> {
  const heldBy = (kind: DefinitionKind, slug: string): string[] => {
    const is = (type: DeclaredDefinition) =>
      type.kind === kind && type.slug === slug;
    const rows = stored.filter(is);
    const inForce = rows.some(row => row.builder)
      ? rows
      : [...rows, ...declared.filter(is)];
    return inForce.flatMap(({ fields }) =>
      fieldGroupPlacements(fields).flatMap(placement => placement.slugs)
    );
  };
  // A set visits what is added to it on the way, and holds each once.
  const reached = new Set(
    [...slugs].flatMap(slug => heldBy("collection", slug))
  );
  for (const group of reached) {
    for (const inner of heldBy("field group", group)) reached.add(inner);
  }
  return reached;
}

/** One difference in words: the type, then the fields that differ. */
export function differenceLine(difference: DefinitionDifference): string {
  const { kind, slug, stored } = difference;
  if (!stored) return `${kind} \`${slug}\`: only in the code`;
  const named = (label: string, names: readonly string[]) =>
    names.length === 0
      ? []
      : [`${label}: ${names.map(name => `\`${name}\``).join(", ")}`];
  return `${kind} \`${slug}\`: ${[
    ...named("only in the code", difference.onlyInCode),
    ...named("only in the database", difference.onlyInDatabase),
    ...named("different", difference.changed),
  ].join("; ")}`;
}
