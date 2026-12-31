/**
 * The components and many-to-many rows an entry has stored, read in chunks and batched, and
 * which of them go live with it.
 */

import type { FieldDefinition } from "@nextly/schemas/dynamic-collections";

import { isFieldGroupField } from "../../../../collections/fields/guards";
import type { FieldConfig } from "../../../../collections/fields/types";
import { NextlyError } from "../../../../errors";
import type {
  CollectionRelationshipService,
  RelationshipDbExecutor,
} from "../../../../services/collections/collection-relationship-service";
import type { FieldGroupDataService } from "../../../../services/field-groups/field-group-data-service";
import type { SharedStructureWritten } from "../../../i18n/runtime/companion-io";
import { sameSharedStructure } from "../../../i18n/shared-structure";
import { mergeComponentPatches } from "../../../versions/draft-components";
import type { ComponentSchemas } from "../../../versions/restore-snapshot";

/**
 * A collection document's components and junction many-to-many relationships,
 * as a publish judges them.
 *
 * Neither sits on the document's row: a component's values live in tables of
 * its own, and a many-to-many relationship in a junction. A publish judges the
 * stored row in update mode, where an absent key is not judged, so a document
 * built from the row and its translations alone put a required component or
 * relationship missing from storage live unchecked. These are read as stored,
 * every such field with a key of its own, and the write's own values laid over
 * them.
 *
 * Read for many documents at once where a publish judges many: a batch, a bulk
 * publish, a release's readiness. One read per field for the whole batch,
 * never one per document.
 */

/** A document's top-level component values and many-to-many ids, as stored. */
export interface StoredRelations {
  components: Record<string, unknown>;
  manyToMany: Record<string, string[]>;
}

/**
 * How a batch's stored relations are read, on the connection the judgement
 * runs on: components in a language, many-to-many ids the same in every one.
 */
export interface StoredRelationsLoad {
  components(
    entryIds: readonly string[],
    language: string | undefined
  ): Promise<Map<string, Record<string, unknown>>>;
  manyToMany(
    entryIds: readonly string[]
  ): Promise<Map<string, Record<string, string[]>>>;
}

/**
 * Ids per statement. Each id binds one parameter, and SQLite's default limit of
 * 999 is the lowest across the supported dialects, so a larger batch is read
 * in several statements: the size the versions repository deletes in.
 */
const RELATION_READ_CHUNK = 500;

/** `read` over `ids` in statement-sized runs, its answers merged. */
async function inChunks<T>(
  ids: readonly string[],
  read: (chunk: readonly string[]) => Promise<Map<string, T>>
): Promise<Map<string, T>> {
  const all = new Map<string, T>();
  for (let at = 0; at < ids.length; at += RELATION_READ_CHUNK) {
    for (const [id, value] of await read(
      ids.slice(at, at + RELATION_READ_CHUNK)
    )) {
      all.set(id, value);
    }
  }
  return all;
}

/**
 * The stored relations of a batch of one collection's documents, read for all
 * of them the first time any is asked for: the components once per language
 * asked for, the many-to-many ids once. A document outside the batch is read
 * on its own.
 *
 * The relations are only for reads on the pool, which judge ahead of any
 * lock. A judgement on a transaction holds the lock of the one row it judges,
 * so the other rows' relations read with it could still change before the
 * transaction locks them; it reads its own row's alone (`storedRelationsOf`).
 *
 * @internal
 */
/**
 * The keys of `payload` holding a repeater's or group's structure written exactly as `stored`
 * holds it (`sameSharedStructure`): the structure a save of the text inside left as it was, which
 * changes nothing the main row's version covers. Each found under its field name or its column,
 * as the write and the stored row spell it. The one test both the single-entry and the batch
 * update leave such a structure out of the main row's write by.
 */
export function unchangedStructureKeys(
  payload: Record<string, unknown>,
  written: readonly SharedStructureWritten[],
  stored: Record<string, unknown> | undefined
): string[] {
  const keys: string[] = [];
  for (const { field, column } of written) {
    const key = Object.hasOwn(payload, field)
      ? field
      : Object.hasOwn(payload, column)
        ? column
        : null;
    if (key === null || stored === undefined) continue;
    const before = Object.hasOwn(stored, field)
      ? stored[field]
      : stored[column];
    if (sameSharedStructure(payload[key], before)) keys.push(key);
  }
  return keys;
}

export class GoingLiveRelationsBatch {
  private readonly entryIds: readonly string[];
  private readonly components = new Map<
    string,
    Promise<Map<string, Record<string, unknown>>>
  >();
  private manyToMany:
    | Promise<Map<string, Record<string, string[]>>>
    | undefined;
  private readonly definitions = new Map<
    string,
    Promise<FieldConfig[] | null>
  >();

  constructor(entryIds: readonly string[]) {
    this.entryIds = [...new Set(entryIds)];
  }

  /**
   * Whether this batch holds `entryId` and nothing else: the row a
   * transaction has locked, whose relations no other writer can change under
   * it, so every judgement in that transaction may share the batch's reads.
   */
  holdsOnly(entryId: string): boolean {
    return this.entryIds.length === 1 && this.entryIds[0] === entryId;
  }

  /**
   * A component's own fields, read once for the batch through `read`: a
   * batch writes documents, not definitions, so every document is judged
   * against the same ones. Unlike the relations, safe to share on a
   * transaction too, which locks rows, not definitions.
   */
  componentFields(
    slug: string,
    read: () => Promise<FieldConfig[] | null>
  ): Promise<FieldConfig[] | null> {
    let found = this.definitions.get(slug);
    if (found === undefined) {
      found = read();
      this.definitions.set(slug, found);
    }
    return found;
  }

  /**
   * One document's stored components in `language` alone, through `load`, shared with the batch
   * as `read` shares them; its many-to-many ids are left to `read`, so a reader wanting only the
   * components never fills the batch's many-to-many read with what it did not ask for.
   */
  async readComponents(
    entryId: string,
    language: string | undefined,
    load: Pick<StoredRelationsLoad, "components">
  ): Promise<Record<string, unknown>> {
    if (!this.entryIds.includes(entryId)) {
      return (await load.components([entryId], language)).get(entryId) ?? {};
    }
    // `undefined` is the default resolution, a language of its own here.
    const key = language === undefined ? "" : `:${language}`;
    let components = this.components.get(key);
    if (components === undefined) {
      components = load.components(this.entryIds, language);
      this.components.set(key, components);
    }
    return (await components).get(entryId) ?? {};
  }

  /**
   * One document's stored relations, its components in `language` through `readComponents`, and
   * its many-to-many ids, which this reader alone loads, once for the batch. The two reads are
   * awaited in turn, one statement at a time on the connection they run on.
   */
  async read(
    entryId: string,
    language: string | undefined,
    load: StoredRelationsLoad
  ): Promise<StoredRelations> {
    const components = await this.readComponents(entryId, language, load);
    if (!this.entryIds.includes(entryId)) {
      return {
        components,
        manyToMany: (await load.manyToMany([entryId])).get(entryId) ?? {},
      };
    }
    this.manyToMany ??= load.manyToMany(this.entryIds);
    return {
      components,
      manyToMany: (await this.manyToMany).get(entryId) ?? {},
    };
  }
}

/**
 * The batch a judgement of one entry reads its stored relations through. Off
 * a transaction, the batch it is judged with, read ahead of any lock. On a
 * transaction, that batch only where it holds this entry alone, which the
 * transaction has locked, so every language judged in it reads the entry's
 * relations once; a batch holding any other entry is never shared there,
 * since those rows are not locked yet and another writer could change them
 * before the transaction reaches them. Otherwise a batch of its own.
 *
 * @internal
 */
export function relationsBatchFor(args: {
  entryId: string;
  onTransaction: boolean;
  shared: GoingLiveRelationsBatch | undefined;
}): GoingLiveRelationsBatch {
  const { shared } = args;
  const sharable =
    shared !== undefined &&
    (!args.onTransaction || shared.holdsOnly(args.entryId));
  return sharable ? shared : new GoingLiveRelationsBatch([args.entryId]);
}

/** What reading a batch's stored relations needs. */
interface StoredRelationsRead {
  entryIds: readonly string[];
  collectionName: string;
  /** The collection's resolved table: a custom `dbName` is not the slug's. */
  parentTable: string;
  fields: readonly FieldDefinition[];
  manyToManyFields: readonly FieldDefinition[];
  /**
   * The transaction's executor, where the judgement runs inside one; absent
   * on the pool, where a component table not yet created reads as empty.
   */
  executor?: unknown;
  fieldGroups:
    | Pick<FieldGroupDataService, "populateComponentDataMany">
    | undefined;
  relationships: Pick<
    CollectionRelationshipService,
    "fetchManyToManyTargetIdsOf"
  >;
}

/**
 * Each document's top-level component values, keyed by document id: one read
 * per component field for every 500 documents. A component missing from
 * storage reads as its empty value (`null` for one, `[]` for a repeatable
 * component or a zone), and a read that fails refuses rather than reading as
 * empty.
 *
 * Refused where the collection has component fields and no field-group
 * service is registered: its components cannot be read, and a document judged
 * without them would go live unchecked.
 */
export async function readStoredComponents(
  args: Omit<StoredRelationsRead, "manyToManyFields" | "relationships"> & {
    /** Read in this language exactly, with no fallback; absent, the default resolution. */
    language: string | undefined;
  }
): Promise<Map<string, Record<string, unknown>>> {
  const componentFields = args.fields.filter(field =>
    isFieldGroupField(field as unknown as FieldConfig)
  );
  if (componentFields.length === 0) return new Map();
  const fieldGroups = args.fieldGroups;
  if (fieldGroups === undefined) {
    throw NextlyError.configuration({
      logMessage:
        "A collection with component fields cannot be published: no field-group service is registered, so its components cannot be read and judged. Boot with the field-group services registered.",
      logContext: {
        collection: args.collectionName,
        fields: componentFields.map(field => field.name),
      },
    });
  }
  return inChunks(args.entryIds, async chunk => {
    const populated = await fieldGroups.populateComponentDataMany({
      entries: chunk.map(id => ({ id })),
      parentTable: args.parentTable,
      fields: args.fields as unknown as FieldConfig[],
      depth: 0,
      strict: true,
      ...(args.executor === undefined ? {} : { executor: args.executor }),
      ...(args.language === undefined
        ? {}
        : { locale: args.language, fallbackLocale: false as const }),
    });
    return new Map(
      populated.map(entry => [
        String(entry.id),
        Object.fromEntries(
          componentFields
            .filter(field => entry[field.name] !== undefined)
            .map(field => [field.name, entry[field.name]])
        ),
      ])
    );
  });
}

/**
 * Each document's many-to-many ids, keyed by document id: one junction read
 * per field for every 500 documents, a document with no links holding `[]`.
 * The ids are every stored one, a target since unpublished included, as the
 * write itself reads them.
 */
export async function readStoredManyToMany(
  args: Omit<StoredRelationsRead, "parentTable" | "fieldGroups">
): Promise<Map<string, Record<string, string[]>>> {
  return inChunks(args.entryIds, async chunk => {
    const byDocument = new Map<string, Record<string, string[]>>(
      chunk.map(id => [id, {}])
    );
    for (const field of args.manyToManyFields) {
      const targets = await args.relationships.fetchManyToManyTargetIdsOf(
        args.collectionName,
        chunk,
        field,
        args.executor as RelationshipDbExecutor | undefined
      );
      for (const [id, links] of byDocument) {
        links[field.name] = targets.get(id) ?? [];
      }
    }
    return byDocument;
  });
}

/** A document's many-to-many ids, each field's that holds a list. */
export function manyToManyValuesIn(
  document: Record<string, unknown>,
  manyToManyFields: readonly FieldDefinition[]
): Record<string, string[]> {
  const values: Record<string, string[]> = {};
  for (const field of manyToManyFields) {
    const value = document[field.name];
    if (Array.isArray(value)) values[field.name] = value.map(String);
  }
  return values;
}

/**
 * The language rules a publish judges in, with a required top-level component
 * enforced for the default language only, as a translated field's `required`
 * is: one finished language can go live while another is incomplete. The
 * validator relaxes `required` for the names it is given outside the default
 * language, so the components' names join the translated fields'.
 */
export function componentsRequiredInDefaultLanguage<
  T extends {
    localizedFieldNames: ReadonlySet<string>;
    enforceLocalizedRequired: boolean;
  },
>(
  context: T,
  fields: readonly FieldDefinition[],
  /**
   * Whether the document differs by language: it has translated fields, or
   * reaches a localized field group, whose values its own translations hold.
   * One that does not is one document in every language, its components as
   * much the default language's as anyone's.
   */
  perLanguage: boolean
): T {
  if (context.enforceLocalizedRequired || !perLanguage) {
    return context;
  }
  const components = fields
    .filter(field => isFieldGroupField(field as unknown as FieldConfig))
    .map(field => field.name);
  if (components.length === 0) return context;
  return {
    ...context,
    localizedFieldNames: new Set([
      ...context.localizedFieldNames,
      ...components,
    ]),
  };
}

/**
 * The values a document goes live with for its components and many-to-many
 * relationships: the stored ones, with the write's own over them. A single
 * component the write patches is merged sub-field by sub-field, as the write
 * merges it; a repeatable component, a zone and a relationship the write
 * names are replaced whole.
 */
export function relationsGoingLive(args: {
  stored: StoredRelations;
  fields: readonly FieldDefinition[];
  componentSchemas: ComponentSchemas | null;
  /** The write's own component values. */
  components: Record<string, unknown>;
  /** The write's own many-to-many ids. */
  manyToMany: Record<string, string[]>;
}): Record<string, unknown> {
  return {
    ...mergeComponentPatches(
      args.stored.components,
      args.components,
      args.fields as unknown as FieldConfig[],
      args.componentSchemas
    ),
    ...args.stored.manyToMany,
    ...args.manyToMany,
  };
}
