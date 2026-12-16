/**
 * Where a row's details lead into its document: the document's History when
 * the one rule every History control asks (`useHistoryOffered`) offers it to
 * this reader, and the document itself otherwise.
 *
 * The rule needs the document type's fields and whether it keeps versions,
 * so the type's schema is read for the one row whose details are open, under
 * the same query the editor reads it with.
 *
 * @module components/features/activity-log/use-document-history
 */

import { HISTORY_PARAM } from "@admin/components/features/versions/history-address";
import { historyEnabledFrom } from "@admin/components/features/versions/history-enabled";
import { useHistoryOffered } from "@admin/components/features/versions/history-offered";
import { useCollectionSchema } from "@admin/hooks/queries/useCollections";
import { useSingleSchema } from "@admin/hooks/queries/useSingles";
import { getCollectionFields } from "@admin/types/collection";

import type { TargetRef } from "./activity-sentences";

/** The way into a row's document, and whether it opens the History. */
export interface DocumentWayIn {
  href: string;
  /** Whether `href` opens the document with its History. */
  history: boolean;
}

/** An entry or a Single a row is about, while it exists. */
type DocumentRef = Extract<TargetRef, { kind: "entry" | "single" }>;

/**
 * `href` with the History open: its key added to whatever query the address
 * already holds, a translation's language among it.
 */
function withHistory(href: string): string {
  const at = href.indexOf("?");
  const path = at < 0 ? href : href.slice(0, at);
  const params = new URLSearchParams(at < 0 ? "" : href.slice(at + 1));
  params.set(HISTORY_PARAM, "1");
  return `${path}?${params.toString()}`;
}

/** The row's entry or Single, or undefined for any other target. */
function documentRefOf(ref: TargetRef | undefined): DocumentRef | undefined {
  return ref?.kind === "entry" || ref?.kind === "single" ? ref : undefined;
}

/**
 * The way into `ref`'s document for this reader: with its History open when
 * the rule offers it, else the document alone; undefined for a target that
 * is no entry or Single, or one the reader is given no address for.
 */
export function useDocumentWayIn(
  ref: TargetRef | undefined,
  hrefOf: (ref: TargetRef) => string | undefined
): DocumentWayIn | undefined {
  const document = documentRefOf(ref);
  const entry = document?.kind === "entry" ? document : undefined;
  const single = document?.kind === "single" ? document : undefined;
  const collection = useCollectionSchema(entry?.slug);
  const singleSchema = useSingleSchema(single?.slug);
  const schema = entry ? collection.data : singleSchema.data;
  const fields = entry
    ? collection.data && getCollectionFields(collection.data)
    : singleSchema.data?.fields;
  const offered = useHistoryOffered(document?.slug ?? "", {
    mode: "edit",
    // A Single has one document, which a row about it shows was saved.
    documentId: entry ? entry.id : single?.slug,
    fields,
    enabled: historyEnabledFrom(schema),
  });
  const href = document ? hrefOf(document) : undefined;
  if (!href) return undefined;
  return offered
    ? { href: withHistory(href), history: true }
    : { href, history: false };
}
