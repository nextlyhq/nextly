/**
 * The text of a component placed at the top level of a document, as the component's own tables
 * keep it: what the source of such a text is, read and kept by the same paths its records name.
 *
 * A top-level component's instances are rows of their own tables, and each language's text of an
 * instance is on that component's companion row for the instance, keyed by the instance's id. Its
 * paths are the document field's, the instance's id, and the way down inside the instance
 * (`hero.title`, `sections#<instance id>.caption`), exactly as the provenance of such a text is
 * kept. Empty for a component whose companion is not there to read, as the read of one is.
 *
 * @experimental
 *
 * @module domains/i18n/provenance/component-source-text
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { getService } from "../../../di";
import { STORAGE_FORMAT } from "../../../schemas/storage-format";
import { addressableFields } from "../../../shared/addressable-fields";
import { extractFieldGroupReferences } from "../../field-groups/storage/field-group-field-type";
import { overlayTexts } from "../pipeline/document-texts";
import { unitProvenancePath } from "../pipeline/unit-address";
import { buildCompanionSchema } from "../runtime/companion-io";
import type { CompanionReadiness } from "../runtime/companion-readiness";
import type {
  SharedStructureShape,
  StructuredField,
} from "../shared-structure";

import type { SourceReader, StoredSourceValue } from "./source-text";
import { valueFingerprint, writtenValueOf } from "./value-fingerprint";

/** One component table a field's instances are read from. */
interface ComponentTable {
  /** The instances' own table. */
  tableName: string;
  /** Its companion, where each language's text of an instance is. */
  companionTableName: string;
  /** The companion's columns, by field name, each with whether its storage is JSON. */
  columns: readonly { name: string; column: string; json: boolean }[];
}

/** One component field of the document's own, with the shape it translates by. */
interface ComponentTexts {
  /** The document field's name, which every path of its texts begins with. */
  field: string;
  shape: SharedStructureShape;
  /** The component tables its instances are read from: one per placed slug that keeps text. */
  tables: readonly ComponentTable[];
}

/** What a reader of a document's top-level component text is given. */
interface ComponentReaderArgs {
  adapter: DrizzleAdapter;
  /**
   * The write's transaction, which a read inside it reads through, so it sees the rows the write
   * put down before it commits; the pool where none is given.
   */
  executor?: Parameters<DrizzleAdapter["select"]>[2];
  /** The document's row id, whose instances are read. */
  entryId: string;
  /** The document's own table, which each instance names. */
  parentTable: string;
  /** The entity's own fields, the component fields among them. */
  fields: readonly unknown[];
  /** Each component field's shape, as {@link componentFieldShapesOf} read it. */
  shapes: ReadonlyMap<string, SharedStructureShape>;
  /**
   * Whether a component's companion is physically there, by its name: remembered where the
   * caller resolved it before its transaction opened, resolved here where one runs outside.
   */
  readiness: (
    companionTableName: string
  ) => CompanionReadiness | undefined | Promise<CompanionReadiness | undefined>;
}

/**
 * Reads a language's own text of the document's top-level components, by the path each record
 * keeps, through `executor` the way the write sees it. One read per language, asked once. Each
 * component's companion is taken only where `readiness` says it is there, as a write asks the
 * readiness it resolved before its transaction opened.
 */
export function componentSourceReaderOf(
  args: ComponentReaderArgs
): SourceReader {
  const byLocale = new Map<
    string,
    Promise<ReadonlyMap<string, StoredSourceValue>>
  >();
  return locale => {
    let values = byLocale.get(locale);
    if (values === undefined) {
      values = readComponentTexts(args, locale);
      byLocale.set(locale, values);
    }
    return values;
  };
}

/** The field of `fields` named `name`, as a structured field, or undefined. */
function fieldNamed(
  fields: readonly unknown[],
  name: string
): StructuredField | undefined {
  return fields.find(
    (each): each is StructuredField =>
      typeof each === "object" &&
      each !== null &&
      (each as { name?: unknown }).name === name
  );
}

/**
 * The table a component's instances are read from, with its companion: undefined for a slug the
 * registry does not hold, or one whose companion `readiness` does not say is there.
 */
async function componentTableOf(
  args: Pick<ComponentReaderArgs, "adapter" | "readiness" | "executor">,
  slug: string
): Promise<ComponentTable | undefined> {
  // Read on the write's transaction, where one is open, as the instances and their rows are.
  const meta = await getService("fieldGroupRegistryService").getComponentBySlug(
    slug,
    args.executor
  );
  if (meta === null) return undefined;
  const companion = buildCompanionSchema({
    slug: meta.slug,
    tableName: meta.tableName,
    fields: meta.fields as Parameters<typeof buildCompanionSchema>[0]["fields"],
    dialect: args.adapter.dialect,
    status: false,
  });
  if (companion === null) return undefined;
  if ((await args.readiness(companion.companionTableName)) !== "ready") {
    return undefined;
  }
  return {
    tableName: meta.tableName,
    companionTableName: companion.companionTableName,
    columns: companion.localizedFields.map(ref => ({
      name: ref.name,
      column: ref.column,
      json: ref.json === true,
    })),
  };
}

/** The component fields of `args` that have a shape, each with the tables its texts are read from. */
async function componentTextsOf(
  args: Pick<
    ComponentReaderArgs,
    "adapter" | "fields" | "shapes" | "readiness" | "executor"
  >
): Promise<ComponentTexts[]> {
  const out: ComponentTexts[] = [];
  // The shapes were read through a group with no name (`componentFieldShapesOf`),
  // so the definitions are looked up through it too: the placement it holds is
  // stored where the group sits, and is named in the flattened fields, never in
  // the top-level ones.
  const addressable = addressableFields(args.fields);
  for (const [field, shape] of args.shapes) {
    const def = fieldNamed(addressable, field);
    if (def === undefined) continue;
    const { single, many } = extractFieldGroupReferences(def);
    const slugs = many ?? (single === undefined ? [] : [single]);
    const tables: ComponentTable[] = [];
    for (const slug of slugs) {
      const table = await componentTableOf(args, slug);
      if (table !== undefined) tables.push(table);
    }
    if (tables.length > 0) out.push({ field, shape, tables });
  }
  return out;
}

/**
 * The instances the document holds in `field` in `table`, by their saved ids: the key each
 * language's text of one is filed by, so a reorder never moves a text.
 */
async function instanceIdsOf(
  args: Pick<
    ComponentReaderArgs,
    "adapter" | "executor" | "entryId" | "parentTable"
  >,
  table: ComponentTable,
  field: string
): Promise<(string | number)[]> {
  const instances = await args.adapter.select<{ id: unknown }>(
    table.tableName,
    {
      columns: ["id"],
      where: {
        and: [
          {
            column: STORAGE_FORMAT.columns.parentId,
            op: "=",
            value: args.entryId,
          },
          {
            column: STORAGE_FORMAT.columns.parentTable,
            op: "=",
            value: args.parentTable,
          },
          {
            column: STORAGE_FORMAT.columns.parentField,
            op: "=",
            value: field,
          },
        ],
      },
    },
    args.executor
  );
  return instances
    .map(row => row.id)
    .filter(
      (id): id is string | number =>
        typeof id === "string" || typeof id === "number"
    );
}

/**
 * One instance's text as the companion holds it: each field's own value by name, a column whose
 * storage is JSON read back to the value it encodes, plain text as the text it is —
 * `parsedValue` would take "meta" for nothing, and a plain text that reads as JSON (`[1, 2]`)
 * would lose the fingerprint it was saved with.
 */
function instanceLevelOf(
  row: Record<string, unknown>,
  columns: ComponentTable["columns"]
): Record<string, unknown> {
  const level: Record<string, unknown> = {};
  for (const column of columns) {
    level[column.name] = writtenValueOf(row[column.column], column.json);
  }
  return level;
}

/** Files each text of one instance's `level` into `out`, by its record's path. */
function addInstanceTexts(
  out: Map<string, StoredSourceValue>,
  texts: ComponentTexts,
  id: string | number,
  level: Record<string, unknown>
): void {
  // A computed key takes the id's own string or number, which the
  // overlay is filed by, as a row's text is.
  const overlay = texts.shape.kind === "repeater" ? { [id]: level } : level;
  // An instance of a dynamic zone is read by every type's fields together, as the
  // overlay texts of a container's rows are.
  for (const [address, value] of overlayTexts(
    texts.field,
    overlay,
    texts.shape
  )) {
    out.set(unitProvenancePath(address), {
      value,
      fingerprint: valueFingerprint(value),
      readsBack: true,
    });
  }
}

/** The text of every instance of `args`' components in `locale`, by its record's path. */
async function readComponentTexts(
  args: ComponentReaderArgs,
  locale: string
): Promise<ReadonlyMap<string, StoredSourceValue>> {
  const out = new Map<string, StoredSourceValue>();
  for (const texts of await componentTextsOf(args)) {
    for (const table of texts.tables) {
      const ids = await instanceIdsOf(args, table, texts.field);
      if (ids.length === 0) continue;
      const rows = await args.adapter.select<Record<string, unknown>>(
        table.companionTableName,
        {
          columns: ["_parent", ...table.columns.map(column => column.column)],
          where: {
            and: [
              { column: "_parent", op: "IN", value: ids },
              { column: "_locale", op: "=", value: locale },
            ],
          },
        },
        args.executor
      );
      for (const row of rows) {
        const id = row._parent;
        if (id === null || id === undefined) continue;
        addInstanceTexts(
          out,
          texts,
          id as string | number,
          instanceLevelOf(row, table.columns)
        );
      }
    }
  }
  return out;
}
