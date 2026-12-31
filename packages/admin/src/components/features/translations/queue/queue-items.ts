/**
 * The queue's list as a translator works through it: every document's texts
 * flattened into one sequence, the item after the one being saved, and the list
 * once a save has taken its item out.
 *
 * A text is what the server's counts count: a top-level field's text, or one
 * inside a group, a repeater row or a component, named by its path. Where the
 * server names no text of a field, the field stands in, a text of its own.
 *
 * Pure, so the sequence "Save and next" follows is decided in one place — and
 * testable without a server, which is the whole of its contract: no text
 * twice, none skipped, none offered again once its work is saved.
 *
 * @module components/features/translations/queue/queue-items
 */

import type { QueueDocument } from "./queue-params";

/** One document's work, as the server's answer carries it. */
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
  /** Each missing or out-of-date text, at any depth, where the server lists them. */
  units?: readonly {
    path: string;
    label: string;
    state: string;
  }[];
}

/** One text of one document, addressed and named, in the order the list shows. */
export interface QueueItemKey {
  document: QueueDocument;
  /** The text's path: a top-level field's name, or the way down to a text inside one. */
  field: string;
  title: string;
  collectionLabel: string;
  /** The labels of the fields on the way down to the text. */
  fieldLabel: string;
  state: string;
}

/** The document a server row addresses, as the URL parameter spells it. */
function documentOf(row: QueueDocumentFields): QueueDocument {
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

/** The top-level field a text's path starts in: before its first row (`#`) or field (`.`). */
function fieldOfPath(path: string): string {
  return path.split(/[#.]/, 1)[0] ?? path;
}

/**
 * A document's texts: the ones the server lists, in its order, then each field
 * the server lists no text of, standing for its own work. A field can be work
 * with no text to stand for it, such as a translation from before each text's
 * origin was recorded, which may be out of date as a whole; listing only the
 * texts would drop that work and call the document done.
 */
function textsOf(
  row: QueueDocumentFields
): readonly { path: string; label: string; state: string }[] {
  const units = row.units ?? [];
  const withTexts = new Set(units.map(unit => fieldOfPath(unit.path)));
  return [
    ...units,
    ...row.fields
      .filter(field => !withTexts.has(field.name))
      .map(field => ({
        path: field.name,
        label: field.label,
        state: field.state,
      })),
  ];
}

/** The texts of the loaded documents, flattened in the pages' own order. */
export function flattenQueueItems(
  documents: readonly QueueDocumentFields[]
): QueueItemKey[] {
  const items: QueueItemKey[] = [];
  for (const row of documents) {
    const document = documentOf(row);
    for (const text of textsOf(row)) {
      items.push({
        document,
        field: text.path,
        title: row.title,
        collectionLabel: row.collectionLabel,
        fieldLabel: text.label,
        state: text.state,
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
 * A `current` no longer on the list -- a refresh took it out while it was
 * being written -- has no place in the order to go forward from, so the item
 * after it is the list's first.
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
  if (current === undefined) return items[0];
  // Where current stood in the page's own order, served or not: the run goes
  // FORWARD from there, and the list's end ends it. An item already served
  // (`gone`) is passed over, and unsaved items before the one just saved
  // wait where they are -- the refetched list brings them back to the top.
  const at = items.findIndex(i => itemKeyOf(i) === itemKeyOf(current));
  for (let i = at + 1; i < items.length; i += 1) {
    if (gone === undefined || itemKeyOf(items[i]) !== gone) return items[i];
  }
  return undefined;
}

/** A page as the run reads it: what it lists, and when it was asked for. */
export interface ArrivedPage {
  items: readonly QueueDocumentFields[];
  /** The count of queue pages asked for, this one included, as it was asked. */
  asked: number;
}

/**
 * The first item of the pages a save's run has just brought that the run may
 * go on at: not the field just saved, and not one the list still holds off it.
 *
 * Each page judges the items it lists by its own time. A field saved earlier
 * in the run is held while no page asked for after its save lists it again;
 * one that does says the field is still work, and its item is let go, as the
 * list lets it go. A page asked for before the save cannot say so.
 *
 * `savedBefore` holds each earlier save's key with the count of queue pages
 * asked for when it took.
 */
export function nextArrivedItem(
  pages: readonly ArrivedPage[],
  saved: string,
  savedBefore: ReadonlyMap<string, number> | undefined
): QueueItemKey | undefined {
  for (const page of pages) {
    const listed = flattenQueueItems(page.items);
    const next = listed.find(item => {
      const key = itemKeyOf(item);
      const savedAt = savedBefore?.get(key);
      return key !== saved && (savedAt === undefined || savedAt < page.asked);
    });
    if (next !== undefined) return next;
  }
  return undefined;
}

/** The list once `gone` has been served: the same order, one item fewer. */
export function withoutItem(
  items: readonly QueueItemKey[],
  gone: string
): QueueItemKey[] {
  return items.filter(i => itemKeyOf(i) !== gone);
}
