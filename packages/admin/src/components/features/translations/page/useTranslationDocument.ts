"use client";

/**
 * What a translation page reads: the collection or Single's fields, the
 * document as one language holds it, every language's stored value of its
 * translatable fields, and the server's list of its texts.
 *
 * Three reads of one document, because they answer different questions. The
 * language being written is read with its held draft, which is what a save of
 * it builds on. The other languages are read without one: a draft of the
 * Spanish is not the Spanish a translator works from. The list says of each
 * text what it may be translated from and whether the reader may change it.
 *
 * A reader whose access stops at the language being written is refused the
 * read of every language. That is their access, not a read that failed: the
 * page goes on without other languages' values.
 *
 * An entry and a Single are addressed differently and answer the same, so what
 * differs between them ends here.
 *
 * @module components/features/translations/page/useTranslationDocument
 */

import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import type { FieldConfig } from "nextly/config";
import { useMemo } from "react";

import type { LocaleTranslationMeta } from "@admin/components/features/entries/translation-meta";
import {
  historyEnabledFrom,
  historyRetentionFrom,
} from "@admin/components/features/versions/history-enabled";
import { useCollectionSchema } from "@admin/hooks/queries/useCollections";
import {
  singleDocumentKeys,
  useSingleSchema,
} from "@admin/hooks/queries/useSingles";
import { useCanRequest } from "@admin/hooks/useCanRequest";
import { useUpdateAnswer } from "@admin/hooks/useUpdateAnswer";
import { isApiError } from "@admin/lib/api/parseApiError";
import { readsHeldDraft } from "@admin/lib/held-draft";
import type { TranslatedDocument } from "@admin/lib/navigation/translation-address";
import { entryApi, entryKeys } from "@admin/services/entryApi";
import { singleApi } from "@admin/services/singleApi";
import type { TranslationUnit } from "@admin/services/translationUnits";
import { getCollectionFields } from "@admin/types/collection";
import type { RemovedFromCodeMark } from "@admin/types/removed-from-code";

import { fieldsWrittenPerLanguage } from "./translation-fields";

/** A document as a read answers it. */
export type DocumentRow = Record<string, unknown>;

/** What the page needs of the collection or Single. */
export interface TranslationSchema {
  label: string;
  fields: FieldConfig[];
  /** Whether its text is kept per language at all. */
  localized: boolean;
  hasStatus: boolean;
  /** Whether a save of a published language is held until it is published. */
  holdsDrafts: boolean;
  /**
   * Whether its held draft is read: one kept from before drafts stopped being
   * held may still be there.
   */
  readsDraft: boolean;
  useAsTitle: string | undefined;
  removed: RemovedFromCodeMark;
  /** Whether it keeps versions; undefined where the schema doesn't say. */
  historyEnabled: boolean | undefined;
  /** How many versions of a document it keeps, where the schema says. */
  retention: number | false | undefined;
  /** Whether a workflow may hold its publishing; undefined where not said. */
  workflowExpected: boolean | undefined;
}

export interface TranslationDocument {
  schema: TranslationSchema | undefined;
  /** The language being written, as it stands with its unpublished work. */
  target: DocumentRow | undefined;
  /**
   * The document as it is served, with every language's values; undefined
   * where the reader may not read every language.
   */
  live: DocumentRow | undefined;
  /**
   * Whether the read of every language was answered or refused the reader;
   * undefined until it is known.
   */
  everyLanguage: "answered" | "refused" | undefined;
  /** The texts the server lists of the language being written. */
  units: readonly TranslationUnit[] | undefined;
  /** Each language's standing, where the reader may read it. */
  translations: Record<string, LocaleTranslationMeta> | undefined;
  isLoading: boolean;
  error: Error | null;
  /**
   * Read it all again, for the document as it now is: the language being
   * written, or undefined where it couldn't be read.
   */
  reload: () => Promise<DocumentRow | undefined>;
}

/** One list for a collection or Single with no fields, as its own is one. */
const NO_FIELDS: FieldConfig[] = [];

/** A declaration's fields, the same list for as long as it is the same read. */
function fieldsOf(declared: readonly object[] | undefined): FieldConfig[] {
  return declared === undefined || declared.length === 0
    ? NO_FIELDS
    : (declared as unknown as FieldConfig[]);
}

/** What the schema says of history, read as the editor reads it. */
function historyOf(
  schema: object
): Pick<TranslationSchema, "historyEnabled" | "retention"> {
  return {
    historyEnabled: historyEnabledFrom(schema),
    retention: historyRetentionFrom(schema),
  };
}

/**
 * The fields a language's page writes, by the declarations of a schema read
 * (`fieldsOf` picks them out of it); undefined until the read arrives.
 */
export function useFieldsWrittenPerLanguage<T>(
  read: T | undefined,
  declared: (read: T) => readonly object[] | undefined
): ReadonlySet<string> | undefined {
  // Picked out here, so the answer is kept for as long as the declarations
  // are the same: no list at all is always the one empty list.
  const fields = read === undefined ? undefined : fieldsOf(declared(read));
  return useMemo(
    () => (fields === undefined ? undefined : fieldsWrittenPerLanguage(fields)),
    [fields]
  );
}

/** The schema hook's answer for either kind, and whether it is still coming. */
interface SchemaAnswer {
  schema: TranslationSchema | undefined;
  isLoading: boolean;
  error: Error | null;
}

type CollectionRead = NonNullable<
  ReturnType<typeof useCollectionSchema>["data"]
>;
type SingleRead = NonNullable<ReturnType<typeof useSingleSchema>["data"]>;

function ofCollection(data: CollectionRead, slug: string): TranslationSchema {
  return {
    label: data.label || data.name || slug,
    fields: fieldsOf(getCollectionFields(data)),
    // The schema read carries `localized`, which the admin's type for it does
    // not declare.
    localized: "localized" in data && data.localized === true,
    hasStatus: data.status === true,
    holdsDrafts: data.draftsEnabled === true,
    readsDraft: readsHeldDraft(data),
    useAsTitle: data.admin?.useAsTitle,
    removed: data,
    ...historyOf(data),
    workflowExpected: data.workflow != null,
  };
}

function ofSingle(data: SingleRead, slug: string): TranslationSchema {
  return {
    label: data.label || slug,
    fields: fieldsOf(data.fields),
    localized: data.localized === true,
    hasStatus: data.status === true,
    holdsDrafts: data.draftsEnabled === true,
    readsDraft: data.draftsEnabled === true,
    useAsTitle: undefined,
    removed: data,
    ...historyOf(data),
    // The schema read carries `workflow`, which the admin's type for it does
    // not declare.
    workflowExpected: "workflow" in data ? data.workflow != null : undefined,
  };
}

/**
 * The document's collection or Single. Both hooks are called, as hooks must
 * be, and the one the document is not of is asked for nothing.
 */
function useTranslationSchema({
  kind,
  slug,
}: TranslatedDocument): SchemaAnswer {
  const collection = useCollectionSchema(
    kind === "collection" ? slug : undefined
  );
  const single = useSingleSchema(kind === "single" ? slug : undefined);
  const { isLoading, error } = kind === "single" ? single : collection;
  const schema =
    kind === "single"
      ? single.data && ofSingle(single.data, slug)
      : collection.data && ofCollection(collection.data, slug);
  return { isLoading, error, schema };
}

/** What both of the page's reads of the document ask for. */
interface DocumentRead {
  locale: string;
  draft?: boolean;
  translationStatus?: boolean;
  everyLanguage?: boolean;
}

/**
 * One read. No fallback, so a field nobody wrote in the language reads empty
 * rather than as another language's text; and no related documents, so a link
 * the reader may not open is kept as the link it is.
 */
async function readDocument(
  document: TranslatedDocument,
  { draft = false, ...read }: DocumentRead
): Promise<DocumentRow> {
  const options = { ...read, fallbackLocale: "none", depth: 0 };
  if (document.kind === "single") {
    return singleApi.getDocument(
      document.slug,
      draft ? { ...options, draft } : options
    );
  }
  return entryApi.findByID(document.slug, document.id, { ...options, draft });
}

/** Under the document's own key, so a save of it anywhere reads it all again. */
function readKey(
  document: TranslatedDocument,
  read: DocumentRead | { units: string }
): readonly unknown[] {
  const key =
    document.kind === "single"
      ? singleDocumentKeys.detail(document.slug)
      : entryKeys.detail(document.slug, document.id);
  return [...key, "translation", read];
}

function useDocumentRead(
  document: TranslatedDocument,
  read: DocumentRead,
  enabled: boolean
): UseQueryResult<DocumentRow, Error> {
  return useQuery<DocumentRow, Error>({
    queryKey: readKey(document, read),
    queryFn: () => readDocument(document, read),
    enabled,
    staleTime: 60_000,
  });
}

/** The texts the server lists of the document in `locale`. */
function useUnitsRead(
  document: TranslatedDocument,
  locale: string,
  enabled: boolean
): UseQueryResult<readonly TranslationUnit[], Error> {
  return useQuery<readonly TranslationUnit[], Error>({
    queryKey: readKey(document, { units: locale }),
    queryFn: () =>
      document.kind === "single"
        ? singleApi.translationUnits(document.slug, locale)
        : entryApi.translationUnits(document.slug, document.id, locale),
    enabled,
    staleTime: 60_000,
  });
}

/** What keeps the page from being drawn: a failed re-read leaves it what it has. */
function firstFailure(
  reads: readonly UseQueryResult<unknown, Error>[]
): Error | null {
  const failed = reads.find(
    read => read.data === undefined && read.error !== null
  );
  return failed?.error ?? null;
}

/**
 * Whether a read was refused the reader: a read of every language is, for one
 * whose access stops at the language being written.
 */
function isRefusal(error: Error | null): boolean {
  return isApiError(error) && error.status === 403;
}

function translationsOf(
  document: DocumentRow | undefined
): Record<string, LocaleTranslationMeta> | undefined {
  const translations = document?._translations;
  return typeof translations === "object" && translations !== null
    ? (translations as Record<string, LocaleTranslationMeta>)
    : undefined;
}

/** The document's reads for translating it into `target`. */
export function useTranslationDocument(
  document: TranslatedDocument,
  target: string
): TranslationDocument {
  const schemaAnswer = useTranslationSchema(document);
  const { schema } = schemaAnswer;
  // The overview reads every language's state, so it is asked only of a reader
  // the server lets read them all, once it is known whether it does: asked
  // before, the document is read without it and then again with it.
  const asksStatus = useCanRequest(document.slug, "readTranslations");
  const permissionsKnown = useUpdateAnswer(document.slug) !== "unknown";
  const enabled = schema?.localized === true && permissionsKnown;
  const written = useDocumentRead(
    document,
    {
      locale: target,
      draft: schema?.readsDraft === true,
      translationStatus: asksStatus,
    },
    enabled
  );
  const live = useDocumentRead(
    document,
    { locale: target, everyLanguage: true },
    enabled
  );
  const units = useUnitsRead(document, target, enabled);
  const reads = [written, live, units];
  // Refused, what was read of every language before is not shown either.
  const refused = live.isError && isRefusal(live.error);
  const answered = live.data === undefined ? undefined : "answered";
  return {
    schema,
    target: written.data,
    live: refused ? undefined : live.data,
    everyLanguage: refused ? "refused" : answered,
    units: units.data,
    translations: translationsOf(written.data),
    isLoading:
      schemaAnswer.isLoading ||
      (enabled && reads.some(read => read.isLoading)) ||
      (schema?.localized === true && !permissionsKnown),
    error:
      schemaAnswer.error ?? firstFailure(refused ? [written, units] : reads),
    reload: async () => {
      const [read, every, listed] = await Promise.all([
        written.refetch(),
        live.refetch(),
        units.refetch(),
      ]);
      // A failed read keeps the last one's data beside it, and one of the
      // three failing is the read not having happened: the page says so
      // rather than reporting a success over what stayed cached. A read of
      // every language refused the reader did happen, and answered that.
      const failed =
        read.isError ||
        listed.isError ||
        (every.isError && !isRefusal(every.error));
      return failed ? undefined : read.data;
    },
  };
}
