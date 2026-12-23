/**
 * The top-level field groups a write of one language gives no value, for the write-time pin
 * (`recordUnrecordedBehind`) to take beside the document's own fields and containers.
 *
 * A field group keeps its text in its own tables, not on the document's translation row, and each
 * text is recorded under the document's field path (`seo#.metaTitle`). A text written before
 * records existed is judged by the language-level stamp, which a save of the document's other
 * fields moves: left out of the pin, it would leave the out-of-date work at that save, though
 * nobody looked at it. So each such field group is named as a container, and its texts are read
 * from the field groups' own tables on the write's transaction.
 *
 * @experimental Until per-field provenance is complete.
 *
 * @module domains/i18n/provenance/field-groups-left-out
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { eq, sql } from "drizzle-orm";

import {
  componentLanguageStale,
  readComponentLanguages,
} from "../companion-join/component-languages";
import type { SelectableDb } from "../companion-join/refs";
import { readEntityStamps } from "../companion-join/translation-status";
import { cachedCompanionReadiness } from "../runtime/companion-readiness";
import { buildCompanionStampTable } from "../runtime/companion-stamp-table";
import { componentFieldShapesOf } from "../runtime/component-shapes";

import { componentSourceReaderOf } from "./component-source-text";
import { stampSourceLocaleSql, type ProvenanceScope } from "./field-status";
import { composedSourceReaderOf, type WriteSources } from "./source-text";

/** The transaction handle a field group's rows are read through. */
type Executor = Parameters<typeof componentSourceReaderOf>[0]["executor"];

/** What a write says of its document's field groups, for the pin to find those it leaves out. */
export interface FieldGroupsOfWrite {
  /** The document's own table, which each field group instance names. */
  parentTable: string;
  /** The entity's own fields, the field groups among them. */
  fields: readonly unknown[];
  /** The write's field group values, by field name; absent where it gives none. */
  given: Readonly<Record<string, unknown>> | undefined;
}

/**
 * The field groups among the entity's fields with text a language keeps its own of that the write
 * holds no value for, and `sources` reading their texts beside the document's own. Nothing changes
 * for an entity with no such field group, or a write that gives every one a value.
 *
 * A field group the write gives a value is left to the write's own record, as a top-level field
 * it gives a value is: the pin is for what the write leaves out.
 *
 * Each field group's translation table is read only where its readiness is already remembered:
 * a probe inside the write's transaction of a table that is not there would abort it on
 * PostgreSQL. One not yet known is read as holding no text, and nothing of it is pinned.
 */
export async function withFieldGroupsLeftOut(args: {
  adapter: DrizzleAdapter;
  /** The write's transaction handle, which the field groups' rows are read through. */
  executor: Executor;
  entryId: string;
  fieldGroups: FieldGroupsOfWrite;
  sources: WriteSources;
}): Promise<{ containers: string[]; sources: WriteSources }> {
  const { parentTable, fields, given } = args.fieldGroups;
  const shapes = new Map(
    [...(await componentFieldShapesOf(fields, args.executor))].filter(
      ([name]) => given?.[name] === undefined
    )
  );
  if (shapes.size === 0) return { containers: [], sources: args.sources };
  const read = componentSourceReaderOf({
    adapter: args.adapter,
    executor: args.executor,
    entryId: args.entryId,
    parentTable,
    fields,
    shapes,
    readiness: name => cachedCompanionReadiness(args.adapter, name),
  });
  return {
    containers: [...shapes.keys()],
    sources: {
      ...args.sources,
      read: composedSourceReaderOf(args.sources.read, read),
    },
  };
}

/**
 * The language a document's language is behind by its language-level stamp, its field groups'
 * stamps weighed beside its own row's, as the badges and the stale tab weigh them
 * (`componentLanguageStale`); `null` where it is not behind. Asked of the pin before the write
 * moves either stamp.
 *
 * The document's own rows are asked first (`ownBehind`, `stampBehindOf`), and their answer stands
 * where it finds the language behind. Where it does not, a source whose field group text moved
 * after this language was last written still holds it behind: a save of the document's other
 * fields would otherwise move the stamp the language's unrecorded values were judged out of date
 * by, and nothing would hold them. The source compared with is the one the language's records
 * claim, else the default language, as `stampBehindOf` takes it.
 *
 * Read on the write's transaction, with only the verdicts remembered from before it opened
 * (`WithinWrite`): a field group's table not yet known is read as holding no stamp.
 */
export async function languageBehindWithFieldGroups(args: {
  adapter: DrizzleAdapter;
  /** The write's transaction handle. */
  executor: Executor;
  /** The document's own translation table, whose stamp column the write has found there. */
  companionTableName: string;
  entryId: string;
  /** The language written. */
  locale: string;
  defaultLocale: string;
  /** The document's collection or Single, whose records may claim another source. */
  scope: Pick<ProvenanceScope, "scopeKind" | "scopeSlug">;
  fieldGroups: FieldGroupsOfWrite;
  /** The language the document's own rows hold this one behind, or `null`. */
  ownBehind: () => Promise<string | null>;
}): Promise<string | null> {
  const own = await args.ownBehind();
  if (own !== null) return own;
  const { dialect } = args.adapter;
  const db = args.executor as SelectableDb;
  const stamp = buildCompanionStampTable(args.companionTableName, dialect);
  // The source the language's records claim, else the default language: one answer per document,
  // read through any of its rows.
  const claimed = await db
    .select({
      source: stampSourceLocaleSql({
        scope: { ...args.scope, fields: [], nonTextFields: [] },
        entryId: sql`${args.entryId}`,
        locale: sql`${args.locale}`,
        defaultLocale: args.defaultLocale,
      }),
    })
    .from(stamp.table)
    .where(eq(stamp.parent as never, args.entryId));
  const found = claimed[0]?.source;
  const source = typeof found === "string" ? found : args.defaultLocale;
  if (source === args.locale) return null;
  const locales = [args.locale, source];
  const components = await readComponentLanguages({
    adapter: args.adapter,
    parentTable: args.fieldGroups.parentTable,
    fields: args.fieldGroups.fields,
    ids: [args.entryId],
    locales,
    stamps: true,
    within: { executor: args.executor },
  });
  if (components.size === 0) return null;
  const entityStamps = await readEntityStamps(
    db,
    args.companionTableName,
    dialect,
    [args.entryId],
    locales
  );
  // The stamps alone, compared with the source found above: what the records say is the pin's own
  // question, asked value by value.
  return componentLanguageStale({
    entryId: args.entryId,
    code: args.locale,
    defaultLocale: source,
    provenance: false,
    fields: undefined,
    entityStamps,
    components,
  })
    ? source
    : null;
}
