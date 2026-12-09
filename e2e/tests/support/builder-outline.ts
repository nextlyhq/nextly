/**
 * The Builder outline's geometry, as the browser specs that drag its rows
 * need it.
 *
 * @module support/builder-outline
 */

/**
 * The outline's indent for each level, in pixels: `FIELD_LIST_INDENT` in
 * packages/admin's field-list-row, which a drag's sideways distance is divided
 * by to choose its level. Held here rather than imported, since that module is
 * a component whose imports the browser tests do not resolve; a drag test
 * that stops reaching a level is the sign the two have parted.
 */
export const OUTLINE_INDENT_PX = 28;
