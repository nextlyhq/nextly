/**
 * The types a plugin's `contributes.archive` is written in: how its own data
 * goes into an archive (an export, a backup) and comes back out of one (an
 * import, a restore).
 *
 * Read off `PluginContributions` itself rather than declared again, so a name
 * here cannot describe a shape core does not accept: each is the part of the
 * declaration, or of what core hands its functions, that a plugin author
 * annotates a helper with.
 *
 * @experimental Every name here, with `contributes.archive` itself, until the
 *   archive, backup and restore built on it have shipped.
 * @module archive
 */
import type { PluginContributions } from "nextly";

/** `contributes.archive` as a whole. */
export type PluginArchiveDeclaration = NonNullable<
  PluginContributions["archive"]
>;

/** How one of the plugin's own tables goes into an archive and back out. */
export type PluginArchiveTable = NonNullable<
  PluginArchiveDeclaration["tables"]
>[string];

/**
 * A stored value's label: `content`, `settings`, `personal`, `credential`,
 * `secret` or `runtime`, which decides where it may go.
 */
export type PluginArchiveLabel = PluginArchiveTable["labels"][string];

/**
 * A table's rows labelled by one column's value, as core labels its own
 * key-value tables.
 */
export type PluginArchiveRowLabels = NonNullable<PluginArchiveTable["rows"]>;

/**
 * What a row rule or a settings key is labelled: one of the six labels, or
 * `{ label: "runtime", keptInBackups: true }`, in a backup and never in an
 * export.
 */
export type PluginArchiveRowLabel = NonNullable<
  ReturnType<PluginArchiveRowLabels["labelFor"]>
>;

/** How one of the plugin's collections or Singles is labelled. */
export type PluginArchiveEntity = NonNullable<
  PluginArchiveDeclaration["collections"]
>[string];

/**
 * A field that holds ids though it is not a relationship: `{ collection }`,
 * or a visit over its value.
 */
export type PluginArchiveFieldReference = NonNullable<
  PluginArchiveEntity["references"]
>[string];

/** One page of rows, as a table's `export` is asked for it. */
export type PluginArchivePage = Parameters<PluginArchiveTable["export"]>[1];

/** What a table's `export` answers: a page of rows and the next page's cursor. */
export type PluginArchiveRows = Awaited<
  ReturnType<PluginArchiveTable["export"]>
>;

/** One batch of archived rows, as a table's `import` is handed it. */
export type PluginArchiveBatch = Parameters<PluginArchiveTable["import"]>[1];

/** The ids an import gave what it wrote, as `import` reads them. */
export type PluginArchiveIds = PluginArchiveBatch["ids"];

/** What a table's `import` may answer: the ids its rows have on this site. */
export type PluginArchiveImported = Exclude<
  Awaited<ReturnType<PluginArchiveTable["import"]>>,
  void
>;

/** The references a value of one of the plugin's field types holds. */
export type PluginReferenceShape = NonNullable<
  PluginArchiveDeclaration["references"]
>[string];

/** One reference such a value holds: an id in a collection, or a file's address. */
export type PluginFieldReference = Parameters<
  Parameters<PluginReferenceShape["visit"]>[1]
>[0];

/** What `rebuild` is told: the one `data.imported` event that ends an import. */
export type PluginDataImported = Parameters<
  NonNullable<PluginArchiveDeclaration["rebuild"]>
>[1];
