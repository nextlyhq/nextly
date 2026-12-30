/**
 * The MCP plugin's own tables: the AI apps the site knows, one row per app
 * identity, the connections people made with them, and the apps the site
 * blocks.
 *
 * An app is known in one of two ways. It publishes a client metadata
 * document at an https address, which is its client ID, and the site keeps
 * what that document said for a while rather than fetching it on every
 * sign-in. Or a person who manages AI access added it by hand, for an app
 * that publishes no document, and the site gave it an opaque client ID to
 * paste into the app.
 *
 * Created as `mcp__apps`, `mcp__connections` and `mcp__blocked_apps` on every
 * dialect. No REST route of core's or Direct API path reads them: only this
 * plugin does, through `ctx.db`.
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

/** The width of core's own account id, for a column keyed to it. */
const ACCOUNT_ID = 191;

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
  readonly lastConnectedAt: ColumnBuilder<Date, true, false>;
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
 * - `lastConnectedAt` is when a person last connected the app, written before
 *   the connection is given out. It keeps an app being connected from being
 *   forgotten at the same moment (`oauth/document-rows.ts`).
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
    lastConnectedAt: col.timestamp({ nullable: true }),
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

/** The columns of {@link connections}. */
type ConnectionsColumns = {
  readonly id: ColumnBuilder<number, false, true> & {
    readonly kind: "serial";
  };
  readonly connectionId: ColumnBuilder<string, false, false>;
  readonly userId: ColumnBuilder<string, false, false>;
  readonly clientId: ColumnBuilder<string, false, false>;
  readonly clientKey: ColumnBuilder<string, false, false>;
  readonly appName: ColumnBuilder<string, false, false>;
  readonly appHost: ColumnBuilder<string, true, false>;
  readonly detailsHash: ColumnBuilder<string, true, false>;
  readonly level: ColumnBuilder<string, false, false>;
  readonly collections: ColumnBuilder<string, true, false>;
  readonly resource: ColumnBuilder<string, false, false>;
  readonly onThisComputer: ColumnBuilder<boolean, true, false>;
  readonly createdAt: ColumnBuilder<Date, false, false>;
  readonly pickedUpAt: ColumnBuilder<Date, true, false>;
  readonly renewedAt: ColumnBuilder<Date, true, false>;
  readonly unusedEndsAt: ColumnBuilder<Date, true, false>;
  readonly endsAt: ColumnBuilder<Date, true, false>;
  readonly endedAt: ColumnBuilder<Date, true, false>;
  readonly endedBecause: ColumnBuilder<string, true, false>;
  readonly endedByBlock: ColumnBuilder<string, true, false>;
};

/**
 * One row per connection a person allowed, whether or not it still stands.
 *
 * - `id` is given by the database as the row is written, higher for each
 *   later one, so it is the one order of connections, for everybody who asks.
 *   A time can't be: MySQL and SQLite keep it to the second, and two servers'
 *   clocks differ.
 * - `connectionId` is the id core knows the connection's pass by.
 * - `userId` is the person it acts for. Their account and their connections
 *   go together, in the transaction that deletes the account, whoever deletes
 *   it: core's passes are keyed to the account in the same way.
 * - `clientId` and `clientKey` are the app's, as `mcp__apps` has them. The
 *   app is named by them, not by its row there, so a connection is found
 *   whatever became of that row.
 * - `appName`, `appHost` and `detailsHash` are the app's details as the
 *   person was shown them.
 * - `level` and `collections` are what the person allowed, `collections` a
 *   JSON list of slugs: all of them are named too.
 * - `resource` is the door the connection is for, as its tokens name it: the
 *   site's own address, or another on the same database.
 * - `onThisComputer` is whether the app returned to the person's own computer
 *   when they allowed it, rather than to a website. With the times, all there
 *   is to tell apart two installs of one app: neither says which it is.
 * - `pickedUpAt` is when the app got its first tokens, and `endsAt` when they
 *   end whatever their use. Both null until then.
 * - `renewedAt` is when the app last got tokens, its first ones included. An
 *   app in use renews them every 15 minutes, so a call can be that much later.
 *   `unusedEndsAt` is when they end if it doesn't renew them again.
 * - `endedAt` is when this site ended it; null while it stands. Once it is set
 *   the connection is over, whatever core still holds of it.
 * - `endedBecause` is why (`ENDED_BECAUSE` in `oauth/sign-in/parts.ts`).
 * - `endedByBlock` is the `mcp__blocked_apps` row that ended it; null when
 *   something else did. No key: unblocking the app deletes that row.
 */
export const connections: TableDefinition<"connections", ConnectionsColumns> =
  defineTable<"connections", ConnectionsColumns>(
    "connections",
    {
      id: col.serial(),
      connectionId: col.varchar(36),
      userId: col.varchar(ACCOUNT_ID),
      clientId: col.longText(),
      clientKey: col.char(64),
      appName: col.varchar(200),
      appHost: col.varchar(255, { nullable: true }),
      detailsHash: col.char(64, { nullable: true }),
      level: col.varchar(32),
      collections: col.longText({ nullable: true }),
      resource: col.varchar(512),
      onThisComputer: col.boolean({ nullable: true }),
      createdAt: col.timestamp(),
      pickedUpAt: col.timestamp({ nullable: true }),
      renewedAt: col.timestamp({ nullable: true }),
      unusedEndsAt: col.timestamp({ nullable: true }),
      endsAt: col.timestamp({ nullable: true }),
      endedAt: col.timestamp({ nullable: true }),
      endedBecause: col.varchar(32, { nullable: true }),
      endedByBlock: col.varchar(36, { nullable: true }),
    },
    {
      indexes: [
        { columns: ["connectionId"], unique: true },
        // One person's connections to one app; and a person's, for the key.
        { columns: ["userId", "clientKey"] },
        // An app's connections that aren't ended, whoever's they are: the
        // table keeps the ended ones too, which are read by app only to block
        // one whose own row is gone.
        { columns: ["clientKey", "endedAt"] },
        // The people a block disconnected, counted from the index alone.
        { columns: ["endedByBlock", "userId"] },
      ],
      foreignKeys: [
        {
          columns: ["userId"],
          references: { table: "users", columns: ["id"] },
          onDelete: "cascade",
        },
      ],
    }
  );

/** The columns of {@link blockedApps}. */
type BlockedAppsColumns = {
  readonly id: ColumnBuilder<string, false, false> & {
    readonly generated: "uuidv7";
  };
  readonly clientId: ColumnBuilder<string, false, false>;
  readonly clientKey: ColumnBuilder<string, false, false>;
  readonly name: ColumnBuilder<string, false, false>;
  readonly host: ColumnBuilder<string, true, false>;
  readonly blockedBy: ColumnBuilder<string, true, false>;
  readonly blockedAt: ColumnBuilder<Date, false, false>;
};

/**
 * One row per app nobody may connect. Unblocking an app deletes its row; the
 * audit log keeps the history.
 *
 * - `clientId` and `clientKey` are the app's, as `mcp__apps` has them, and are
 *   what is blocked. No row there is pointed at, so a block and the name it
 *   is shown by stand whatever becomes of the app's own row.
 * - `name` and `host` are the app's as they were when it was blocked.
 * - `blockedBy` is who blocked it; null once their account is deleted.
 *
 * How many people lost a connection by it isn't kept here: it is counted from
 * the connections that name it.
 */
export const blockedApps: TableDefinition<"blocked_apps", BlockedAppsColumns> =
  defineTable<"blocked_apps", BlockedAppsColumns>(
    "blocked_apps",
    {
      id: col.id(),
      clientId: col.longText(),
      clientKey: col.char(64),
      name: col.varchar(200),
      host: col.varchar(255, { nullable: true }),
      blockedBy: col.varchar(ACCOUNT_ID, { nullable: true }),
      blockedAt: col.timestamp(),
    },
    {
      indexes: [
        { columns: ["clientKey"], unique: true },
        // The list reads newest first.
        { columns: ["blockedAt"] },
      ],
      foreignKeys: [
        {
          columns: ["blockedBy"],
          references: { table: "users", columns: ["id"] },
          onDelete: "set null",
        },
      ],
    }
  );

/** Every table this plugin declares, in the order its migrations create them. */
export const MCP_TABLES: readonly [
  typeof apps,
  typeof connections,
  typeof blockedApps,
] = [apps, connections, blockedApps];
