/**
 * What of an entry, a Single or one of their versions the labels let leave:
 * the one labelling of documents the site's archive writer and the plugins'
 * archive test kit both use, so the kit shows what the writer writes.
 *
 * A document's own values (its id, dates, status, maker) are core's, labelled
 * as its collection's or Single's label says, or content where it has none:
 * they decide whether the document leaves at all. Its values in every
 * language, and in each pending change or version, are labelled field by
 * field (`OutgoingFilter.entry`). A collection or Single nobody labelled, an
 * app's own among them, leaves whole.
 *
 * @module domains/data/archive/site/document-labels
 */
import type {
  OutgoingEntity,
  OutgoingFilter,
} from "../../secrets/outgoing-filter";

import type { ArchiveDocument } from "./documents";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A snapshot of a document's values, labelled as its live values are. */
function labelledSnapshot(
  filter: OutgoingFilter,
  entity: OutgoingEntity,
  snapshot: unknown
): unknown {
  return isRecord(snapshot) ? (filter.entry(entity, snapshot) ?? {}) : snapshot;
}

/**
 * A pending change's or a version's line as the labels let it leave, or
 * `null` when its document does not: its own values decide, as a document's
 * do, and its snapshot is labelled field by field.
 */
export function labelledLine(
  filter: OutgoingFilter,
  entity: OutgoingEntity,
  line: { readonly snapshot: unknown }
): Record<string, unknown> | null {
  const { snapshot, ...own } = line;
  const kept = filter.entry(entity, own);
  if (kept === null) return null;
  return { ...kept, snapshot: labelledSnapshot(filter, entity, snapshot) };
}

/**
 * A document as the labels let it leave, or `null` when the entry or Single
 * itself does not.
 */
export function labelledDocument(
  filter: OutgoingFilter,
  entity: OutgoingEntity,
  document: ArchiveDocument
): Record<string, unknown> | null {
  const { values, languages, workingDrafts, ...own } = document;
  const kept = filter.entry(entity, own);
  if (kept === null) return null;
  const valuesOf = (each: Record<string, unknown>) =>
    filter.entry(entity, each) ?? {};
  return {
    ...kept,
    values: valuesOf(values),
    languages: Object.fromEntries(
      Object.entries(languages).map(([code, language]) => [
        code,
        { ...language, values: valuesOf(language.values) },
      ])
    ),
    workingDrafts: workingDrafts.flatMap(draft => {
      const line = labelledLine(filter, entity, draft);
      return line === null ? [] : [line];
    }),
  };
}
