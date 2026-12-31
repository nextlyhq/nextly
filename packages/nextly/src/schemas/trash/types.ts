/**
 * What a row of `nextly_trash` keeps.
 *
 * @module schemas/trash/types
 */

/** What was trashed: an entry of a collection, or a media file. */
export type TrashKind = "entry" | "media";

/**
 * One stored value, tagged with how it is put back: a date as its ISO text, a
 * byte value as base64, and every other value as itself. A JSON column cannot
 * tell a date or a buffer from text, so the tag is what lets a restore hand
 * each column back the value it was read as.
 */
export type KeptValue =
  | { t: "date"; v: string }
  | { t: "bytes"; v: string }
  | { t: "value"; v: unknown };

/** One stored row, column by column. */
export type KeptRow = Record<string, KeptValue>;

/** The rows one table held for the item. */
export interface KeptTableRows {
  /** The table, as it was named when the item was trashed. */
  table: string;
  rows: KeptRow[];
}

/**
 * The links of one many-to-many field, which live in a table the schema
 * registry does not know: the junction's name and its two link columns,
 * with the ids the item linked to, in order.
 */
export interface KeptLinks {
  table: string;
  sourceColumn: string;
  targetColumn: string;
  /** The collection the links point at, checked before each is put back. */
  targetSlug: string;
  targetIds: string[];
}

/**
 * What other entries held pointing at the trashed one, which the delete
 * removed or cleared: a many-to-many junction's rows from each of them, or
 * the relation column of each of them that held its id. A restore puts each
 * back where the other entry is still there, and, for a column, still holds
 * nothing, so a later edit is never undone.
 */
export type KeptIncoming =
  | {
      kind: "links";
      /** The junction, and its column naming the other entry, then this one. */
      table: string;
      sourceColumn: string;
      targetColumn: string;
      /** The other entries' table, and their ids. */
      sourceTable: string;
      sourceIds: string[];
      /**
       * What else each of them linked in the junction, by its id, as the
       * delete left it: a restore puts a link back only where they link
       * exactly that still, so a set an editor replaced since stays as they
       * set it. Absent on a record kept before it was.
       */
      othersBySource?: Record<string, string[]>;
      /** The entity and field that held the links, checked again on restore. */
      source?: IncomingSource;
    }
  | {
      kind: "column";
      /**
       * The table holding the column: the other entity's own table, or its
       * table of rows per language for a translated relation.
       */
      table: string;
      column: string;
      /** The rows of the other entity's own table that held the id. */
      ids: string[];
      /**
       * The rows per language that held it, by entity id and language: a
       * language row has no id of its own.
       */
      languageRows?: { parent: string; locale: string }[];
      /** The entity and field that held the id, checked again on restore. */
      source?: IncomingSource;
    };

/** An entry a deletion removed with the trashed one, kept whole. */
export interface DeletedWithMember {
  /** Its collection's slug and registry id as they were at the delete. */
  collection: string;
  collectionId?: string;
  /** Its collection's own table. */
  tableName: string;
  entryId: string;
  /** Its rows, kept as the trashed entry's are. */
  stored: Pick<
    TrashedEntry,
    "tables" | "links" | "languageRevisions" | "incoming"
  > & {
    /**
     * Set where it held unpublished edits (a working draft) at the delete:
     * its version rows are not kept, since the cascade leaves them in place.
     */
    pendingEdits?: true;
  };
}

/** The kinds of entity whose rows can point at an entry. */
export type IncomingSourceKind = "collection" | "single" | "fieldGroup";

/** The entity and field a kept reference came from. */
export interface IncomingSource {
  kind: IncomingSourceKind;
  slug: string;
  field: string;
  /**
   * The collection's or Single's registry id. A restore finds the entity by
   * it, so a rename since the delete, which keeps the id and moves the slug,
   * still finds it. Absent for a field group, and on a reference kept before
   * it was recorded, where the slug finds it.
   */
  id?: string;
}

/**
 * Everything a trashed entry stored, as its rows were: its own row, its rows
 * in each language, its field-group rows at every depth and theirs in each
 * language, the links it held, and where its translated values came from.
 * Its version history stays in the versions table under its id.
 */
export interface TrashedEntry {
  /** The entry's own table, first, then every other table it had rows in. */
  tables: KeptTableRows[];
  links: KeptLinks[];
  /** What other entries held pointing at it; absent where none was kept. */
  incoming?: KeptIncoming[];
  /**
   * The entries its deletion removed with it, through relations that delete
   * their entries with their target (`cascade`), each kept whole as the entry
   * is, in the order they were found: a restore puts them back after it, in
   * that order. Absent where its deletion took none.
   */
  deletedWith?: DeletedWithMember[];
  /**
   * The registry id of the collection it was deleted from: a collection
   * deleted and made again under the same slug is another collection, which
   * the entry is never restored into.
   */
  collectionId?: string;
  /**
   * Each language's version counter, last changer and change time, by
   * `_parent` and `_locale`: columns the language rows above are read
   * without. Absent on a record kept before they were.
   */
  languageRevisions?: KeptRow[];
  /**
   * The field the list's label was taken from (`title`, `name` or `slug`),
   * so a list judges it under the field's rules as they are when it is read.
   * Absent where there is no label, and on a record kept before it was.
   */
  labelField?: string;
  /**
   * The entry in the shape a read gives it, as its deleted event carried it:
   * what a restore's created event carries.
   */
  document: Record<string, unknown>;
}
