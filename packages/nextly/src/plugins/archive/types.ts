/**
 * `contributes.archive`: how a plugin's own data goes into an archive (an
 * export, a backup, a pull) and comes back out of one (an import, a restore).
 *
 * Core carries a plugin's collections and Singles like any other content, but
 * it never reads a plugin's own tables, and it cannot know what their rows
 * mean. So a plugin that keeps tables says, here, how to read their rows out a
 * page at a time and how to write them back, and core calls those functions.
 * A plugin that keeps tables and declares none of this is listed as "not
 * included" wherever an archive says what it holds.
 *
 * Everything here is `@experimental`: the shape may still change.
 *
 * @module plugins/archive/types
 */

import type { PluginReferenceShape } from "../../domains/data/references/plugin-reference-shapes";
import type { RowLabel } from "../../domains/data/secrets/core-labels";
import type {
  DataLabel,
  OutgoingProfile,
} from "../../domains/data/secrets/labels";
import type { JsonValue } from "../admin-contributions";
import type { PluginContext } from "../plugin-context";

/**
 * @experimental One page of a table's rows, as `export` is asked for it.
 */
export interface PluginArchivePage {
  /**
   * Where this page starts: `null` for the first, else the `cursor` the page
   * before it answered. Stored with the run between steps, so a run that
   * stops part-way asks again from here.
   */
  readonly cursor: JsonValue | null;
  /** The most rows this page may hold. */
  readonly limit: number;
  /**
   * Where the rows are going: `{ kind: "export" }`, to another site or a
   * file a person keeps, with people's data only when `includePersonal`; or
   * `{ kind: "backup" }`, this site's own encrypted backup. Core filters every
   * row by its labels either way; a table whose rows one value cannot label
   * leaves out here what one profile must not carry.
   */
  readonly profile: OutgoingProfile;
}

/**
 * @experimental A table's rows labelled by one column's value, as core labels
 * its own key-value tables: a row of settings by its key, say.
 */
export interface PluginArchiveRowLabels {
  /** The column, by the key the table declares it with, whose value decides. */
  readonly decidedBy: string;
  /**
   * The label of a row with this value, which stands for every column of
   * the row: one of the six, or `{ label: "runtime", keptInBackups: true }`
   * for a row a backup carries and an export never does. `undefined` leaves
   * the row to its columns' labels.
   */
  labelFor(value: unknown): RowLabel | undefined;
}

/**
 * @experimental What `export` answers: one page of rows, keyed by the column
 * keys the table declares, and where the next page starts.
 */
export interface PluginArchiveRows {
  readonly rows: readonly Readonly<Record<string, unknown>>[];
  /**
   * Where the next page starts, or `null` when this page was the last. JSON,
   * so it can be stored with the run: a key to read after (keyset paging)
   * rather than an offset, which skips or repeats rows when the table
   * changes between pages.
   */
  readonly cursor: JsonValue | null;
}

/**
 * @experimental The ids an import gives what it writes, for a plugin's rows
 * that name them.
 */
export interface PluginArchiveIds {
  /**
   * The id that the entry or media item stored in the archive as `id`, in
   * `collection`, has on this site: a new one when the import gave it a new
   * one (an import as copies), else the same. A collection the plugin
   * contributes may be named by the slug it declares, however the site
   * renamed it.
   */
  id(collection: string, id: string): string;
  /** The address the media file stored in the archive at `url` has on this site. */
  address(url: string): string;
  /**
   * The id one of this plugin's own rows has on this site, for its id in the
   * archive, as this plugin's `import` reported it for `table` (a declared
   * table name) earlier in the same import; `undefined` when it reported none.
   */
  row(table: string, id: string | number): string | number | undefined;
}

/**
 * @experimental One batch of a table's archived rows, as `import` is handed
 * them.
 */
export interface PluginArchiveBatch {
  /**
   * The rows as the archive holds them, each column under the key the table
   * declares it with. A column the table no longer declares keeps the name it
   * was archived under. Read from a file, so check them as any outside input.
   */
  readonly rows: readonly Readonly<Record<string, unknown>>[];
  readonly ids: PluginArchiveIds;
}

/** @experimental What `import` may answer. */
export interface PluginArchiveImported {
  /**
   * For each row whose id on this site differs from its id in the archive
   * (a number id, matched by the natural key or newly assigned), the pair
   * `[id in the archive, id on this site]`. Later batches and tables of the
   * same import read them through `ids.row`.
   */
  readonly ids?: readonly (readonly [string | number, string | number])[];
}

/**
 * @experimental How one of a plugin's own tables goes into an archive and
 * comes back out of one.
 */
export interface PluginArchiveTable {
  /**
   * Each column's label, by the key the table declares it with: `content`,
   * `settings`, `personal`, `credential`, `secret` or `runtime`. An export
   * carries content and settings, and personal values only when people are
   * asked for; a backup, which is encrypted, also carries credentials and
   * secrets. A column with no label here stays out of every archive, and the
   * archive says so.
   */
  readonly labels: Readonly<Record<string, DataLabel>>;
  /**
   * For a table whose id is a number, which each site counts on its own: the
   * columns that identify a row on any site, so an import onto another site
   * finds the row it already has. Each must be labelled `content` or
   * `settings`, so it travels in an export. A table with a number id declares
   * this or `sameSiteOnly`.
   */
  readonly naturalKey?: readonly string[];
  /**
   * The table's rows restore only onto the site they were archived from: an
   * import onto another site leaves them out, and says so.
   */
  readonly sameSiteOnly?: true;
  /** Rows labelled by one column's value, in place of the columns' labels. */
  readonly rows?: PluginArchiveRowLabels;
  /**
   * A runtime table a backup carries, for a restore to add back, and an
   * export never does: what a removal kept for its undo, say. Its columns
   * are labelled runtime.
   */
  readonly keptInBackups?: true;
  /**
   * One page of rows, read through `ctx.db`. Called until it answers a
   * `null` cursor, each page in a step of its own, so it must not hold rows
   * from one page to the next.
   */
  export(
    ctx: PluginContext,
    page: PluginArchivePage
  ): Promise<PluginArchiveRows>;
  /**
   * Write one batch of archived rows, through `ctx.db`, in the order the
   * archive holds them. A run that stops part-way hands the same batch again,
   * so writing it twice must leave what writing it once does: match each row
   * by its id or natural key, and update the one found rather than add
   * another.
   */
  import(
    ctx: PluginContext,
    batch: PluginArchiveBatch
  ): Promise<PluginArchiveImported | void>;
}

/**
 * @experimental What `rebuild` is told: the one `data.imported` event that
 * ends an import or restore run.
 */
export interface PluginDataImported {
  /** The run that wrote the data. */
  readonly runId: string;
  /** What kind of run it was (`import`, `restore`, `pull`, ...). */
  readonly kind: string;
}

/**
 * @experimental A field of a plugin's collection or Single that holds ids
 * though it is not a relationship: `{ collection }` for an id, or a list of
 * them, in that collection (`media` for media items), or a visit over the
 * value, as a field type's references are declared. A visit is the plugin's
 * own code, so it is left out while the plugin is turned off, and the ids it
 * would read stay as they are; `{ collection }` is read by core either way.
 */
export type PluginArchiveFieldReference =
  | { readonly collection: string }
  | PluginReferenceShape;

/**
 * @experimental How the entries of one of a plugin's own collections or
 * Singles are labelled, by top-level field name. An entry holds values core
 * adds (its id, dates, status, and a title or slug its `define*` call added)
 * beside its fields: they take `label`, or travel as content when there is
 * none. The title and slug it added may still be named in `fields`; the
 * id, dates and status may not, and take `label`.
 */
export interface PluginArchiveEntity {
  /** The label of every value `fields` does not name. */
  readonly label?: DataLabel;
  /**
   * Fields by name, in place of `label`. Without `label`, a field of the
   * entity not named here stays out of every archive, and the archive says
   * so.
   */
  readonly fields?: Readonly<Record<string, DataLabel>>;
  /**
   * Fields that describe this site rather than its content (its addresses,
   * a code another service gave it): carried only in a backup, never in an
   * export, whatever their label.
   */
  readonly siteSpecific?: readonly string[];
  /** A runtime entity a backup carries and an export never does. */
  readonly keptInBackups?: true;
  /** Fields that hold ids though they are not relationships, by name. */
  readonly references?: Readonly<Record<string, PluginArchiveFieldReference>>;
}

/**
 * @experimental `contributes.archive`: how a plugin's own data goes into an
 * archive and comes back out of one. See each member.
 */
export interface PluginArchiveDeclaration {
  /**
   * Each of the plugin's own tables an archive carries, by the name it is
   * declared with (`defineTable("redirects", ...)`), in the order an import
   * writes them: a table whose rows name another's comes after it.
   */
  readonly tables?: Readonly<Record<string, PluginArchiveTable>>;
  /**
   * What the plugin works out from other data and rebuilds in `rebuild`
   * rather than archives: its own tables by declared name, and its
   * collections and Singles by declared slug. An archive leaves them out.
   */
  readonly derived?: {
    readonly tables?: readonly string[];
    readonly collections?: readonly string[];
    readonly singles?: readonly string[];
  };
  /**
   * The labels of the columns this plugin adds to core's tables (`users`,
   * `media`, ...), by table and then by column key. A column it adds with no
   * label here stays out of every archive, and the archive says so.
   */
  readonly columns?: Readonly<
    Record<string, Readonly<Record<string, DataLabel>>>
  >;
  /**
   * The references a value of each field type this plugin adds holds, by the
   * field type's `type`: one visit over the value that hands each reference
   * to `at` and stores what `at` answers in its place. An import uses it to
   * rewrite ids and media addresses that changed. A reference to a
   * collection the plugin contributes names it by the slug it declares; core
   * looks it up as the site names it. A shape whose value cannot say on its
   * own which parts are references declares `prepare(ctx)`, which core calls
   * once per run, before any value is visited, and hands its answer to every
   * visit as `lookups`. A field type with none is read as JSON, for media
   * addresses under `src` or `url`.
   */
  readonly references?: Readonly<Record<string, PluginReferenceShape>>;
  /**
   * The labels of the plugin's own collections, by the slug it declares.
   * One not named here travels as content, as an app's collections do.
   */
  readonly collections?: Readonly<Record<string, PluginArchiveEntity>>;
  /** The labels of the plugin's own Singles, by the slug it declares. */
  readonly singles?: Readonly<Record<string, PluginArchiveEntity>>;
  /**
   * The labels of the plugin's settings, by top-level key: one of the six,
   * or `{ label: "runtime", keptInBackups: true }` for a setting of this site
   * alone, which goes in its own backup and never to another site. A key
   * holding a secret the plugin declared stays secret whatever this says. A
   * key left out stays out of every archive, and the archive says so; so do
   * all of a plugin's settings when it labels none.
   */
  readonly settings?: Readonly<Record<string, RowLabel>>;
  /**
   * Rebuild what is declared `derived`, and whatever the plugin's hooks keep
   * up to date as entries change (usage counts, address claims, problem
   * lists): an import or restore writes entries without running any hook, and
   * calls this once when it ends, also when it ended early. Required when
   * anything is declared `derived`.
   */
  rebuild?(
    ctx: PluginContext,
    imported: PluginDataImported
  ): Promise<void> | void;
}
