/**
 * One document's work in the translation queue: its fields that are the work asked for, each held
 * to the texts in it the caller may read, and its translation units at any depth. The one reading
 * for a collection's document and a Single, kept apart from the route that fans out over sources
 * (`translation-queue`), so a page and the count judge every document by the same code.
 *
 * @module api/translation-queue-document-work
 */

import { isBlank } from "../domains/i18n/blank-value";
import type { TranslatedDocument } from "../domains/i18n/pipeline/document-access";
import { translationUnits } from "../domains/i18n/pipeline/units";
import {
  classifyQueueFields,
  fieldsHeldToUnits,
  queueUnitsOf,
  readableInRead,
} from "../domains/i18n/services/translation-queue-service";
import type {
  QueueDocument,
  TranslationQueueWork,
} from "../domains/i18n/translation-queue-states";
import type { ReadCaller } from "../services/dashboard/readable-resources";

/** The values every language holds beside a row, where the read carried them. */
export function perLanguageOf(
  row: Record<string, unknown>
): Record<string, Record<string, unknown>> {
  const every = row._allLocales;
  const out: Record<string, Record<string, unknown>> = {};
  if (typeof every !== "object" || every === null) return out;
  for (const [name, values] of Object.entries(
    every as Record<string, unknown>
  )) {
    if (
      typeof values === "object" &&
      values !== null &&
      !Array.isArray(values)
    ) {
      out[name] = values as Record<string, unknown>;
    }
  }
  return out;
}

/** One language's overview entry, where the read carried one. */
export interface FieldAnswer {
  origin?: string;
  sourceLocale?: string;
  outOfDate?: boolean;
  /** Each text's record by its path, where a held draft records a field's texts one by one. */
  texts?: Record<string, FieldAnswer>;
}

function overviewOf(
  row: Record<string, unknown>,
  locale: string
):
  | {
      stale?: boolean;
      pendingChange?: boolean;
      fields?: Record<string, FieldAnswer>;
    }
  | undefined {
  const all = row._translations;
  if (typeof all !== "object" || all === null) return undefined;
  const mine = (all as Record<string, unknown>)[locale];
  if (typeof mine !== "object" || mine === null) return undefined;
  return mine;
}

/** A field's label as its schema names it, or its name where it names none. */
function labelOfField(
  fields: readonly unknown[] | undefined,
  name: string
): string {
  const field = (fields ?? []).find(
    f =>
      typeof f === "object" &&
      f !== null &&
      (f as { name?: unknown }).name === name
  );
  const label =
    typeof field === "object" && field !== null
      ? (field as { label?: unknown }).label
      : undefined;
  return typeof label === "string" && label.trim() !== "" ? label : name;
}

/**
 * Where no held draft of `locale` was read for a document, which is every
 * document on an installation whose table of where values came from is not
 * there yet, the language's own overview says whether a saved change is
 * waiting in it (`pendingChange`, read from the saved versions and not from
 * that table). Where one is, a field the language holds no value of may stand
 * in that draft, so none of them is called missing work: offered, a
 * translator would write over text someone has waiting.
 *
 * Only the blank fields are held back, and nothing is called out of date by
 * this: the record says no more than the overview did.
 */
function draftedByPendingChange(
  perLanguage: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
  locale: string,
  overview: { pendingChange?: boolean } | undefined
): Record<string, FieldAnswer> | undefined {
  if (overview?.pendingChange !== true) return undefined;
  const drafted: Record<string, FieldAnswer> = {};
  for (const [name, values] of Object.entries(perLanguage)) {
    if (name !== "id" && isBlank(values[locale])) drafted[name] = {};
  }
  return drafted;
}

/**
 * The fields of `locale` a draft stands in for, in the document: its held drafts where they were
 * read, else the fields its language's pending change leaves blank. One answer for the fields and
 * the units alike, so a text a draft holds is missing work for neither.
 */
function draftedFieldsOf(
  doc: Record<string, unknown>,
  locale: string,
  drafted: Record<string, FieldAnswer> | undefined
): Record<string, FieldAnswer> | undefined {
  return (
    drafted ??
    draftedByPendingChange(perLanguageOf(doc), locale, overviewOf(doc, locale))
  );
}

/**
 * One document's fields that are the work asked for, judged from what its read
 * carried: every language's values and the overview beside them, and this
 * language's held-draft records where they were read. The one place a
 * collection's row and a Single's document are classified, so neither drifts
 * from the other.
 */
function fieldsOfDocument(args: {
  work: TranslationQueueWork;
  locale: string;
  defaultLocale: string;
  /** The document, as the read carried it. */
  doc: Record<string, unknown>;
  /**
   * The held drafts of `locale` in the document, by field. Undefined where
   * none were read, and then the language's own answer stands in for them; an
   * empty record where a draft was read but its check refused the caller — no
   * record of it is used, and the language's own answer does not stand in for
   * a draft the caller may not see.
   */
  drafted: Record<string, FieldAnswer> | undefined;
  /** Each field's label, by name, from its schema. */
  labelOf: (name: string) => string;
}): ReturnType<typeof classifyQueueFields> {
  const { work, locale, defaultLocale, doc, drafted, labelOf } = args;
  const perLanguage = perLanguageOf(doc);
  const overview = overviewOf(doc, locale);
  return classifyQueueFields({
    work,
    locale,
    defaultLocale,
    perLanguage,
    // The read's own verdict on each field in each language, made on this
    // row: what it kept beside the row is what the caller may read.
    mayRead: readableInRead(perLanguage),
    provenance: overview?.fields,
    drafted: draftedFieldsOf(doc, locale, drafted),
    documentOutOfDate: overview?.stale === true,
    labelOf,
  });
}

/**
 * One document's queue units: its translation units, read as the caller by the units read, that
 * are the work asked for. The same reading the translation page lists a document's texts by, so a
 * text inside a group, a row or a component is a unit of its own and one the caller may not read
 * is none. `null` where the read failed: the source is then named as not consulted, as any failed
 * read of it is, and no document of it reads as having no work.
 */
async function unitsOfDocument(args: {
  document: TranslatedDocument;
  caller: ReadCaller;
  request: Request;
  locale: string;
  work: TranslationQueueWork;
  defaultLocale: string;
  /** The queue's own read of the document, every language beside it. */
  doc: Record<string, unknown>;
  fields: readonly unknown[] | undefined;
  /** The fields a draft stands in for ({@link draftedFieldsOf}). */
  drafted: Record<string, FieldAnswer> | undefined;
}): Promise<ReturnType<typeof queueUnitsOf> | null> {
  try {
    const { units } = await translationUnits(
      args.document,
      {
        user: args.caller.user,
        ...(args.caller.authenticatedScope === undefined
          ? {}
          : { authenticatedScope: args.caller.authenticatedScope }),
        request: args.request,
      },
      { locale: args.locale }
    );
    return queueUnitsOf({
      units,
      work: args.work,
      defaultLocale: args.defaultLocale,
      perLanguage: perLanguageOf(args.doc),
      fields: args.fields,
      drafted: args.drafted,
    });
  } catch {
    return null;
  }
}

/**
 * One document's work as the queue shows it: its fields, each held to the texts in it the caller
 * may read ({@link fieldsHeldToUnits}), and its queue units. The one reading for a collection's
 * document and a Single, so neither judges a document apart from the other. `null` where its
 * units could not be read; both lists empty where the caller is shown no work in it.
 */
export async function documentWork(args: {
  document: TranslatedDocument;
  caller: ReadCaller;
  request: Request;
  locale: string;
  work: TranslationQueueWork;
  defaultLocale: string;
  /** The queue's own read of the document, every language beside it. */
  doc: Record<string, unknown>;
  /** The kind's schema fields. */
  fields: readonly unknown[] | undefined;
  /** This language's held-draft records the caller is shown, where read. */
  drafted: Record<string, FieldAnswer> | undefined;
}): Promise<
  | (Pick<QueueDocument, "fields"> & {
      units: NonNullable<QueueDocument["units"]>;
    })
  | null
> {
  const fields = fieldsOfDocument({
    work: args.work,
    locale: args.locale,
    defaultLocale: args.defaultLocale,
    doc: args.doc,
    drafted: args.drafted,
    labelOf: name => labelOfField(args.fields, name),
  });
  const units = await unitsOfDocument({
    document: args.document,
    caller: args.caller,
    request: args.request,
    locale: args.locale,
    work: args.work,
    defaultLocale: args.defaultLocale,
    doc: args.doc,
    fields: args.fields,
    drafted: draftedFieldsOf(args.doc, args.locale, args.drafted),
  });
  if (units === null) return null;
  return {
    fields: fieldsHeldToUnits(
      fields,
      args.fields,
      units.byField,
      units.readableFields
    ),
    units: units.units,
  };
}
