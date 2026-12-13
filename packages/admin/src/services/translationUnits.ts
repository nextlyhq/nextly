/**
 * One language's translatable texts of a document, as the server lists them to
 * one reader. The shapes the units route of an entry and a Single answers with,
 * shared by both clients.
 *
 * @experimental
 *
 * @module services/translationUnits
 */

import { protectedApi } from "../lib/api/protectedApi";

/** One step down to a text: a field, a row of a list by its id, or a block's property. */
export type UnitSegment =
  | { field: string }
  | { row: string }
  | { node: string; prop: string };

/** The text of a unit in a language it may be translated from. */
interface UnitSource {
  locale: string;
  value: unknown;
  /** The text's fingerprint, which a translation made from it names. */
  fingerprint: string;
}

/** A suggested translation the server holds open for one text. */
export interface UnitSuggestion {
  /** What accepting or dismissing it names. */
  id: string;
  /** The suggested value, in the stored shape of the text's type. */
  value: unknown;
  /** Where it came from: a person or an engine, as the server says. */
  origin: string;
  /** The engine that made it, where one did. */
  engine?: string;
  /** The engine's model, where one is named. */
  model?: string;
  /** The language it was made from. */
  sourceLocale: string;
  /** The fingerprint of the source it was made from. */
  sourceFingerprint: string;
  /** When it was submitted, as an ISO string. */
  createdAt: string;
}

/** One translatable text. */
export interface TranslationUnit {
  /** The way down to it, rows by their ids. */
  address: readonly UnitSegment[];
  /** What a save's claim about the text names it by. */
  path: string;
  /** Whether the reader may change it. */
  canEdit: boolean;
  /** Whether the published text is older than its source; absent where it can't be told. */
  outOfDate?: boolean;
  /**
   * The languages it may be translated from, in the site's order; absent where
   * one was being saved as they were asked for.
   */
  sources?: readonly UnitSource[];
  /** A suggestion held open for it; absent where an older server answers. */
  suggestion?: UnitSuggestion | null;
}

/**
 * The texts of the document at `documentPath` in `locale`.
 * Hits `GET {documentPath}/translation-units?locale=`.
 */
export async function readTranslationUnits(
  documentPath: string,
  locale: string
): Promise<readonly TranslationUnit[]> {
  const query = new URLSearchParams({ locale });
  const { units } = await protectedApi.get<{
    locale: string;
    units: TranslationUnit[];
  }>(`${documentPath}/translation-units?${query.toString()}`);
  return units;
}

/**
 * Takes a suggestion for one text off the document's open ones. The
 * translator's own word for putting it aside; using it needs no call, since
 * the text goes into the field and the save records it.
 * Hits `POST {documentPath}/suggestions/{suggestionId}/dismiss`.
 */
export async function dismissTranslationSuggestion(
  documentPath: string,
  suggestionId: string,
  locale: string
): Promise<void> {
  await protectedApi.post(
    `${documentPath}/suggestions/${suggestionId}/dismiss`,
    { locale }
  );
}
