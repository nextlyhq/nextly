/**
 * Where each plugin service method takes its `ServiceOpts`: the argument
 * position the services resolve a call's options from.
 *
 * Its own module, importing nothing, so the collection and media services and
 * the codemod that rewrites calls to them read one table, and the codemod's
 * command loads none of the services to know it.
 *
 * @module plugins/service-options-at
 */

/** The collection facade's access methods, mapped to their options' position. */
export const COLLECTION_OPTIONS_AT = {
  createEntry: 2,
  // The entry it copies sits between the data and the context. The copy is
  // read as the caller the context resolves, never as the plugin.
  createEntryFromSource: 3,
  listEntries: 2,
  findEntryById: 2,
  updateEntry: 3,
  deleteEntry: 2,
  // Trailing context at arg index 2.
  count: 2,
  createMany: 2,
  // The entries carry their own ids, so the context stays at index 2 as on
  // `createMany` rather than moving out to make room for one.
  updateMany: 2,
  // The request carries the entry, so the context follows it directly. The
  // plugin making the rewrite is appended after the context by core, from the
  // plugin's identity (see `translateServiceOpts`), never taken from a call.
  rewriteField: 1,
  // The transactional writes run the same access check as the writes above,
  // so their context is a `ServiceOpts` too. Taken raw, it let a plugin name
  // `overrideAccess` or hand in a caller carrying whatever roles it liked.
  // Each sits one place further out, behind the transaction token.
  createEntryInTransaction: 3,
  createEntryFromSourceInTransaction: 4,
  updateEntryInTransaction: 4,
  deleteEntryInTransaction: 3,
} as const;

/** The media service's writes, mapped to their options' position. */
export const MEDIA_OPTIONS_AT = {
  upload: 1,
  bulkUpload: 1,
  createFolder: 1,
  update: 2,
  moveToFolder: 2,
  updateFolder: 2,
  delete: 1,
  bulkDelete: 1,
  deleteFolder: 2,
} as const;
