/**
 * The blocks field's type id, in a module of its own that imports nothing,
 * so the admin bundle can name the type without loading the field's
 * server-side definition.
 *
 * @module fields/blocks-type
 */

/** The field type id. Was a built-in token; now this plugin's to own. */
export const BLOCKS_TYPE = "blocks";
