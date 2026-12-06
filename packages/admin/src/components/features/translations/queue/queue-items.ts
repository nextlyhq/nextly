/**
 * The queue's list as a translator works through it: every document's fields
 * flattened into one sequence, the item after the one being saved, and the list
 * once a save has taken its item out.
 *
 * Pure, so the sequence "Save and next" follows is decided in one place — and
 * testable without a server, which is the whole of its contract: no field
 * twice, none skipped, none offered again once its work is saved.
 *
 * @module components/features/translations/queue/queue-items
 */

import type { QueueDocument } from "./queue-params";

/** One document's fields, as the server's answer carries them. */
export interface QueueDocumentFields {
  kind: "collection" | "single";
  collection: string;
  collectionLabel: string;
  id: string;
  title: string;
  updatedAt: string;
  fields: readonly {
    name: string;
    label: string;
    state: string;
    origin?: string;
    sourceLocale?: string;
  }[];
}

/** One field of one document, addressed and named, in the order the list shows. */
export interface QueueItemKey {
  document: QueueDocument;
  field: string;
  title: string;
  collectionLabel: string;
  fieldLabel: string;
  state: string;
}

/** The document a server row addresses, as the URL parameter spells it. */
export function documentOf(row: QueueDocumentFields): QueueDocument {
  return row.kind === "single"
    ? { kind: "single", slug: row.collection }
    : { kind: "collection", slug: row.collection, id: row.id };
}

/** The row's key, exactly as the URL parameter and the list keys spell it. */
export function itemKeyOf(item: {
  document: QueueDocument;
  field: string;
}): string {
  return `${item.document.kind === "single" ? `single:${item.document.slug}` : `collection:${item.document.slug}:${item.document.id}`}#${item.field}`;
}

/** The fields of the loaded documents, flattened in the pages' own order. */
export function flattenQueueItems(
  documents: readonly QueueDocumentFields[]
): QueueItemKey[] {
  const items: QueueItemKey[] = [];
  for (const row of documents) {
    const document = documentOf(row);
    for (const field of row.fields) {
      items.push({
        document,
        field: field.name,
        title: row.title,
        collectionLabel: row.collectionLabel,
        fieldLabel: field.label,
        state: field.state,
      });
    }
  }
  return items;
}

/**
 * The item that follows `current` in `items`, skipping one named as gone — a
 * save removes its own item, and "next" is judged on the list the save leaves
 * behind, so a just-saved field is never the next thing offered.
 *
 * `undefined` when nothing follows: the caller says "Nothing left" rather than
 * wrapping around, because a queue that loops silently reads as one that never
 * ends.
 */
export function nextItemAfter(
  items: readonly QueueItemKey[],
  current: QueueItemKey | undefined,
  gone: string | undefined
): QueueItemKey | undefined {
  const left = gone === undefined ? items : items.filter(i => itemKeyOf(i) !== gone);
  if (current === undefined) return left[0];
  const at = left.findIndex(i => itemKeyOf(i) === itemKeyOf(current));
  return at === -1 ? left[0] : left[at + 1];
}

/** The list once `gone` has been served: the same order, one item fewer. */
export function withoutItem(
  items: readonly QueueItemKey[],
  gone: string
): QueueItemKey[] {
  return items.filter(i => itemKeyOf(i) !== gone);
}
