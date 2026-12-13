/**
 * Turning what a plugin's archive declaration labels into core's own label
 * shapes, checked against what the plugin really has.
 *
 * One label model serves core and plugins alike: a plugin's table becomes the
 * `TableLabels` core gives its own tables (columns, a row rule, rows carried
 * in backups), its collections and Singles become `EntityLabels`, and its
 * settings keys extend core's rule for the settings table. The outgoing
 * filter reads them all the same way, so a plugin's data leaves exactly where
 * core's would with the same label.
 *
 * @module plugins/archive/labels
 */

import { ownIdentityFieldNames } from "../../collections/config/declared-config";
import type { PluginReferenceShape } from "../../domains/data/references/plugin-reference-shapes";
import type {
  EntityLabels,
  RowLabel,
  TableLabels,
} from "../../domains/data/secrets/core-labels";
import { DATA_LABELS, type DataLabel } from "../../domains/data/secrets/labels";
import type { OtherTable } from "../../domains/data/secrets/outgoing-filter";
import type { PluginDefinition } from "../plugin-context";
import { resolutionError } from "../resolution-error";
import { resolvePluginSelf } from "../self";

import type {
  PluginArchiveDeclaration,
  PluginArchiveEntity,
  PluginArchiveTable,
} from "./types";

/** Refuse a declaration, naming the plugin. */
export function refuse(
  plugin: string,
  reason: string,
  message: string,
  context: Record<string, unknown> = {}
): never {
  throw resolutionError(
    reason,
    `Plugin "${plugin}" declares contributes.archive: ${message}`,
    { plugin, ...context }
  );
}

function isDataLabel(value: unknown): value is DataLabel {
  return (DATA_LABELS as readonly unknown[]).includes(value);
}

/** Whether a value is a row label: one of the six, or runtime a backup carries. */
function isRowLabel(value: unknown): value is RowLabel {
  if (isDataLabel(value)) return true;
  if (typeof value !== "object" || value === null) return false;
  const label = value as { label?: unknown; keptInBackups?: unknown };
  return label.label === "runtime" && label.keptInBackups === true;
}

/** Refuse a label naming nothing the plugin has, or a value that is no label. */
export function checkLabels(
  plugin: string,
  where: string,
  labels: Readonly<Record<string, unknown>>,
  names: ReadonlySet<string>,
  isLabel: (value: unknown) => boolean = isDataLabel
): void {
  for (const [name, label] of Object.entries(labels)) {
    if (!names.has(name)) {
      refuse(
        plugin,
        "archive-label-unknown-column",
        `${where} labels "${name}", which it has no column, field or key named.`,
        { where, column: name }
      );
    }
    if (!isLabel(label)) {
      refuse(
        plugin,
        "archive-label-invalid",
        `${where} labels "${name}" as ${JSON.stringify(label)}, which is not one of ${DATA_LABELS.join(", ")}${isLabel === isRowLabel ? ', or { label: "runtime", keptInBackups: true }' : ""}.`,
        { where, column: name }
      );
    }
  }
}

/** Refuse a row rule that names no column or has no function to decide by. */
export function checkRowRule(
  plugin: string,
  name: string,
  declared: PluginArchiveTable,
  keys: ReadonlySet<string>
): void {
  const rule = declared.rows;
  if (rule === undefined) return;
  if (!keys.has(rule.decidedBy) || typeof rule.labelFor !== "function") {
    refuse(
      plugin,
      "archive-row-rule-invalid",
      `table "${name}" labels its rows by "${rule.decidedBy}", which needs to be one of its columns, with a labelFor function.`,
      { table: name }
    );
  }
}

/**
 * The outgoing filter's entry for one archived table: its columns' labels
 * and its row rule under the table's column names, and whether a backup
 * carries its rows.
 */
export function tableLabels(
  plugin: string,
  declared: PluginArchiveTable,
  columnNames: ReadonlyMap<string, string>
): OtherTable {
  const columns: Record<string, DataLabel> = {};
  for (const [key, label] of Object.entries(declared.labels)) {
    const name = columnNames.get(key);
    if (name !== undefined) columns[name] = label;
  }
  const rule = declared.rows;
  const decidedBy =
    rule === undefined ? undefined : columnNames.get(rule.decidedBy);
  const labels: TableLabels = {
    why: `labelled by the plugin "${plugin}" in its archive hook`,
    columns,
    ...(rule === undefined || decidedBy === undefined
      ? {}
      : {
          // The plugin's rule decides as core's own do; the method is called
          // on the rule, so one written as a class keeps its `this`. An
          // answer that is no label labels nothing: the row stays home, and
          // the filter says so.
          rows: {
            decidedBy,
            labelFor: value => {
              const answer: unknown = rule.labelFor(value);
              return answer === undefined || isRowLabel(answer) ? answer : null;
            },
          },
        }),
    ...(declared.keptInBackups === true ? { keptInBackups: true } : {}),
  };
  return { labels, columns: [...columnNames.values()] };
}

/** A field config's name, or "" for a nameless one. */
function nameOf(field: unknown): string {
  const name = (field as { name?: unknown }).name;
  return typeof name === "string" ? name : "";
}

/**
 * The names an entry keeps its fields under: each named field's, and a
 * nameless group's fields', which sit on the entry beside the others.
 */
function fieldNames(fields: readonly unknown[], into: Set<string>): void {
  for (const field of fields) {
    const name = nameOf(field);
    if (name !== "") {
      into.add(name);
      continue;
    }
    const nested = (field as { type?: unknown; fields?: unknown }).fields;
    if (Array.isArray(nested)) fieldNames(nested, into);
  }
}

/** The names a collection or Single keeps its fields under, and which its author declared. */
interface EntityFields {
  /** Every field a label, site-specific mark or reference may name. */
  readonly names: ReadonlySet<string>;
  /**
   * The ones its author declared: all of them but a `title` or `slug` its
   * `define*` call added, whose values are core's, as its id and dates are.
   */
  readonly authored: readonly string[];
}

/** The fields of one collection or Single a plugin declares. */
function entityFields(fields: readonly unknown[]): EntityFields {
  const names = new Set<string>();
  fieldNames(fields, names);
  const own = new Set<string>(ownIdentityFieldNames(fields));
  const added = (name: string) =>
    (name === "title" || name === "slug") && !own.has(name);
  return { names, authored: [...names].filter(name => !added(name)) };
}

/** The fields of each collection or Single a plugin declares, by declared slug. */
function declaredFields(
  definition: PluginDefinition,
  kind: "collections" | "singles"
): Map<string, EntityFields> {
  const entities =
    kind === "collections"
      ? [
          ...(definition.contributes?.collections ?? []),
          ...(definition.collections ?? []),
        ]
      : (definition.contributes?.singles ?? []);
  const out = new Map<string, EntityFields>();
  for (const entity of entities)
    out.set(entity.slug, entityFields(entity.fields));
  return out;
}

/** The values of a field that holds ids in one collection: an id, or a list of them. */
function idsIn(collection: string): PluginReferenceShape {
  const one = (
    value: unknown,
    at: (reference: { collection: string; id: string }) => string | undefined
  ): unknown =>
    typeof value === "string"
      ? (at({ collection, id: value }) ?? value)
      : value;
  return {
    visit(value, at) {
      if (!Array.isArray(value)) return one(value, at);
      const out: unknown[] = value.map(each => one(each, at));
      return out.some((each, index) => each !== value[index]) ? out : value;
    },
  };
}

/**
 * The shape a field's declared references are walked by, or `undefined` for
 * a visit of a plugin that is turned off. A visit is the plugin's own code,
 * which core never calls for a turned-off plugin (its field types' shapes are
 * left out too), and its `prepare` would need a context such a plugin does
 * not have. The ids it would read are left as they are; ids in a collection
 * are read by core, so those references are kept.
 */
function fieldShape(
  plugin: string,
  where: string,
  field: string,
  reference: unknown,
  running: boolean
): PluginReferenceShape | undefined {
  if (typeof reference === "object" && reference !== null) {
    const declared = reference as { visit?: unknown; collection?: unknown };
    if (typeof declared.visit === "function") {
      return running ? (reference as PluginReferenceShape) : undefined;
    }
    if (typeof declared.collection === "string") {
      return idsIn(declared.collection);
    }
  }
  return refuse(
    plugin,
    "archive-field-reference-invalid",
    `${where} declares the references of "${field}" as neither { collection } nor a visit.`,
    { where, field }
  );
}

/** Refuse a site-specific or reference field the entity does not have. */
function checkNamedFields(
  plugin: string,
  where: string,
  entity: PluginArchiveEntity,
  fields: ReadonlySet<string>
): void {
  const named = [
    ...(entity.siteSpecific ?? []),
    ...Object.keys(entity.references ?? {}),
  ];
  const unknown = named.find(field => !fields.has(field));
  if (unknown !== undefined) {
    refuse(
      plugin,
      "archive-entity-unknown-field",
      `${where} names the field "${unknown}", which it does not have.`,
      { where, field: unknown }
    );
  }
}

/** How a plugin's declared reference shapes are taken in. */
interface ShapeReading {
  /** Whether the plugin is turned on, so its own visits may be called. */
  readonly running: boolean;
  readonly withSiteSlugs: (shape: PluginReferenceShape) => PluginReferenceShape;
}

/** The shapes an entity's declared field references are walked by. */
function entityReferences(
  plugin: string,
  where: string,
  entity: PluginArchiveEntity,
  reading: ShapeReading
): Map<string, PluginReferenceShape> {
  const references = new Map<string, PluginReferenceShape>();
  for (const [field, reference] of Object.entries(entity.references ?? {})) {
    const shape = fieldShape(plugin, where, field, reference, reading.running);
    if (shape !== undefined) {
      references.set(field, reading.withSiteSlugs(shape));
    }
  }
  return references;
}

/** One entity's labels and field references, checked against its fields. */
function collectEntity(
  plugin: string,
  where: string,
  entity: PluginArchiveEntity,
  { names: fields, authored }: EntityFields,
  reading: ShapeReading
): { labels: EntityLabels; references: Map<string, PluginReferenceShape> } {
  if (entity.label !== undefined && !isDataLabel(entity.label)) {
    refuse(
      plugin,
      "archive-label-invalid",
      `${where} is labelled ${JSON.stringify(entity.label)}, which is not one of ${DATA_LABELS.join(", ")}.`,
      { where }
    );
  }
  checkLabels(plugin, where, entity.fields ?? {}, fields);
  checkNamedFields(plugin, where, entity, fields);
  const references = entityReferences(plugin, where, entity, reading);
  const labels: EntityLabels = {
    why: `labelled by the plugin "${plugin}" in its archive hook`,
    // Only the author's: a field core added travels as core's values do.
    declared: [...authored],
    ...(entity.label === undefined ? {} : { label: entity.label }),
    ...(entity.fields === undefined ? {} : { fields: entity.fields }),
    ...(entity.siteSpecific === undefined
      ? {}
      : { siteSpecific: entity.siteSpecific }),
    ...(entity.keptInBackups === true ? { keptInBackups: true } : {}),
  };
  return { labels, references };
}

/**
 * A reference shape as a plugin declares it, with the plugin it belongs to,
 * whose context its `prepare` is called with.
 */
export interface DeclaredReferenceShape {
  readonly plugin: string;
  readonly shape: PluginReferenceShape;
}

/** One kind of entity a plugin labels: its collections, or its Singles. */
export interface CollectedEntities {
  /** Labels by slug on this site. */
  readonly labels: Record<string, EntityLabels>;
  /** Field references by slug on this site, then by field name. */
  readonly references: Map<string, ReadonlyMap<string, DeclaredReferenceShape>>;
}

/**
 * The labels and field references a plugin declares for its own collections
 * or Singles, by the slugs this site gives them. Refuses an entity the
 * plugin does not contribute, one it also declares derived, and a field it
 * does not have.
 */
export function collectEntities(
  definition: PluginDefinition,
  archive: PluginArchiveDeclaration,
  kind: "collections" | "singles",
  withSiteSlugs: (shape: PluginReferenceShape) => PluginReferenceShape
): CollectedEntities {
  const plugin = definition.name;
  const own = resolvePluginSelf(definition)[kind];
  const fields = declaredFields(definition, kind);
  const derived = new Set(archive.derived?.[kind] ?? []);
  const labels: Record<string, EntityLabels> = {};
  const references = new Map<
    string,
    ReadonlyMap<string, DeclaredReferenceShape>
  >();
  const noun = kind === "collections" ? "collection" : "Single";
  for (const [slug, entity] of Object.entries(archive[kind] ?? {})) {
    const where = `the ${noun} "${slug}"`;
    if (!Object.hasOwn(own, slug)) {
      refuse(
        plugin,
        "archive-entity-unknown",
        `it labels ${where}, which it does not contribute.`,
        { kind, slug }
      );
    }
    if (derived.has(slug)) {
      refuse(
        plugin,
        "archive-entity-labelled-and-derived",
        `${where} is both labelled and derived; a derived one is rebuilt, never archived.`,
        { kind, slug }
      );
    }
    const each = collectEntity(
      plugin,
      where,
      entity,
      fields.get(slug) ?? { names: new Set(), authored: [] },
      { running: definition.enabled !== false, withSiteSlugs }
    );
    labels[own[slug]] = each.labels;
    if (each.references.size > 0) {
      references.set(
        own[slug],
        new Map(
          [...each.references].map(([field, shape]) => [
            field,
            { plugin, shape },
          ])
        )
      );
    }
  }
  return { labels, references };
}

/**
 * The labels a plugin gives its own settings keys, checked against the keys
 * its settings schema declares, or `undefined` when it labels none.
 */
export function collectSettingsLabels(
  definition: PluginDefinition,
  archive: PluginArchiveDeclaration
): Record<string, RowLabel> | undefined {
  const declared = archive.settings;
  // Labelling no key is labelling none: the plugin's keys keep core's rule,
  // where an empty list would have left every one of them home.
  if (declared === undefined || Object.keys(declared).length === 0) {
    return undefined;
  }
  const keys = new Set(
    Object.keys(definition.contributes?.settings?.shape ?? {})
  );
  checkLabels(definition.name, "its settings", declared, keys, isRowLabel);
  return { ...declared };
}
