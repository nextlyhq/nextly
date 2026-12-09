/**
 * A collection's top-level blocks fields: what a template's Entry content
 * block may draw; and its rich-text fields stored the same way, which its
 * note offers to connect a Rich text block to where there are none.
 *
 * One reading of a collection's registry record, shared by the template
 * preview's list (the editor's Field menu), the save's judgement of a
 * template (a field that is not one is refused) and the page actions route
 * (a placed block names the only one where there is one), so the three
 * never disagree about which fields count.
 *
 * Top-level means stored on the entry itself, addressed by its own name: a
 * blocks field directly in the collection's fields, or inside an unnamed
 * group, which is presentation only and stores its children on the entry as
 * they are. A blocks field inside a named group, or inside any other unnamed
 * container (an unnamed repeater stores its children per row), is not one,
 * so it is never offered and never accepted.
 *
 * @experimental Settles when collection templates ship.
 * @module templates/entry-content-fields
 */
import {
  addressableFields,
  humanizeFieldName,
  NextlyError,
} from "@nextlyhq/plugin-sdk";

import { labelOf, pluralLabelOf } from "../collection-labels";
import { isBlocksField } from "../fields/blocksHelper";

/** One field stored on the entry itself: its name, and what the admin calls it. */
interface EntryField {
  readonly name: string;
  readonly label: string;
}

/** One top-level blocks field. */
export type EntryBlocksField = EntryField;

/** One rich-text field stored on the entry itself. */
export type EntryRichTextField = EntryField;

/** What an author calls a field: its label, or its name in words. */
function wordsOf(field: {
  readonly name: string;
  readonly label?: unknown;
}): string {
  const label = field.label;
  return typeof label === "string" && label.trim() !== ""
    ? label.trim()
    : humanizeFieldName(field.name);
}

/**
 * Whether an unnamed container's children are stored on the entry itself:
 * only a group's, as the binding sources' field shapes read a collection
 * (`fieldShapesOf`). Any other unnamed container, a repeater above all,
 * stores its children per row, and a blocks field there is no entry's own.
 */
function storedOnTheEntry(container: { readonly type?: unknown }): boolean {
  return container.type === "group";
}

/**
 * The fields a collection's registry record declares stored on the entry
 * itself, that `kind` accepts, in its order, each named as the admin names
 * it. None for a record that is not one. The one walk both readings below
 * are derived from, so a blocks field and a rich-text field are "the
 * entry's own" by the same rule.
 */
function entryFieldsOf(
  record: unknown,
  kind: (field: { readonly type?: unknown }) => boolean
): EntryField[] {
  if (typeof record !== "object" || record === null) return [];
  const fields = (record as { fields?: unknown }).fields;
  const found: EntryField[] = [];
  for (const field of addressableFields(fields, {
    descendInto: storedOnTheEntry,
  })) {
    if (typeof field.name !== "string" || field.name === "") continue;
    if (!kind(field)) continue;
    found.push({
      name: field.name,
      label: wordsOf({ name: field.name, label: field.label }),
    });
  }
  return found;
}

/**
 * The top-level blocks fields a collection's registry record declares, in
 * its order. None for a record that is not one.
 */
export function entryBlocksFieldsOf(record: unknown): EntryBlocksField[] {
  return entryFieldsOf(record, isBlocksField);
}

/**
 * The rich-text fields a collection's registry record declares stored on
 * the entry itself, in its order: what a Rich text block in a template may
 * be connected to where the collection has no blocks field. None for a
 * record that is not one.
 */
export function entryRichTextFieldsOf(record: unknown): EntryRichTextField[] {
  return entryFieldsOf(record, field => field.type === "richText");
}

/** A collection's blocks fields and its name, as the save names it. */
export interface EntryBlocksFieldsRead {
  readonly fields: readonly EntryBlocksField[];
  /** The collection's name, as the editor names it: "Posts". */
  readonly label: string;
}

/**
 * `collection`'s top-level blocks fields and its name, read from its
 * registry record; `undefined` for a collection the site does not have.
 *
 * Any other failure to read it is thrown, never answered as "no fields": the
 * save judging a template's Entry content then refuses rather than letting an
 * unchecked field be stored (fail closed), and an API action placing one is
 * refused rather than placed naming a guess.
 */
export async function readEntryBlocksFields(
  collections: {
    getCollection(
      name: string,
      context: Record<string, never>
    ): Promise<unknown>;
  },
  collection: string
): Promise<EntryBlocksFieldsRead | undefined> {
  let record: unknown;
  try {
    record = await collections.getCollection(collection, {});
  } catch (error) {
    if (NextlyError.isNotFound(error)) return undefined;
    throw error;
  }
  if (typeof record !== "object" || record === null) return undefined;
  const named = record as Record<string, unknown>;
  return {
    fields: entryBlocksFieldsOf(named),
    label: pluralLabelOf(named).pluralLabel ?? labelOf(named, collection),
  };
}
