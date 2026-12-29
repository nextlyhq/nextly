/**
 * The table a collection's name gives it. A module of its own that imports
 * nothing, so code reading migration files needs none of what the collection
 * services load.
 *
 * @module domains/collections/services/collection-table-name
 */

/**
 * Get the table name for a collection (convention: dc_collectionName).
 * Converts hyphens to underscores for database compatibility.
 */
export function getTableName(collectionName: string): string {
  return `dc_${collectionName.replace(/-/g, "_")}`;
}
