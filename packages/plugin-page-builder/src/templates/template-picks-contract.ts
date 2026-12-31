/**
 * Where an entry's pick of an alternate template is kept, with no runtime
 * imports, so the content route, the admin and the plugin's own collection
 * name it alike.
 *
 * A collection drawn through templates has one default template and may have
 * named alternates. An entry that picks an alternate has one row here, keyed
 * by the entry (its collection and id, the key its own design would be held
 * under), naming the alternate by id. An entry without a row uses the
 * default, so picking the default deletes the row, and deleting an alternate
 * deletes the rows naming it: those entries fall back to the default.
 *
 * Kept apart from the entry itself so it reaches every collection alike, one
 * made at runtime in the Schema Builder too, without a column added to any
 * collection's own table.
 *
 * @experimental Settles when collection templates ship.
 * @module templates/template-picks-contract
 */

/** The slug picks are stored under, before any rename a host applies. */
export const TEMPLATE_PICKS_SLUG = "template-picks";

/**
 * The field holding the key of the entry that picked, unique, so an entry
 * has one pick whatever writes race for it.
 */
export const PICK_ENTRY_FIELD = "entry";

/** The field naming the picking entry's collection, indexed. */
export const PICK_ENTRY_COLLECTION_FIELD = "entryCollection";

/** The field naming the picking entry by id. */
export const PICK_ENTRY_ID_FIELD = "entryId";

/** The field naming the alternate template picked, by id, indexed. */
export const PICK_TEMPLATE_FIELD = "template";

/**
 * The hook context key a pick's delete carries when a cascade deletes it
 * (with its entry, or with the alternate it names): whoever made the cascade
 * settles what the entries hold, all together, so the delete of each pick
 * does not settle its entry again by itself.
 */
export const PICK_CASCADE_CONTEXT = "pageBuilder.pickCascade";
