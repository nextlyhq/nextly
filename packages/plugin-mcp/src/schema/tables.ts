/**
 * The MCP plugin's own table: the AI apps the site knows, one row per app
 * identity.
 *
 * An app is known in one of two ways. It publishes a client metadata
 * document at an https address, which is its client ID, and the site keeps
 * what that document said for a while rather than fetching it on every
 * sign-in. Or a person who manages AI access added it by hand, for an app
 * that publishes no document, and the site gave it an opaque client ID to
 * paste into the app.
 *
 * Created as `mcp__apps` on every dialect. No admin screen, REST route or
 * Direct API path reads it: only this plugin does, through `ctx.db`.
 *
 * @module schema/tables
 */
import {
  col,
  type ColumnBuilder,
  defineTable,
  type TableDefinition,
} from "@nextlyhq/plugin-sdk/schema";

/** The prefix every table of this plugin is created under. */
export const SCHEMA_PREFIX = "mcp";

/**
 * The schema version the database must have applied before the plugin starts.
 * It moves with every migration module.
 */
export const SCHEMA_VERSION = 1;

/** A person's id, as core stores it. */
const PERSON_ID = 36;

/** The columns of {@link apps}, as `defineTable` checks and publishes them. */
type AppsColumns = {
  readonly id: ColumnBuilder<string, false, false> & {
    readonly generated: "uuidv7";
  };
  readonly kind: ColumnBuilder<string, false, false>;
  readonly clientId: ColumnBuilder<string, false, false>;
  readonly clientKey: ColumnBuilder<string, false, false>;
  readonly nameKey: ColumnBuilder<string, true, false>;
  readonly name: ColumnBuilder<string, false, false>;
  readonly host: ColumnBuilder<string, true, false>;
  readonly redirectUris: ColumnBuilder<string, false, false>;
  readonly metadataHash: ColumnBuilder<string, true, false>;
  readonly metadataFetchedAt: ColumnBuilder<Date, true, false>;
  readonly metadataExpiresAt: ColumnBuilder<Date, true, false>;
  readonly createdBy: ColumnBuilder<string, true, false>;
  readonly createdAt: ColumnBuilder<Date, false, false>;
  readonly removedAt: ColumnBuilder<Date, true, false>;
};

/**
 * One row per app identity.
 *
 * - `kind` is `metadata-document` or `by-hand`.
 * - `clientId` is the client ID exactly as the app sends it: the document's
 *   address, or `nextly-app-` and 22 letters and digits for an app added by
 *   hand. It is compared as a plain string and never normalised.
 * - `clientKey` is the SHA-256 of `clientId` as 64 hex digits, and the unique
 *   index is on it rather than on `clientId`: MySQL cannot index long text,
 *   and its default collation would treat two client IDs differing only in
 *   letter case as one, where the hash keeps them apart on every dialect.
 * - `nameKey` is the SHA-256 of a live app added by hand's name in lower
 *   case, unique, so one live app holds a name and a repeated add finds the
 *   app it made. Null for a document, and once an app is removed, which frees
 *   the name; every dialect lets a unique index hold many nulls.
 * - `host` is who published the app's details: the client ID's hostname for
 *   a metadata document, and null for an app added by hand, whose details
 *   nobody published.
 * - `redirectUris` is the JSON array of the addresses the app may return to,
 *   each exactly as written.
 * - `metadataHash`, `metadataFetchedAt` and `metadataExpiresAt` are the
 *   document's: the SHA-256 of what consent shows from it, when it was last
 *   fetched, and until when that copy is used without fetching again. Null
 *   for an app added by hand.
 * - `createdBy` is the person who added an app by hand; null for a document.
 * - `removedAt` is set when an app added by hand is removed. The row stays,
 *   so its client ID is never given out again.
 */
export const apps: TableDefinition<"apps", AppsColumns> = defineTable<
  "apps",
  AppsColumns
>(
  "apps",
  {
    id: col.id(),
    kind: col.varchar(32),
    clientId: col.longText(),
    clientKey: col.char(64),
    nameKey: col.char(64, { nullable: true }),
    name: col.varchar(200),
    host: col.varchar(255, { nullable: true }),
    redirectUris: col.longText(),
    metadataHash: col.char(64, { nullable: true }),
    metadataFetchedAt: col.timestamp({ nullable: true }),
    metadataExpiresAt: col.timestamp({ nullable: true }),
    createdBy: col.varchar(PERSON_ID, { nullable: true }),
    createdAt: col.timestamp(),
    removedAt: col.timestamp({ nullable: true }),
  },
  {
    indexes: [
      { columns: ["clientKey"], unique: true },
      { columns: ["nameKey"], unique: true },
      // The list of apps added by hand reads by kind, newest first.
      { columns: ["kind", "createdAt"] },
    ],
  }
);

/** Every table this plugin declares, in the order its migrations create them. */
export const MCP_TABLES: readonly [typeof apps] = [apps];
