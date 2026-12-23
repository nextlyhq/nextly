/**
 * Recording where a Single's translated values came from, on the write's own transaction: the
 * values a translation row stores are keyed by column, and are recorded by field name.
 *
 * @experimental Until per-field provenance is complete.
 *
 * @module domains/singles/services/single-provenance
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import type { RequestActor } from "../../../auth/request-actor";
import {
  transactionTableProbe,
  type DashboardLogger,
} from "../../dashboard/table-presence";
import { COMPANION_UPDATED_AT_COLUMN } from "../../i18n/companion-columns";
import { stampBehindOf } from "../../i18n/companion-join";
import {
  forgetRemovedRowsSuggestions,
  translationSuggestionsPresent,
} from "../../i18n/pipeline/suggestion-rows";
import { componentSourceReaderOf } from "../../i18n/provenance/component-source-text";
import {
  type FieldGroupsOfWrite,
  languageBehindWithFieldGroups,
  withFieldGroupsLeftOut,
} from "../../i18n/provenance/field-groups-left-out";
import type { ProvenanceClaims } from "../../i18n/provenance/provenance-claims";
import {
  clearsContainer,
  copySourceRevisions,
  forgetRemovedRowsProvenance,
  recordUnrecordedBehind,
  recordWrittenValues,
  translationProvenancePresent,
} from "../../i18n/provenance/record-provenance";
import {
  composedSourceReaderOf,
  sourceReaderOf,
  translationSourcesPresent,
  type SourcePruning,
  type TranslatedColumn,
  type WriteSources,
} from "../../i18n/provenance/source-text";
import {
  type CompanionSchema,
  pruneOverlaysOfRemovedRows,
  type SharedStructureWritten,
  withStructuresBefore,
} from "../../i18n/runtime/companion-io";
import {
  cachedCompanionColumn,
  cachedCompanionReadiness,
} from "../../i18n/runtime/companion-readiness";
import {
  componentFieldShapesOf,
  withComponentShapes,
} from "../../i18n/runtime/component-shapes";
import {
  assembleStoredValue,
  type SharedStructureShape,
} from "../../i18n/shared-structure";
import type { SelectsRows } from "../../versions/document-revision";
import { VersionsRepository } from "../../versions/versions-repository";

/** What recording needs of the service writing. */
export interface SingleProvenanceDeps {
  adapter: DrizzleAdapter;
  logger?: DashboardLogger;
  /** The site's default language, or none for a site without languages. */
  defaultLocale: string | undefined;
}

/** One write of a Single's translated values. */
export interface SingleProvenanceWrite {
  slug: string;
  entryId: string;
  locale: string;
  /**
   * The values written, keyed by column: for a repeater or group with one structure in every
   * language, the language's overlay, read with its structure from `structures`.
   */
  values: Readonly<Record<string, unknown>>;
  /**
   * The structures the same write put on the main row, keyed by column, which a container's
   * overlay in `values` is the language's text of. Absent, a container's overlay is recorded as
   * it is, and no text inside it.
   */
  structures?: Readonly<Record<string, unknown>>;
  /**
   * The Single's translated fields: each one's column, whether its storage is JSON, and the
   * shape of a container with one structure in every language.
   */
  localizedFields: readonly TranslatedColumn[];
  /** The Single's translation table, which holds each language's counter. */
  languagesTable?: string;
  /**
   * The Single's own row's revision as the write read it, before the write moved it. A Single
   * whose translated values keep no translation table — its only text is a top-level component's —
   * counts every language on that row, so a copy's `sourceRevision` is compared with it where
   * `languagesTable` names none.
   */
  ownRevision?: number;
  /**
   * That table as it is read, for the values the translations written are made from. A write in
   * the default language, which is made from no other, names none.
   */
  companionTable?: unknown;
  savedBy: RequestActor;
  claims?: ProvenanceClaims;
  partState?: "live" | "draft";
  /** The write puts the language's held draft live: the draft's record moves with it. */
  promotesDraft?: boolean;
  /**
   * The Single's own component fields the write lifts off its patch, keyed by name, and the
   * patch's fields: their text is recorded by its own path like a container's is, though it is
   * kept in the components' own tables, with each field's shape read here.
   */
  componentWrite?: {
    data: Record<string, unknown>;
    fields: readonly unknown[];
    /**
     * The patch's own component values, where `data` holds the draft the patch merged into: a
     * container's claim reaches only the texts the patch itself gives, so one it leaves out
     * keeps the record it has, as its value stays what it was.
     */
    given?: Record<string, unknown>;
  };
  /** The Single's own table, which a top-level component's instances name. */
  parentTable?: string;
}

/**
 * Whether provenance is recorded on `tx`: the table is there, asked on the transaction's own
 * connection (see `translationProvenancePresent`).
 */
export function singleProvenanceRecorded(
  deps: Pick<SingleProvenanceDeps, "adapter" | "logger">,
  tx: TransactionContext
): Promise<boolean> {
  return translationProvenancePresent(
    deps.adapter,
    deps.logger,
    transactionTableProbe(deps.adapter, tx)
  );
}

/**
 * The rows `written` removed from a Single's repeater or group structure take their translations
 * with them, in every language, on `tx`: each language's overlay pruned
 * (`pruneOverlaysOfRemovedRows`), and every language's suggestions for and record of those rows
 * forgotten. The one way every write of a Single's live structure drops a removed row's text: a
 * save, a field rewrite and a publish of every language alike.
 */
export async function dropRemovedRowsText(
  deps: Pick<SingleProvenanceDeps, "adapter" | "logger">,
  tx: TransactionContext,
  args: {
    slug: string;
    entryId: string;
    companion: Pick<CompanionSchema, "table" | "companionTableName">;
    written: SharedStructureWritten[];
    /** The main row before the write, which tells a component instance that changed type. */
    before?: Readonly<Record<string, unknown>>;
    /** The languages whose overlay the write put down itself. */
    writtenLocales?: readonly string[];
  }
): Promise<void> {
  await pruneOverlaysOfRemovedRows(tx, deps.adapter.dialect, {
    companionTable: args.companion.table,
    companionTableName: args.companion.companionTableName,
    parentId: args.entryId,
    written: withStructuresBefore(args.written, args.before),
    writtenLocales: args.writtenLocales,
  });
  await forgetRemovedSingleRows(deps, tx, args, args.written);
}

/**
 * Whether the source text translations are made from is kept on `tx`: the table is there, asked
 * as {@link singleProvenanceRecorded} asks for its own.
 */
function singleSourceTextKept(
  deps: Pick<SingleProvenanceDeps, "adapter" | "logger">,
  tx: TransactionContext
): Promise<boolean> {
  return translationSourcesPresent(
    deps.adapter,
    deps.logger,
    transactionTableProbe(deps.adapter, tx)
  );
}

/** Whether suggestions, which name the text too, are kept on `tx`, asked as its table is. */
export function singleSuggestionsKept(
  deps: Pick<SingleProvenanceDeps, "adapter" | "logger">,
  tx: TransactionContext
): Promise<boolean> {
  return translationSuggestionsPresent(
    deps.adapter,
    deps.logger,
    transactionTableProbe(deps.adapter, tx)
  );
}

/** What source text nothing names any more is removed through on `tx`. */
export async function singleSourcePruning(
  deps: Pick<SingleProvenanceDeps, "adapter" | "logger">,
  tx: TransactionContext
): Promise<SourcePruning | undefined> {
  return (await singleSourceTextKept(deps, tx))
    ? { db: tx, suggestionsKept: await singleSuggestionsKept(deps, tx) }
    : undefined;
}

/**
 * Forgets, in every language, the suggestions for and the record of each row a Single's write
 * removed from the structures it put on the main row, or each instance it removed from a top-level
 * component field, on its transaction.
 */
async function forgetRemovedSingleRows(
  deps: Pick<SingleProvenanceDeps, "adapter" | "logger">,
  tx: TransactionContext,
  single: { slug: string; entryId: string },
  written: readonly (Pick<
    SharedStructureWritten,
    "field" | "structure" | "shape"
  > & {
    /** Set for a placed component's field: see `forgetRemovedRowsProvenance`. */
    clearedRemoves?: boolean;
  })[]
): Promise<void> {
  if (written.length === 0) return;
  const document = {
    scopeKind: "single" as const,
    scopeSlug: single.slug,
    entryId: single.entryId,
  };
  if (await singleSuggestionsKept(deps, tx)) {
    await forgetRemovedRowsSuggestions(tx, document, written, () =>
      new VersionsRepository(tx).findAllWorkingDrafts(document)
    );
  }
  if (!(await singleProvenanceRecorded(deps, tx))) return;
  await forgetRemovedRowsProvenance(
    tx,
    document,
    written,
    await singleSourcePruning(deps, tx)
  );
}

/**
 * Where a Single's write reads the values its translations are made from, and keeps them, on its
 * transaction; none for a write in the default language.
 */
async function singleWriteSources(
  deps: SingleProvenanceDeps,
  tx: TransactionContext,
  write: SingleWrittenLanguage,
  /** The component fields the write sent, whose source text is read beside the translation row's. */
  componentFields?: {
    shapes: ReadonlyMap<string, SharedStructureShape>;
    fields: readonly unknown[];
  }
): Promise<WriteSources | undefined> {
  if (write.locale === deps.defaultLocale) return undefined;
  // A top-level component's text is read from the components' own tables, keyed by the
  // instance's id: its readiness is the one this write resolved for each component, as the
  // Single's companion's is.
  const componentReader =
    write.parentTable !== undefined &&
    componentFields !== undefined &&
    componentFields.shapes.size > 0
      ? componentSourceReaderOf({
          adapter: deps.adapter,
          executor: tx.getDrizzle(),
          entryId: write.entryId,
          parentTable: write.parentTable,
          fields: componentFields.fields,
          shapes: componentFields.shapes,
          readiness: name => cachedCompanionReadiness(deps.adapter, name),
        })
      : undefined;
  // A Single whose only text is its components' has no translation table: its components' text
  // is the whole of what it is made from.
  if (
    write.companionTable === undefined ||
    write.languagesTable === undefined
  ) {
    return componentReader === undefined
      ? undefined
      : {
          db: tx,
          kept: await singleSourceTextKept(deps, tx),
          suggestionsKept: await singleSuggestionsKept(deps, tx),
          read: componentReader,
        };
  }
  return {
    db: tx,
    kept: await singleSourceTextKept(deps, tx),
    suggestionsKept: await singleSuggestionsKept(deps, tx),
    read: composedSourceReaderOf(
      sourceReaderOf({
        db: tx.getDrizzle(),
        companion: {
          table: write.companionTable,
          // Component placements resolved, so a container the write left out reads its
          // component text beside its own: this recovery moves the stamp that judges it.
          localizedFields: await withComponentShapes(
            write.localizedFields,
            tx.getDrizzle()
          ),
        },
        // Remembered, never resolved here: the write resolved it, and a probe of
        // a missing table aborts a PostgreSQL transaction.
        readiness: cachedCompanionReadiness(deps.adapter, write.languagesTable),
        entryId: write.entryId,
      }),
      componentReader
    ),
  };
}

/** What of a write of a Single says which language it writes, of what, and where. */
type SingleWrittenLanguage = Pick<
  SingleProvenanceWrite,
  | "slug"
  | "entryId"
  | "locale"
  | "values"
  | "localizedFields"
  | "languagesTable"
  | "companionTable"
  | "parentTable"
>;

/**
 * Before a live write of one language of a Single moves its stamp: each value of that language from
 * before origins were recorded, which the write gives no value, is recorded as made from a source
 * that has since changed, where the stamp says the language is behind (`recordUnrecordedBehind`),
 * as a collection's write records them, a group or repeater by each of its texts, and a top-level
 * field group the write gives no value by each of its texts too (`fieldGroups`), read from its own
 * tables. Nothing is recorded for a site without languages, or until the table is there.
 *
 * @experimental
 */
export async function recordSingleUnrecordedBehind(
  deps: SingleProvenanceDeps,
  tx: TransactionContext,
  write: SingleWrittenLanguage,
  /** The Single's fields and the write's field group values; absent, no field group is pinned. */
  fieldGroups?: FieldGroupsOfWrite
): Promise<void> {
  const { defaultLocale } = deps;
  if (defaultLocale === undefined || write.locale === defaultLocale) return;
  const companionTableName = write.languagesTable;
  if (companionTableName === undefined) return;
  if (!(await singleProvenanceRecorded(deps, tx))) return;
  // The stamp is asked only of a table known to carry its column. A write
  // into one made before the column gives no stamp of its own, and a
  // question naming the column would fail the write. Whether it is there is
  // settled before the write's transaction, as readiness is; here only the
  // remembered verdict is read.
  if (
    cachedCompanionColumn(
      deps.adapter,
      companionTableName,
      COMPANION_UPDATED_AT_COLUMN
    ) !== true
  ) {
    return;
  }
  const own = await singleWriteSources(deps, tx, write);
  if (own === undefined) return;
  // The top-level field groups the write gives no value, read from their own tables beside the
  // translation row: their texts are judged by the stamp this write moves, as the containers' are.
  const leftOut =
    fieldGroups === undefined
      ? { containers: [], sources: own }
      : await withFieldGroupsLeftOut({
          adapter: deps.adapter,
          executor: tx.getDrizzle(),
          entryId: write.entryId,
          fieldGroups,
          sources: own,
        });
  const scope = { scopeKind: "single" as const, scopeSlug: write.slug };
  await recordUnrecordedBehind({
    document: { ...scope, entryId: write.entryId },
    locale: write.locale,
    defaultLocale,
    // A container is not read whole: each of its texts is recorded by its own
    // path.
    fields: write.localizedFields
      .filter(
        field =>
          field.sharedStructure === undefined &&
          !Object.hasOwn(write.values, field.column)
      )
      .map(field => field.name),
    containers: [
      ...write.localizedFields
        .filter(
          field =>
            field.sharedStructure !== undefined &&
            !Object.hasOwn(write.values, field.column)
        )
        .map(field => field.name),
      ...leftOut.containers,
    ],
    sources: leftOut.sources,
    behindOf: () => {
      const ownBehind = () =>
        stampBehindOf(tx.getDrizzle(), {
          companionTableName,
          dialect: deps.adapter.dialect,
          entryId: write.entryId,
          locale: write.locale,
          defaultLocale,
          scope,
        });
      // A Single with field groups is judged with their stamps beside its own row's, as its
      // badges and the stale tab judge it.
      return fieldGroups === undefined
        ? ownBehind()
        : languageBehindWithFieldGroups({
            adapter: deps.adapter,
            executor: tx.getDrizzle(),
            companionTableName,
            entryId: write.entryId,
            locale: write.locale,
            defaultLocale,
            scope,
            fieldGroups,
            ownBehind,
          });
    },
  });
}

/**
 * Records where the translated values one write of a Single put down came from (`recordWrittenValues`),
 * on its transaction. Nothing is recorded for a site without languages, or until the table is there.
 *
 * @experimental
 */
export async function recordSingleProvenance(
  deps: SingleProvenanceDeps,
  tx: TransactionContext,
  write: SingleProvenanceWrite
): Promise<void> {
  if (deps.defaultLocale === undefined) return;
  if (!(await singleProvenanceRecorded(deps, tx))) return;
  const fieldOf = new Map(
    write.localizedFields.map(field => [field.column, field])
  );
  const values: Record<string, unknown> = {};
  const shapes = new Map<string, SharedStructureShape>();
  for (const [column, value] of Object.entries(write.values)) {
    const field = fieldOf.get(column);
    if (field === undefined) continue;
    // A container with one structure is recorded as written, its structure with this language's
    // text on it, as a collection's write records it: its rows are what each row's record names.
    const structures = write.structures;
    const key = [column, field.name].find(
      name => structures !== undefined && Object.hasOwn(structures, name)
    );
    if (field.sharedStructure === undefined || key === undefined) {
      values[field.name] = value;
      continue;
    }
    shapes.set(field.name, field.sharedStructure);
    values[field.name] = assembleStoredValue(
      structures?.[key],
      value === null || value === undefined ? [] : [value],
      field.sharedStructure
    );
  }
  // A component field the write sent is recorded as a container is: each text inside its
  // instances by its own path. The shapes are read here, on the write's own connection, as the
  // containers' are; a field with no text to translate has none.
  let componentFields:
    | {
        shapes: ReadonlyMap<string, SharedStructureShape>;
        fields: readonly unknown[];
        /**
         * The fields written as a patch of their stored instances. An explicit clear of a
         * component field is not a patch: it removes what the field held.
         */
        patched: ReadonlySet<string>;
      }
    | undefined;
  // The patch's own component values, where the draft's are what the write records: a
  // container's claim reaches only the texts the patch gives.
  let givenValues: Record<string, unknown> | undefined;
  if (write.componentWrite !== undefined) {
    const componentShapes = await componentFieldShapesOf(
      write.componentWrite.fields,
      tx.getDrizzle()
    );
    const componentValues: Record<string, unknown> = {};
    const given: Record<string, unknown> = {};
    const patched = new Set<string>();
    for (const [field, shape] of componentShapes) {
      if (write.componentWrite.data[field] === undefined) continue;
      shapes.set(field, shape);
      componentValues[field] = write.componentWrite.data[field];
      if (write.componentWrite.given?.[field] !== undefined) {
        given[field] = write.componentWrite.given[field];
      }
      if (!clearsContainer(write.componentWrite.data[field], shape)) {
        patched.add(field);
      }
    }
    if (Object.keys(given).length > 0) givenValues = given;
    if (Object.keys(componentValues).length > 0) {
      Object.assign(values, componentValues);
      componentFields = {
        shapes: new Map(
          [...componentShapes].filter(([field]) => field in componentValues)
        ),
        fields: write.componentWrite.fields,
        patched,
      };
    }
  }
  await recordWrittenValues(tx, {
    scopeKind: "single",
    scopeSlug: write.slug,
    entryId: write.entryId,
    locale: write.locale,
    partState: write.partState ?? "live",
    values,
    shapes,
    // A component's instances are written as a patch of the stored ones: a text left out of
    // one is stored as it was.
    patchedContainers: new Set(
      componentFields === undefined ? [] : componentFields.patched
    ),
    // A component's text is kept in the components' own tables, which the Single's own row's
    // revision covers: a copy of one is judged against that revision, not against the languages'
    // counters a component-only save leaves where they were.
    componentFields: new Set(
      componentFields === undefined ? [] : componentFields.shapes.keys()
    ),
    // The patch's own component values, where the draft's are what the write records: a
    // container's claim reaches only the texts the patch gives.
    givenValues,
    // Each language's counter as it stands, for a copy to be judged against the version of its
    // source it says it read.
    languageRevisions: await copySourceRevisions(tx.getDrizzle<SelectsRows>(), {
      dialect: deps.adapter.dialect,
      languagesTable: write.languagesTable ?? null,
      entryId: write.entryId,
      claims: write.claims,
    }),
    ownRevision: write.ownRevision,
    jsonFields: new Set(
      write.localizedFields
        .filter(field => field.json === true)
        .map(field => field.name)
    ),
    promotesDraft: write.promotesDraft,
    defaultLocale: deps.defaultLocale,
    savedBy: write.savedBy,
    claims: write.claims,
    sources: await singleWriteSources(deps, tx, write, componentFields),
  });
  // An instance the write removed from a component field goes in every language with its rows,
  // so its text's records and suggestions go with it. A held edit writes no component rows: the
  // instance stays live, and so do its records, until the draft is published.
  if (
    componentFields !== undefined &&
    write.componentWrite !== undefined &&
    write.partState !== "draft"
  ) {
    const data = write.componentWrite.data;
    await forgetRemovedSingleRows(
      deps,
      tx,
      { slug: write.slug, entryId: write.entryId },
      [...componentFields.shapes].map(([field, shape]) => ({
        field,
        structure: data[field],
        shape,
        // A component field written as `null` is an instance the write removed.
        clearedRemoves: true,
      }))
    );
  }
}
