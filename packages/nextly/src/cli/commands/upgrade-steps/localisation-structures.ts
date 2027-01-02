/**
 * Bringing repeaters and groups translated whole into one structure across languages.
 *
 * An earlier release let a repeater or group be marked `localized: true`, which kept its whole
 * value per language: each language its own rows, order and shared values. A repeater or group
 * now keeps one structure in every language (rows with their ids and order, and every shared
 * value, on the main table), and each language only the text inside, keyed by row id, on its
 * per-language row. This step converts the content an earlier release stored that way, and takes
 * the flag off the Schema Builder's own definitions, where nothing else would.
 *
 * A document converts only where every language's value has the default language's structure:
 * the same rows with the same ids in the same order, and the same shared values. Then nothing is
 * lost: the structure goes to the main table, and each language keeps its own text. Where any
 * language's structure differs, the upgrade refuses, naming each document and field, since only a
 * person can say how such content merges; a dry run lists them the same way. Its configuration's
 * own `localized: true` on such a field is refused when the configuration loads, so a site
 * declared in code reaches this step with the flag already removed.
 *
 * The flag is what a read finds such a field's values by: without it, a read looks on the main
 * table, and fails where that has no column for the field, as on a site that never had migration
 * files. This step adds no column, so there it moves nothing and leaves the flag: the field is read
 * as before in every language, and the run names it (`keptWhole`).
 *
 * Where the run itself brings the main table that column, every read follows it from then on, and
 * finds it empty until this step has moved the values. So such a field is judged before the run
 * changes the schema (`declaredAfter`): languages that differ are refused, and the move's backup
 * asked about, while every language still reads what it did.
 *
 * Found by what is stored, so a run that stopped part-way is finished, not repeated: a document
 * still to convert has no structure on its main table and a whole value on a per-language row.
 *
 * @module cli/commands/upgrade-steps/localisation-structures
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { sql } from "drizzle-orm";

import { resolveFieldGroupRegistryName } from "../../../domains/field-groups/storage/resolve-storage-names";
import { holdsOneStructure } from "../../../domains/i18n/classify-fields";
import { standardLanguageCode } from "../../../domains/i18n/config/standard-code";
import type { LaidOutEntity } from "../../../domains/i18n/per-language-storage-layout";
import {
  placesComponent,
  sameShare,
  shapeBeforeComponents,
  sharedStructureShape,
  splitSharedStructure,
  type SharedStructureShape,
  type StructuredField,
} from "../../../domains/i18n/shared-structure";
import { runStatement } from "../../../domains/schema/pipeline/_internal/run-statement";
import { introspectLiveColumns } from "../../../domains/schema/pipeline/diff/introspect-live";
import { toSnakeCase } from "../../../domains/schema/services/field-column-descriptor";
import { readUiSchema } from "../../../domains/schema/ui-schema/loader";
import { NextlyError } from "../../../errors/nextly-error";
import {
  parsedValue,
  toJsonColumnValue,
} from "../../../shared/lib/json-column-value";
import { isPlainObject } from "../../../shared/lib/plain-copy";
import { getCachedConfig } from "../../utils/config-loader";
import { HOLDS_AHEAD, type DataStepContext } from "../data-steps";
import {
  NOTHING_CHANGED,
  type UpgradeReport,
  type UpgradeStepContext,
} from "../upgrade-step";

import { siteEntities, siteLanguages } from "./localisation-site";
import { withPositionIds } from "./position-ids";

/** The per-language table of an entity's main table. */
const languagesTableOf = (tableName: string) => `${tableName}_locales`;

/** How many parent ids one query of per-language rows names. */
const PARENTS_AT_ONCE = 500;

/** One repeater or group of an entity, and where its structure and text are stored. */
interface StructuredColumn {
  entity: LaidOutEntity;
  field: string;
  column: string;
  shape: SharedStructureShape;
  /** Whether the run has still to bring the main table this column (`declaredAfter`). */
  arrives: boolean;
}

/** One document's field to convert: its structure, and each language's text. */
interface Conversion {
  id: string;
  structure: unknown;
  overlays: Map<string, unknown>;
}

/** What the step finds of one field: the documents it converts, and those it refuses. */
interface FieldFindings {
  target: StructuredColumn;
  convert: Conversion[];
  /** Each refused document, and why, as the refusal names it. */
  differ: string[];
}

/** A Schema Builder definition still marking a repeater, group or field group translated whole. */
interface FlaggedDefinition {
  registry: string;
  slug: string;
  fields: unknown[];
  /** The fields of it that keep the flag (`keptWhole`), by name. */
  keeps: string[];
}

/**
 * `fields` without `localized: true` on any repeater, group or field group, at every depth, and
 * whether any was taken off. The fields inside keep their own flags, which say what is translated.
 * A field of the entity's own row that `keep` names is left as it is, whole; those inside a group
 * with no name are the row's too, since such a group only lays fields out.
 */
function withoutContainerFlags(
  fields: readonly unknown[],
  keep: ReadonlySet<string> = new Set()
): {
  fields: unknown[];
  changed: boolean;
} {
  let changed = false;
  const out = fields.map(field => {
    if (!isPlainObject(field)) return field;
    if (typeof field.name === "string" && keep.has(field.name)) return field;
    const next: Record<string, unknown> = { ...field };
    if (
      next.localized === true &&
      typeof next.type === "string" &&
      holdsOneStructure({ type: next.type })
    ) {
      delete next.localized;
      changed = true;
    }
    if (Array.isArray(next.fields)) {
      const inner = withoutContainerFlags(
        next.fields,
        layoutOnly(next) ? keep : undefined
      );
      next.fields = inner.fields;
      changed ||= inner.changed;
    }
    return next;
  });
  return { fields: out, changed };
}

/** Whether a field is a group with no name, which only lays out the fields of its entity's row. */
const layoutOnly = (field: Record<string, unknown>): boolean =>
  field.type === "group" && !field.name;

/** The repeaters and groups of an entity's own row that carry the flag, by name. */
function flaggedOnRow(fields: readonly unknown[]): string[] {
  return fields.flatMap(field => {
    if (!isPlainObject(field)) return [];
    if (layoutOnly(field)) {
      return Array.isArray(field.fields) ? flaggedOnRow(field.fields) : [];
    }
    return field.localized === true &&
      typeof field.name === "string" &&
      (field.type === "repeater" || field.type === "group")
      ? [field.name]
      : [];
  });
}

/** A field left translated as a whole, as an operator is told of it. */
interface KeptWhole {
  kind: string;
  slug: string;
  field: string;
}

/** One entity's definition as its registry stores it. */
interface StoredDefinition {
  registry: string;
  kind: string;
  slug: string;
  tableName: string;
  fields: unknown[];
  /**
   * Whether a field of it can keep the flag: the site reads it by this definition rather than by
   * its configuration's, and the run has no schema change ahead that gives the field its column
   * (`declaredInFile`).
   */
  canKeep: boolean;
}

/**
 * The entities the Schema Builder's definition file declares, each one's fields by its slug, by the
 * kind a registry holds them as; asked before the run's schema changes. The file refuses the flag
 * as a configuration does, so a field it declares has lost it there, and the run's migrations bring
 * the main table its column: the field is then work, whose backup is asked about before anything
 * changes. Read where the command loaded its configuration from; none where no command did, or
 * there is no file.
 */
async function declaredInFile(): Promise<
  ReadonlyMap<string, ReadonlyMap<string, readonly unknown[]>>
> {
  const loaded = getCachedConfig();
  if (loaded === null) return new Map();
  const { manifest } = await readUiSchema({
    projectRoot: loaded.projectRoot,
    uiSchemaFile: loaded.config.db.uiSchemaFile,
  });
  const bySlug = (
    entities: readonly { slug: string; fields: readonly unknown[] }[]
  ) => new Map(entities.map(({ slug, fields }) => [slug, fields]));
  return new Map([
    ["collection", bySlug(manifest.collections)],
    ["single", bySlug(manifest.singles)],
    ["field group", bySlug(manifest.components)],
  ]);
}

/** Every definition the registries store, of collections, Singles and field groups. */
async function storedDefinitions(
  context: UpgradeStepContext
): Promise<StoredDefinition[]> {
  const adapter = context.adapter as unknown as DrizzleAdapter;
  const { collections, singles, fieldGroups } = context.site ?? {};
  const registries = [
    {
      registry: "dynamic_collections",
      kind: "collection",
      declared: collections,
    },
    { registry: "dynamic_singles", kind: "single", declared: singles },
  ];
  const fieldGroupRegistry = await resolveFieldGroupRegistryName(adapter);
  if (fieldGroupRegistry) {
    registries.push({
      registry: fieldGroupRegistry,
      kind: "field group",
      declared: fieldGroups,
    });
  }
  const { beforeSchemaChanges }: DataStepContext = context;
  const arriving = beforeSchemaChanges ? await declaredInFile() : undefined;
  const found: StoredDefinition[] = [];
  for (const { registry, kind, declared } of registries) {
    if (!(await adapter.tableExists(registry))) continue;
    const rows = await adapter.select<{
      slug: string;
      tableName: string;
      fields: unknown;
    }>(registry, { columns: ["slug", "table_name", "fields"] });
    for (const row of rows) {
      const fields = parsedValue(row.fields);
      if (!Array.isArray(fields)) continue;
      const { slug, tableName } = row;
      const canKeep =
        declared?.some(each => each.slug === slug) !== true &&
        arriving?.get(kind)?.has(slug) !== true;
      found.push({ registry, kind, slug, tableName, fields, canKeep });
    }
  }
  return found;
}

/**
 * The Schema Builder's definitions whose repeaters, groups or field groups still carry the flag
 * and can lose it, and the fields that keep it.
 */
async function flaggedDefinitions(
  context: UpgradeStepContext
): Promise<{ flagged: FlaggedDefinition[]; kept: KeptWhole[] }> {
  const adapter = context.adapter as unknown as DrizzleAdapter;
  const flagged: FlaggedDefinition[] = [];
  const kept: KeptWhole[] = [];
  for (const definition of await storedDefinitions(context)) {
    const { registry, kind, slug, fields } = definition;
    const keep = await keptWhole(adapter, definition);
    kept.push(...[...keep].map(field => ({ kind, slug, field })));
    const cleared = withoutContainerFlags(fields, keep);
    if (cleared.changed) {
      flagged.push({
        registry,
        slug,
        fields: cleared.fields,
        keeps: [...keep],
      });
    }
  }
  return { flagged, kept };
}

/**
 * Which flagged repeaters and groups of a definition keep the flag: those the main table has no
 * column for, which every read of the entity would fail on without it. None of a definition that
 * can keep none (`StoredDefinition.canKeep`), nor where there is no table.
 */
async function keptWhole(
  adapter: DrizzleAdapter,
  { tableName, fields, canKeep }: StoredDefinition
): Promise<ReadonlySet<string>> {
  const names = canKeep ? flaggedOnRow(fields) : [];
  if (names.length === 0 || !(await adapter.tableExists(tableName))) {
    return new Set();
  }
  const { tables } = await introspectLiveColumns(
    adapter.getDrizzle(),
    adapter.dialect,
    [tableName]
  );
  const columns = new Set(
    tables.flatMap(table =>
      table.columns.map(column => column.name.toLowerCase())
    )
  );
  return new Set(
    names.filter(name => !columns.has(toSnakeCase(name).toLowerCase()))
  );
}

/** What is said of a field left translated as a whole, by the run or by its dry run. */
const keptLine = ({ kind, slug, field }: KeptWhole, dryRun = false): string =>
  `${kind} "${slug}": field "${field}" ${dryRun ? "would stay" : "stays"} translated as a whole, as it was, and ${dryRun ? "would be" : "is"} read in every language as before. Nothing of it ${dryRun ? "would be" : "was"} changed, since this release can't move its values.`;

/**
 * The repeaters and groups of `fields` that keep text inside, their own flag off: of the fields as
 * the site reads them now, or, where it `arrives`, as they are declared after the run.
 */
function shapedFields(
  fields: readonly unknown[],
  components: ReadonlyMap<string, readonly StructuredField[]>,
  arrives: boolean
): Pick<StructuredColumn, "field" | "shape" | "arrives">[] {
  return withoutContainerFlags(fields).fields.flatMap(field => {
    if (!isPlainObject(field) || typeof field.name !== "string") return [];
    const structured = field as unknown as StructuredField;
    // A container placing a component keeps its translations inside even where the component
    // holds no text yet (`keepsTranslationsInside`), and its old whole column becomes its
    // overlay: its structure moves all the same, by the shape it has before its components'
    // fields (`shapeBeforeComponents`), its overlays empty.
    const shape =
      sharedStructureShape(structured, slug => components.get(slug)) ??
      (placesComponent(structured) ? shapeBeforeComponents(structured) : null);
    return shape ? [{ field: field.name, shape, arrives }] : [];
  });
}

/**
 * What the run has still to bring the main tables, asked before its schema changes: an entity's
 * fields as they are declared after it, each of which then has its column; undefined where the run
 * changes no table of the entity's, or has made its changes.
 *
 * An entity declared in code is brought up to date by the migrations and by a sync alike. One the
 * Schema Builder's definition file declares has its columns from migrations alone, so only for a
 * run that has them ahead (`UpgradeStepContext.droppedAhead`, which a sync has none of).
 */
async function declaredAfter(
  context: UpgradeStepContext
): Promise<(entity: LaidOutEntity) => readonly unknown[] | undefined> {
  const { beforeSchemaChanges }: DataStepContext = context;
  if (!beforeSchemaChanges) return () => undefined;
  const { collections, singles, fieldGroups } = context.site ?? {};
  const inCode = {
    collection: collections,
    single: singles,
    component: fieldGroups,
  };
  const inFile =
    context.droppedAhead === undefined ? undefined : await declaredInFile();
  return ({ kind, slug, fields }) =>
    inCode[kind]?.some(each => each.slug === slug)
      ? fields
      : inFile?.get(kind === "component" ? "field group" : kind)?.get(slug);
}

/** The columns an entity's main table and its per-language table have, by name. */
async function columnsOf(
  adapter: DrizzleAdapter,
  tableName: string
): Promise<{ onMain: Set<string>; perLanguage: Set<string> }> {
  const languagesTable = languagesTableOf(tableName);
  const { tables } = await introspectLiveColumns(
    adapter.getDrizzle(),
    adapter.dialect,
    [tableName, languagesTable]
  );
  const named = (name: string) =>
    new Set(
      (tables.find(live => live.name === name)?.columns ?? []).map(
        column => column.name
      )
    );
  return { onMain: named(tableName), perLanguage: named(languagesTable) };
}

/**
 * Each entity's repeaters and groups that keep text inside, where its per-language table has the
 * field's column, and its main table has it or is brought it by the run (`declaredAfter`): the only
 * ones content can be stored whole in.
 * Read with the container's own flag off, as the definitions are once this step has run.
 */
async function structuredColumns(
  context: UpgradeStepContext
): Promise<StructuredColumn[]> {
  const adapter = context.adapter as unknown as DrizzleAdapter;
  const found: StructuredColumn[] = [];
  const entities = await siteEntities(context);
  const fieldsAfter = await declaredAfter(context);
  // The site's components, by slug: a container placing one is read through its fields.
  const components = new Map(
    entities
      .filter(entity => entity.kind === "component")
      .map(entity => [entity.slug, entity.fields as readonly StructuredField[]])
  );
  for (const entity of entities) {
    if (!(await adapter.tableExists(languagesTableOf(entity.tableName)))) {
      continue;
    }
    const shaped = [
      ...shapedFields(entity.fields, components, false),
      ...shapedFields(fieldsAfter(entity) ?? [], components, true),
    ];
    if (shaped.length === 0) continue;
    const { onMain, perLanguage } = await columnsOf(adapter, entity.tableName);
    // A main table that is not there yet is none that lacks a column.
    if (onMain.size === 0) continue;
    found.push(
      ...shaped
        .map(each => ({ ...each, entity, column: toSnakeCase(each.field) }))
        .filter(
          ({ column, arrives }) =>
            perLanguage.has(column) && onMain.has(column) !== arrives
        )
    );
  }
  return found;
}

/**
 * Whether `value`, read from a per-language row, is a whole value of the field as an earlier
 * release stored it, rather than the text alone: a repeater's rows, or a group's values.
 */
function isWholeValue(value: unknown, shape: SharedStructureShape): boolean {
  return shape.kind === "repeater"
    ? Array.isArray(value)
    : isPlainObject(value);
}

/** A structure, read for comparison: its rows, ids, order and shared values. */
function structureOf(value: unknown, shape: SharedStructureShape): unknown {
  return splitSharedStructure(value, shape).structure;
}

/** What one field's stored content holds to convert, and what differs by language. */
async function findingsFor(
  context: UpgradeStepContext,
  target: StructuredColumn,
  defaultLocale: string
): Promise<FieldFindings> {
  const adapter = context.adapter as unknown as DrizzleAdapter;
  const { entity, column, shape, arrives } = target;
  // Read through statements: the upgrade's connection registers no content tables. A document
  // still to convert has no structure on its main table, as none has where the column is yet to
  // come.
  const all = sql`SELECT ${sql.identifier("id")} AS ${sql.identifier("id")} FROM ${sql.identifier(entity.tableName)}`;
  const unconverted = await adapter.queryStatement<{ id: unknown }>(
    arrives ? all : sql`${all} WHERE ${sql.identifier(column)} IS NULL`
  );
  const findings: FieldFindings = { target, convert: [], differ: [] };
  const ids = unconverted.map(row => String(row.id));
  for (let at = 0; at < ids.length; at += PARENTS_AT_ONCE) {
    const batch = ids.slice(at, at + PARENTS_AT_ONCE);
    const rows = await adapter.queryStatement<{
      parent: unknown;
      locale: string;
      value: unknown;
    }>(
      sql`SELECT ${sql.identifier("_parent")} AS ${sql.identifier("parent")}, ${sql.identifier("_locale")} AS ${sql.identifier("locale")}, ${sql.identifier(column)} AS ${sql.identifier("value")} FROM ${sql.identifier(languagesTableOf(entity.tableName))} WHERE ${sql.identifier("_parent")} IN (${sql.join(
        batch.map(id => sql`${id}`),
        sql`, `
      )}) AND ${sql.identifier(column)} IS NOT NULL`
    );
    const byParent = new Map<string, Map<string, unknown>>();
    for (const row of rows) {
      const value = parsedValue(row.value);
      if (!isWholeValue(value, shape)) continue;
      const parent = String(row.parent);
      const values = byParent.get(parent) ?? new Map<string, unknown>();
      // Judged ahead of the step that brings every stored code to its standard form.
      values.set(standardLanguageCode(row.locale) ?? row.locale, value);
      byParent.set(parent, values);
    }
    for (const [id, values] of byParent) {
      const judged = judge(id, values, shape, defaultLocale);
      if (typeof judged === "string") findings.differ.push(judged);
      else findings.convert.push(judged);
    }
  }
  return findings;
}

/**
 * One document's languages judged against its default language's: a conversion where every
 * language has the same structure, else why it is refused.
 */
function judge(
  id: string,
  stored: ReadonlyMap<string, unknown>,
  shape: SharedStructureShape,
  defaultLocale: string
): Conversion | string {
  const values = withPositionIds(stored, shape, defaultLocale);
  const fromDefault = values.get(defaultLocale);
  if (fromDefault === undefined) {
    return `document ${id} has no "${defaultLocale}" value to take the structure from (it has ${[...values.keys()].join(", ")})`;
  }
  const structure = structureOf(fromDefault, shape);
  const differing = [...values]
    .filter(
      ([locale, value]) =>
        locale !== defaultLocale &&
        !sameShare(structureOf(value, shape), structure)
    )
    .map(([locale]) => locale);
  if (differing.length > 0) {
    return `document ${id}: ${differing.join(", ")} ${differing.length === 1 ? "has" : "have"} other rows, another order or other shared values than "${defaultLocale}"`;
  }
  const overlays = new Map<string, unknown>();
  for (const [locale, value] of values) {
    // A language holding no text inside is stored as no translation, as a write stores it
    // (`splitSharedStructureWrite`), so every reader asking whether it is translated says no.
    const { overlay } = splitSharedStructure(value, shape);
    overlays.set(
      locale,
      overlay === undefined || sameShare(overlay, {}) ? null : overlay
    );
  }
  return { id, structure, overlays };
}

/** Each field's findings, for every repeater or group that can hold content stored whole. */
async function allFindings(
  context: UpgradeStepContext
): Promise<FieldFindings[]> {
  const { defaultLocale } = await siteLanguages(context);
  const findings: FieldFindings[] = [];
  for (const target of await structuredColumns(context)) {
    const found = await findingsFor(context, target, defaultLocale);
    if (found.convert.length > 0 || found.differ.length > 0) {
      findings.push(found);
    }
  }
  return findings;
}

/** How a field is named to an operator. */
function fieldLabel({ entity, field }: StructuredColumn): string {
  return `the ${entity.kind} "${entity.slug}", field "${field}"`;
}

/** The refusals of `findings`, one line per document. */
function refusalsOf(findings: readonly FieldFindings[]): string[] {
  return findings.flatMap(found =>
    found.differ.map(why => `${fieldLabel(found.target)}: ${why}`)
  );
}

/** What to do about languages that differ, one sentence, which the command prints as its next step. */
const MAKE_THEM_ALIKE =
  "Make each language's rows, order and shared values the same as the default language's (or " +
  "remove the extra content), then run the upgrade again.";
/** The same before the run changed anything: the earlier release still reads and saves them all. */
const MAKE_THEM_ALIKE_BEFORE_THE_UPDATE =
  "Keep the earlier release live, or put it back with the definitions it ran with, since this " +
  "release can't read a site of an earlier one until this run has gone through; there, make each " +
  "language's rows, order and shared values the same as the default language's (or remove the " +
  "extra content), then update again.";

/**
 * Refuse, naming each document whose languages differ, before anything is written. Where a column
 * is yet to come, those fields alone are named, and the refusal holds whatever the steps before
 * this one still have to do (`HOLDS_AHEAD`): they move no value of such a field.
 */
function refuseWhereLanguagesDiffer(findings: readonly FieldFindings[]): void {
  const arriving = refusalsOf(findings.filter(({ target }) => target.arrives));
  const refused = arriving.length > 0 ? arriving : refusalsOf(findings);
  if (refused.length === 0) return;
  throw new NextlyError({
    code: "NEXTLY_UPGRADE_LOCALISATION_UNRESOLVED",
    publicMessage:
      `A repeater or group kept a structure per language, and now keeps one in every language. ` +
      `These documents' languages differ, so they cannot be converted without choosing what to ` +
      `keep: ${refused.join("; ")}. ` +
      `${arriving.length > 0 ? MAKE_THEM_ALIKE_BEFORE_THE_UPDATE : MAKE_THEM_ALIKE} ` +
      NOTHING_CHANGED,
    logContext: {
      refused,
      ...(arriving.length > 0 ? { [HOLDS_AHEAD]: true } : {}),
    },
  });
}

/**
 * How many things the step would change: each Schema Builder definition to take the flag off, and
 * each document's field to convert. Refuses, naming them, where any document's languages differ.
 */
export async function structuresToConvert(
  context: UpgradeStepContext
): Promise<number> {
  const findings = await allFindings(context);
  refuseWhereLanguagesDiffer(findings);
  const { countHoldsAhead }: DataStepContext = context;
  if (findings.some(({ target }) => target.arrives)) countHoldsAhead?.();
  return (
    (await flaggedDefinitions(context)).flagged.length +
    findings.reduce((count, found) => count + found.convert.length, 0)
  );
}

/** What the run says of each field it leaves translated as a whole. */
export async function structuresLeft(
  context: UpgradeStepContext
): Promise<string[]> {
  const { kept } = await flaggedDefinitions(context);
  return kept.map(each => keptLine(each));
}

/** Take the flag off the definitions and convert every document; how many things changed. */
export async function convertStructures(
  context: UpgradeStepContext
): Promise<number> {
  const adapter = context.adapter as unknown as DrizzleAdapter;
  const findings = await allFindings(context);
  refuseWhereLanguagesDiffer(findings);
  const { flagged } = await flaggedDefinitions(context);
  let changed = 0;
  await adapter.transaction(async tx => {
    for (const definition of flagged) {
      await tx.update(
        definition.registry,
        { fields: toJsonColumnValue(definition.fields) },
        { and: [{ column: "slug", op: "=", value: definition.slug }] }
      );
      changed += 1;
    }
    // Written through statements, as read: no content table is registered on this connection.
    const db = tx.getDrizzle();
    for (const { target, convert } of findings) {
      const table = sql.identifier(target.entity.tableName);
      const languagesTable = sql.identifier(
        languagesTableOf(target.entity.tableName)
      );
      const column = sql.identifier(target.column);
      for (const { id, structure, overlays } of convert) {
        await runStatement(
          db,
          adapter.dialect,
          sql`UPDATE ${table} SET ${column} = ${toJsonColumnValue(structure)} WHERE ${sql.identifier("id")} = ${id}`
        );
        for (const [locale, overlay] of overlays) {
          await runStatement(
            db,
            adapter.dialect,
            sql`UPDATE ${languagesTable} SET ${column} = ${toJsonColumnValue(overlay)} WHERE ${sql.identifier("_parent")} = ${id} AND ${sql.identifier("_locale")} = ${locale}`
          );
        }
        changed += 1;
      }
    }
  });
  return changed;
}

/** What the dry run lists: each definition the flag comes off, and each field's documents. */
export async function structuresReport(
  context: UpgradeStepContext
): Promise<UpgradeReport> {
  const findings = await allFindings(context);
  const { flagged, kept } = await flaggedDefinitions(context);
  return {
    move: [
      ...flagged.map(
        definition =>
          `the Schema Builder definition "${definition.slug}" (${definition.registry}): \`localized\` taken off its repeaters, groups and field groups${definition.keeps.length > 0 ? ` other than ${definition.keeps.map(name => `"${name}"`).join(", ")}` : ""}, whose fields inside say what is translated`
      ),
      ...findings
        .filter(found => found.convert.length > 0)
        .map(
          found =>
            `${fieldLabel(found.target)}: ${found.convert.length} document(s) to one structure in every language, each language keeping its own text by row`
        ),
    ],
    conflicts: refusalsOf(findings),
    check: kept.map(each => keptLine(each, true)),
  };
}
