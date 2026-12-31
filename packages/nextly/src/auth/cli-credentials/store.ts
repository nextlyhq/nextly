/**
 * Where CLI credentials are kept: `nextly_cli_credentials`, through the
 * adapter, the same on every dialect.
 *
 * The service decides; this module only reads and writes rows. Its one
 * subtle write is {@link CliCredentialStore.rotate}, a compare-and-set on
 * the refresh generation: of two renewals presenting the same token, exactly
 * one moves the row, and the other learns it lost. The generation always
 * moves, so the count MySQL reports (changed rows, not matched) is the
 * matched count too.
 *
 * Every statement names only the columns the table has, so a database
 * `nextly migrate` has not yet brought up to this release keeps its CLI
 * sign-ins and agent passes working: see {@link liveColumnsOf}.
 *
 * @module auth/cli-credentials/store
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type {
  SelectOptions,
  TransactionContext,
  WhereClause,
  WhereCondition,
} from "@nextlyhq/adapter-drizzle/types";
import {
  aliasedTable,
  and,
  desc,
  eq,
  exists,
  getColumns,
  gt,
  inArray,
  isNull,
  ne,
  or,
  sql,
  type SQLWrapper,
} from "drizzle-orm";

import { getDialectTables } from "../../database/index";
import { liveColumnNames } from "../../domains/schema/pipeline/diff/introspect-live";
import { NextlyError } from "../../errors/nextly-error";
import { CLI_CREDENTIALS_TABLE } from "../../schemas/cli-credentials/table-name";
import { userRoleAssignmentsInForce } from "../../services/lib/role-assignments";
import { serializeOnSqlite } from "../../shared/lib/run-adapter-transaction";
import {
  readSessionStanding,
  type SessionStanding,
} from "../session/session-standing";

import { storedAiAppCeiling, type AiAppCeiling } from "./ai-app-ceiling";
import {
  isCliCredentialPurpose,
  type CliCredentialDoor,
  type CliCredentialPurpose,
} from "./purposes";

/** Why a credential was ended before its time. */
export type CliCredentialRevokeReason =
  /** The person signed out, or revoked it from their account. */
  | "revoked"
  /** A refresh token already replaced was presented again. */
  | "refresh-reused"
  /** The person was deactivated, or their sessions were ended. */
  | "account-ended"
  /** The AI-app connection the pass was issued for was revoked. */
  | "connection-revoked"
  /** The person no longer holds a role they held when they consented. */
  | "role-lost"
  /**
   * An AI-app pass's code was presented by another client, address or PKCE
   * verifier than it was issued to, or its refresh token by another client.
   */
  | "binding-mismatch";

/** One stored credential. Times are milliseconds since the epoch. */
export interface CliCredentialRow {
  id: string;
  purpose: CliCredentialPurpose;
  userId: string;
  familyId: string;
  parentId: string | null;
  agentName: string | null;
  door: string;
  machine: string | null;
  refreshTokenHash: string | null;
  refreshGeneration: number;
  /** The person's session epoch when the sign-in was made. */
  sessionEpoch: number;
  createdAt: number;
  lastUsedAt: number | null;
  idleEndsAt: number | null;
  endsAt: number;
  revokedAt: number | null;
  revokedReason: string | null;
  /**
   * The AI-app connection an AI-app pass was issued for, by the id its door
   * gave; null on every other credential.
   */
  connectionId: string | null;
  /**
   * The ids of the roles the person held when they consented to an AI-app
   * pass; null on every other credential. The pass stands only while they
   * hold every one of them.
   */
  allowedByRoles: readonly string[] | null;
  /**
   * The resource an AI-app pass was consented for, such as the AI apps'
   * door's address: its access tokens are signed for it and accepted only
   * where it is served. Null on every other credential.
   */
  audience: string | null;
  /**
   * The client an AI-app pass was issued to, as its door names it: its code
   * is exchanged, and its refresh token renewed, only by that client. Null on
   * every other credential.
   */
  clientId: string | null;
  /**
   * The redirect address the AI app gave when the person consented; the
   * code is exchanged only by a request naming the same one. Null on every
   * other credential.
   */
  redirectUri: string | null;
  /**
   * The PKCE challenge (S256) the AI app gave when the person consented: the
   * code is exchanged only with the verifier whose SHA-256 it is. Null on
   * every other credential.
   */
  codeChallenge: string | null;
  /**
   * What the person allowed, in the door's own words, kept for the door to
   * read back; core never interprets it. Null when the door gave none, and
   * on every other credential.
   */
  scope: string | null;
  /**
   * What the person allowed an AI-app pass: the level and the collections.
   * Null on every other credential, and on an AI-app pass whose row holds
   * none or one that cannot be read, which the service refuses.
   */
  ceiling: AiAppCeiling | null;
  /**
   * The plugin that began an AI-app pass, by its boot-time name: no other
   * plugin may check, renew or end it. Null on every other credential, and
   * on an AI-app pass whose row holds none, which the service refuses.
   */
  issuedBy: string | null;
}

/** A renewal's write: the replacement token's hash, at the next generation. */
export interface CliCredentialRotation {
  id: string;
  /** The generation the presented token was issued at. */
  fromGeneration: number;
  refreshTokenHash: string;
  usedAt: number;
  idleEndsAt: number;
}

/** Which standing credentials a read asks for; each condition narrows it. */
export interface StandingFilter {
  /** One person's credentials, or everybody's with null. */
  person: string | null;
  /** Only credentials for this door. */
  door: CliCredentialDoor;
  /** The moment they stand at, in milliseconds since the epoch. */
  now: number;
  /** Only credentials with one of these ids. */
  ids?: readonly string[];
  /** Only credentials of this purpose. */
  purpose?: CliCredentialPurpose;
  /** Only credentials of one of these families, by the sign-in's id. */
  families?: readonly string[];
}

/** One credential {@link CliCredentialStore.end} ended, and whose it was. */
export type EndedCredential = Pick<
  CliCredentialRow,
  "id" | "userId" | "familyId" | "purpose"
>;

/** The reads and writes the credential service makes. */
export interface CliCredentialStore {
  insert(row: CliCredentialRow): Promise<void>;
  /** The rows with these ids that exist, in no particular order. */
  find(ids: readonly string[]): Promise<CliCredentialRow[]>;
  /** Every credential issued for an AI-app connection, revoked or not. */
  findForConnection(connectionId: string): Promise<CliCredentialRow[]>;
  /** The same for each of these connections, at most 500, in no particular order. */
  findForConnections(
    connectionIds: readonly string[]
  ): Promise<CliCredentialRow[]>;
  /** A person's credentials not revoked yet, in no particular order. */
  findUnrevokedFor(userId: string): Promise<CliCredentialRow[]>;
  /**
   * One page of the credentials that stand, newest first, with how many
   * stand in all: not revoked, before both their end and their idle end, of
   * an active person at the session epoch they were made at, and, for an
   * agent pass, made from a sign-in that stands itself. Judged, ordered and
   * paged in the database, so the rows and the total are one answer and a
   * page costs the same however many ended rows there are.
   */
  findStanding(
    filter: StandingFilter,
    page: { limit: number; offset: number }
  ): Promise<{ rows: CliCredentialRow[]; total: number }>;
  /**
   * Whether the person is active and at which session epoch, read from
   * their user row as the admin's sessions read it; null when there is no
   * such person.
   */
  standingOf(userId: string): Promise<SessionStanding | null>;
  /**
   * The ids of the roles assigned to the person and in force now: an
   * assignment past its expiry is left out, as every access decision leaves
   * it out.
   */
  rolesInForce(userId: string): Promise<readonly string[]>;
  /**
   * Replace the refresh token if the row is still at `fromGeneration` and
   * not revoked. True when this call moved it; false when another renewal
   * got there first or the row was revoked.
   */
  rotate(change: CliCredentialRotation): Promise<boolean>;
  /**
   * End every credential not ended yet that matches: one credential by its
   * id, a whole family by its sign-in's id, everything issued for an AI-app
   * connection (with `audienceIn`, only a pass consented for one of those
   * audiences, and with `issuedBy`, only a pass that plugin issued or one that
   * names no issuer, both decided in the same write), or everything a person
   * holds. Answers how many this call ended.
   */
  revoke(
    match:
      | { id: string }
      | { familyId: string }
      | {
          connectionId: string;
          audienceIn?: readonly string[];
          issuedBy?: string;
        }
      | { userId: string },
    at: number,
    reason: CliCredentialRevokeReason
  ): Promise<number>;
  /**
   * End these credentials, and with a sign-in every credential of its
   * family, answering exactly the ones this call ended: of two calls ending
   * one credential at once, one answers it. `record` runs in the same
   * transaction with what it ended, so the ends and their record commit
   * together or not at all; it is not called when nothing was ended.
   */
  end(
    ids: readonly string[],
    ending: {
      at: number;
      reason: CliCredentialRevokeReason;
      record?: (
        ended: readonly EndedCredential[],
        tx: TransactionContext
      ) => Promise<void>;
    }
  ): Promise<EndedCredential[]>;
}

const COLUMNS = [
  "id",
  "purpose",
  "userId",
  "familyId",
  "parentId",
  "agentName",
  "door",
  "machine",
  "refreshTokenHash",
  "refreshGeneration",
  "sessionEpoch",
  "createdAt",
  "lastUsedAt",
  "idleEndsAt",
  "endsAt",
  "revokedAt",
  "revokedReason",
  "connectionId",
  "allowedByRoles",
  "audience",
  "clientId",
  "redirectUri",
  "codeChallenge",
  "scope",
  "ceiling",
  "issuedBy",
] as const satisfies readonly (keyof CliCredentialRow)[];

/** One of the table's columns, by the name the store reads it under. */
type CliCredentialColumn = (typeof COLUMNS)[number];

/** A row as read: a column the table lacks is absent, and reads as null. */
type RawRow = Partial<Record<CliCredentialColumn, unknown>>;

/**
 * The only columns the table may lack: the nine only an AI-app pass uses,
 * which a database `nextly migrate` has not yet brought up to this release
 * may not have. Any other column missing refuses every statement, naming
 * `nextly migrate` ({@link notMigratedFor}), since reading it as null could
 * let a credential through: a missing `revoked_at` would read as "not
 * revoked", a missing `idle_ends_at` as "no idle end".
 *
 * A listed column the table lacks reads as null, so a null in each must
 * mean the credential is refused or that the column is unused, never that a
 * check passed. Each holds:
 *
 * - `connectionId`, `allowedByRoles`, `audience`, `clientId`, `redirectUri`
 *   and `codeChallenge`: null and unused on a CLI sign-in and an agent pass;
 *   an AI-app pass without any one of them is refused ({@link rowFrom}). A
 *   filter on one the table lacks matches nothing.
 * - `scope`: null and unused on a CLI sign-in and an agent pass. On an
 *   AI-app pass a null is stored when its door gave none, so a null alone
 *   cannot refuse it: an AI-app pass is neither made nor read on a table
 *   lacking it instead ({@link listedColumnsNeededBy}), and is never read as
 *   one whose door gave no scope.
 * - `ceiling` and `issuedBy`: null and unused on a CLI sign-in and an agent
 *   pass; the service refuses an AI-app pass without either. The row itself
 *   is still read, on a table lacking them too ({@link ENDED_WITHOUT}), so
 *   its connection stays taken and can still be ended.
 */
const OPTIONAL_COLUMNS: readonly CliCredentialColumn[] = [
  "connectionId",
  "allowedByRoles",
  "audience",
  "clientId",
  "redirectUri",
  "codeChallenge",
  "scope",
  "ceiling",
  "issuedBy",
];

/**
 * The listed columns an AI-app pass is read without: one lacking either is
 * refused by the service, so reading it lets nothing through, and it must be
 * read for its own token to end it.
 */
const ENDED_WITHOUT: readonly CliCredentialColumn[] = ["ceiling", "issuedBy"];

/** The columns no statement runs without, derived from the optional ones. */
const REQUIRED_COLUMNS = COLUMNS.filter(
  column => !OPTIONAL_COLUMNS.includes(column)
);

/**
 * Which of {@link OPTIONAL_COLUMNS} a credential of `purpose` needs the
 * table to have, whatever values it holds: an AI-app pass is stored in every
 * one of them, so it is not made ({@link CliCredentialStore.insert}) on a
 * table lacking any, nor read ({@link rowFrom}) on one lacking any but those
 * of {@link ENDED_WITHOUT}; every other credential needs none. The one rule
 * both decide by.
 */
function listedColumnsNeededBy(
  purpose: unknown,
  to: "make" | "read"
): readonly CliCredentialColumn[] {
  if (purpose !== "ai-app-pass") return [];
  return to === "make"
    ? OPTIONAL_COLUMNS
    : OPTIONAL_COLUMNS.filter(column => !ENDED_WITHOUT.includes(column));
}

/**
 * How long a read of the table's columns that found one missing stands: a
 * server running when `nextly migrate` adds the columns reads them within
 * this long, without asking the database on every statement until then.
 */
const LIVE_COLUMNS_RECHECK_MS = 60_000;

/** A read of the table's columns, kept for an adapter. */
interface LiveColumnsRead {
  columns: Promise<ReadonlySet<CliCredentialColumn>>;
  /** When the read began, by the clock of the store that began it. */
  startedAt: number;
  /** Whether it found every column: such a read stands for good. */
  complete: boolean;
}

/**
 * The columns the table has in each adapter's database, kept per adapter and
 * shared by every store made over it, since one is made per request.
 */
const liveColumnsByAdapter = new WeakMap<DrizzleAdapter, LiveColumnsRead>();

/**
 * The columns `nextly_cli_credentials` has in `adapter`'s database: the one
 * answer every statement of the store is built from.
 *
 * A database `nextly migrate` has not yet brought up to this release lacks
 * the columns added since, and a statement naming one fails. So a read
 * selects only the columns the table has, and a missing one reads as null;
 * an insert writes only those, and is refused, naming `nextly migrate`, when
 * the credential has a value for one that is missing; and a query filtering
 * on a missing column finds nothing, since no row can hold a value in it. A
 * revocation that also matches rows holding nothing there leaves the
 * condition out instead, since every row then meets it.
 *
 * Kept per adapter rather than read per statement, as the workflow sweep
 * keeps its table. A read that found every column stands for good; one that
 * found any missing stands for {@link LIVE_COLUMNS_RECHECK_MS}, aged by
 * `now`, so a server running when `nextly migrate` adds them reads them
 * again. `fresh` reads anew whatever is kept, for a statement that would
 * otherwise act on a column being missing. A failed read is not kept, so the
 * next statement asks again.
 */
function liveColumnsOf(
  adapter: DrizzleAdapter,
  now: number,
  { fresh }: { fresh: boolean }
): Promise<ReadonlySet<CliCredentialColumn>> {
  const kept = liveColumnsByAdapter.get(adapter);
  if (
    kept !== undefined &&
    !fresh &&
    (kept.complete || now - kept.startedAt < LIVE_COLUMNS_RECHECK_MS)
  ) {
    return kept.columns;
  }
  const read: LiveColumnsRead = {
    columns: readLiveColumns(adapter),
    startedAt: now,
    complete: false,
  };
  liveColumnsByAdapter.set(adapter, read);
  read.columns.then(
    columns => {
      read.complete = columns.size === COLUMNS.length;
    },
    () => {
      if (liveColumnsByAdapter.get(adapter) === read) {
        liveColumnsByAdapter.delete(adapter);
      }
    }
  );
  return read.columns;
}

/** The table as the running dialect declares it, and its columns. */
function declaredTable(adapter: DrizzleAdapter) {
  const { nextlyCliCredentials } = getDialectTables(
    adapter.getCapabilities().dialect
  );
  return {
    table: nextlyCliCredentials,
    columns: getColumns(nextlyCliCredentials),
  };
}

/** The store's columns the table has now, as the database reports them. */
async function readLiveColumns(
  adapter: DrizzleAdapter
): Promise<ReadonlySet<CliCredentialColumn>> {
  const live = (
    await liveColumnNames(
      adapter.getDrizzle(),
      adapter.getCapabilities().dialect,
      [CLI_CREDENTIALS_TABLE]
    )
  ).get(CLI_CREDENTIALS_TABLE.toLowerCase());
  // No table at all: every column is named, as before this read, so each
  // statement fails on the missing table rather than on what it selects.
  if (live === undefined) return new Set(COLUMNS);
  const { columns } = declaredTable(adapter);
  return new Set(
    COLUMNS.filter(column => live.has(columns[column].name.toLowerCase()))
  );
}

/** Whether the table lacks any of `columns`, so no row can match on them. */
function lacksAny(
  live: ReadonlySet<CliCredentialColumn>,
  columns: readonly CliCredentialColumn[]
): boolean {
  return columns.some(column => !live.has(column));
}

/** What a revocation matches, as the store's `revoke` takes it. */
type RevokeMatch = Parameters<CliCredentialStore["revoke"]>[0];

/** One condition of a revocation's match, on one of the store's columns. */
type RevokeCondition =
  | {
      column: CliCredentialColumn;
      op: "=";
      value: string;
      /** Whether a row holding nothing in the column matches too. */
      orNull?: true;
    }
  | { column: CliCredentialColumn; op: "IN"; value: string[]; orNull?: never };

/** A condition of a revocation's match, as the adapter takes it. */
function whereOf(condition: RevokeCondition): WhereCondition | WhereClause {
  const { column, op, value } = condition;
  const matches = { column, op, value };
  return condition.orNull === true
    ? { or: [matches, { column, op: "IS NULL" }] }
    : matches;
}

/**
 * The conditions a revocation's match filters on, beside the row not being
 * ended yet: the one statement of which columns it reads.
 */
function revokeMatching(match: RevokeMatch): RevokeCondition[] {
  if ("id" in match) return [{ column: "id", op: "=", value: match.id }];
  if ("familyId" in match) {
    return [{ column: "familyId", op: "=", value: match.familyId }];
  }
  if ("userId" in match) {
    return [{ column: "userId", op: "=", value: match.userId }];
  }
  return [
    { column: "connectionId", op: "=", value: match.connectionId },
    // A connection ended for one plugin matches only that plugin's
    // audiences, in this one statement, so no read can go stale before it.
    ...(match.audienceIn === undefined
      ? []
      : [
          {
            column: "audience" as const,
            op: "IN" as const,
            value: [...match.audienceIn],
          },
        ]),
    // And only a pass that plugin issued, since another plugin may hold the
    // audience at a later start, or one that names no issuer: that one is
    // refused everywhere already, so ending it takes nothing from any plugin.
    ...(match.issuedBy === undefined
      ? []
      : [
          {
            column: "issuedBy" as const,
            op: "=" as const,
            value: match.issuedBy,
            orNull: true as const,
          },
        ]),
  ];
}

/**
 * Write `written` naming only the columns the table has. Drizzle's insert
 * names every column the table declares, a missing one too, so a table
 * `nextly migrate` has not brought up is written by this statement instead:
 * built from the declared columns, each value encoded by its column as an
 * insert through the table encodes it, and run on a transaction of its own,
 * the adapter's way to run a statement that returns no rows.
 */
async function insertLiveColumns(
  adapter: DrizzleAdapter,
  written: Record<string, unknown>,
  live: ReadonlySet<CliCredentialColumn>
): Promise<void> {
  const { table, columns } = declaredTable(adapter);
  const named = COLUMNS.filter(column => live.has(column));
  const statement = sql`INSERT INTO ${table} (${sql.join(
    named.map(column => sql.identifier(columns[column].name)),
    sql`, `
  )}) VALUES (${sql.join(
    named.map(column => sql.param(written[column], columns[column])),
    sql`, `
  )})`;
  await adapter.transaction(async tx => {
    await tx.runStatement(statement);
  });
}

/**
 * A statement that needs columns the table lacks, refused before it runs:
 * the message names the command that adds them, and the columns go to the
 * log alone. `refused` says what is refused: one credential being made,
 * which needs a column only it holds a value in, or every statement, when a
 * column outside {@link OPTIONAL_COLUMNS} is missing.
 */
function notMigratedFor(
  missing: readonly CliCredentialColumn[],
  refused: "this-credential" | "every-statement"
): NextlyError {
  return NextlyError.conflict({
    reason: "state",
    message:
      refused === "this-credential"
        ? "This site's database has not been migrated for this credential yet, so it was not made. Run `nextly migrate`, then try again."
        : "This site's database has not been migrated for CLI sign-ins and agent passes yet. Run `nextly migrate`, then try again.",
    logContext: {
      reason: "cli-credentials-not-migrated",
      table: CLI_CREDENTIALS_TABLE,
      missing,
    },
  });
}

/** A text column's value, or null when it holds none. */
function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/**
 * A column kept as bytes on MySQL, so it compares exactly there (the
 * connection id, the audience and the issuing plugin): MySQL hands it back as
 * bytes, the other dialects as text. Both read as the same text, decoded as
 * UTF-8.
 */
function exactText(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (value instanceof Uint8Array) return new TextDecoder().decode(value);
  return null;
}

/**
 * A number column's value, or null when it holds none. Drivers hand back a
 * big integer as a number, a bigint or a numeric string depending on the
 * dialect and its settings; all three read the same.
 */
function time(value: unknown): number | null {
  if (typeof value === "number") return value;
  if (typeof value === "bigint" || typeof value === "string") {
    const read = Number(value);
    return Number.isFinite(read) ? read : null;
  }
  return null;
}

/**
 * The role ids a row's `allowed_by_roles` holds, stored as a JSON array of
 * strings; null for no value or one that is not such an array.
 */
function roleIds(value: unknown): readonly string[] | null {
  if (typeof value !== "string") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  return Array.isArray(parsed) &&
    parsed.every((id): id is string => typeof id === "string")
    ? parsed
    : null;
}

/**
 * A row as the service reads it, or null for one it cannot trust: a purpose
 * that is none of the known ones, a required value missing, or an AI-app
 * pass without its connection, the roles it was allowed by, its audience,
 * or the client, redirect address and challenge its code is bound to. An
 * AI-app pass read from a table lacking a column it needs
 * ({@link listedColumnsNeededBy}; `live` is the columns it was read in) is
 * refused too, so a missing `scope` never reads as a door that gave none.
 * Such a row is never acted on, so it refuses its token rather than guessing.
 */
function rowFrom(
  raw: RawRow,
  live: ReadonlySet<CliCredentialColumn>
): CliCredentialRow | null {
  const id = text(raw.id);
  const userId = text(raw.userId);
  const familyId = text(raw.familyId);
  const door = text(raw.door);
  const refreshGeneration = time(raw.refreshGeneration);
  const sessionEpoch = time(raw.sessionEpoch);
  const createdAt = time(raw.createdAt);
  const endsAt = time(raw.endsAt);
  const connectionId = exactText(raw.connectionId);
  const allowedByRoles = roleIds(raw.allowedByRoles);
  const audience = exactText(raw.audience);
  const clientId = text(raw.clientId);
  const redirectUri = text(raw.redirectUri);
  const codeChallenge = text(raw.codeChallenge);
  if (
    !isCliCredentialPurpose(raw.purpose) ||
    id === null ||
    userId === null ||
    familyId === null ||
    door === null ||
    refreshGeneration === null ||
    sessionEpoch === null ||
    createdAt === null ||
    endsAt === null ||
    lacksAny(live, listedColumnsNeededBy(raw.purpose, "read")) ||
    (raw.purpose === "ai-app-pass" &&
      (connectionId === null ||
        allowedByRoles === null ||
        audience === null ||
        clientId === null ||
        redirectUri === null ||
        codeChallenge === null))
  ) {
    return null;
  }
  return {
    id,
    purpose: raw.purpose,
    userId,
    familyId,
    parentId: text(raw.parentId),
    agentName: text(raw.agentName),
    door,
    machine: text(raw.machine),
    refreshTokenHash: text(raw.refreshTokenHash),
    refreshGeneration,
    sessionEpoch,
    createdAt,
    lastUsedAt: time(raw.lastUsedAt),
    idleEndsAt: time(raw.idleEndsAt),
    endsAt,
    revokedAt: time(raw.revokedAt),
    revokedReason: text(raw.revokedReason),
    connectionId,
    allowedByRoles,
    audience,
    clientId,
    redirectUri,
    codeChallenge,
    scope: text(raw.scope),
    ceiling: storedAiAppCeiling(raw.ceiling),
    issuedBy: exactText(raw.issuedBy),
  };
}

/** A row as it is written: the roles and the ceiling as their JSON text. */
function writtenRow(row: CliCredentialRow): Record<string, unknown> {
  return {
    ...row,
    allowedByRoles:
      row.allowedByRoles === null ? null : JSON.stringify(row.allowedByRoles),
    ceiling: row.ceiling === null ? null : JSON.stringify(row.ceiling),
  };
}

/** The narrow view of the Drizzle handle the role read goes through. */
interface RoleSelect {
  select(columns: Record<string, unknown>): {
    from(table: unknown): {
      where(condition: unknown): Promise<Array<{ roleId: unknown }>>;
    };
  };
}

/** The narrow view of the Drizzle handle the standing reads go through. */
interface StandingSelect {
  select(columns: Record<string, unknown>): {
    from(table: unknown): {
      innerJoin(
        table: unknown,
        on: unknown
      ): {
        where(condition: unknown): PromiseLike<Array<{ total: unknown }>> & {
          orderBy(...order: unknown[]): {
            limit(limit: number): {
              offset(offset: number): PromiseLike<RawRow[]>;
            };
          };
        };
      };
      where(condition: unknown): SQLWrapper;
    };
  };
}

/** The table's columns, as a condition on one of its rows names them. */
type CredentialColumns = ReturnType<typeof declaredTable>["table"];

/** A credential's own row stands at `now`: not revoked, and before both ends. */
function ownRowStands(row: CredentialColumns, now: number) {
  return and(
    isNull(row.revokedAt),
    gt(row.endsAt, now),
    or(isNull(row.idleEndsAt), gt(row.idleEndsAt, now))
  );
}

/**
 * How often an end that lost to another write at the same moment is run
 * again, after the adapter's wait.
 */
const LOST_RACE_RETRIES = 3;

/** The store over a site's database. */
export function cliCredentialStore(
  adapter: DrizzleAdapter,
  options: {
    /**
     * The clock a kept read of the table's columns is aged by, in
     * milliseconds since the epoch; the system clock unless given.
     */
    now?: () => number;
  } = {}
): CliCredentialStore {
  const now = options.now ?? (() => Date.now());

  /**
   * The columns the table has, as kept for the adapter, except that each of
   * `needed`, and each column no statement runs without, is read as the
   * table is now: a kept read lacking one is read again past what is kept,
   * since `nextly migrate` may have added it since, so no statement skips a
   * revocation or refuses a credential on a stale read. A column no
   * statement runs without, still missing, refuses the statement.
   */
  async function liveColumns(
    needed: readonly CliCredentialColumn[] = []
  ): Promise<ReadonlySet<CliCredentialColumn>> {
    const kept = await liveColumnsOf(adapter, now(), { fresh: false });
    const live = lacksAny(kept, [...REQUIRED_COLUMNS, ...needed])
      ? await liveColumnsOf(adapter, now(), { fresh: true })
      : kept;
    const missing = REQUIRED_COLUMNS.filter(column => !live.has(column));
    if (missing.length > 0) throw notMigratedFor(missing, "every-statement");
    return live;
  }

  /**
   * The rows a select finds, in the columns the table has: `known`, when
   * the caller has read them already.
   */
  async function selectRows(
    options: Omit<SelectOptions, "columns">,
    known?: ReadonlySet<CliCredentialColumn>
  ): Promise<CliCredentialRow[]> {
    const live = known ?? (await liveColumns());
    const rows = await adapter.select<RawRow>(CLI_CREDENTIALS_TABLE, {
      ...options,
      columns: COLUMNS.filter(column => live.has(column)),
    });
    return rows.flatMap(raw => rowFrom(raw, live) ?? []);
  }

  /** The credentials issued for the connections `named` names. */
  async function forConnections(
    named: WhereCondition
  ): Promise<CliCredentialRow[]> {
    // Read as the table is now: a kept read from before `nextly migrate`
    // would find none of a connection's passes, and leave them standing.
    const live = await liveColumns(["connectionId"]);
    if (!live.has("connectionId")) return [];
    return selectRows({ where: { and: [named] } }, live);
  }

  return {
    async insert(row) {
      const written = writtenRow(row);
      // The columns this credential needs: each it holds a value in, and
      // every listed column its purpose needs whatever it holds (an AI-app
      // pass with no scope too, which could not be read back without the
      // column). Read as the table is now, so one `nextly migrate` added
      // since is written, not refused.
      const needed = [
        ...COLUMNS.filter(
          column => written[column] !== null && written[column] !== undefined
        ),
        ...listedColumnsNeededBy(row.purpose, "make"),
      ];
      const live = await liveColumns(needed);
      const missing = COLUMNS.filter(column => !live.has(column));
      if (missing.length === 0) {
        await adapter.insert(CLI_CREDENTIALS_TABLE, written);
        return;
      }
      // A needed column the table lacks: this credential needs what
      // `nextly migrate` adds, so nothing is written. A CLI sign-in and an
      // agent pass need none, and are written without those columns.
      const lacking = missing.filter(column => needed.includes(column));
      if (lacking.length > 0) throw notMigratedFor(lacking, "this-credential");
      await insertLiveColumns(adapter, written, live);
    },

    async find(ids) {
      if (ids.length === 0) return [];
      return selectRows({
        where: { and: [{ column: "id", op: "IN", value: [...ids] }] },
      });
    },

    findForConnection(connectionId) {
      return forConnections({
        column: "connectionId",
        op: "=",
        value: connectionId,
      });
    },

    async findForConnections(connectionIds) {
      // None asked for: an empty list isn't valid SQL on every database.
      if (connectionIds.length === 0) return [];
      return forConnections({
        column: "connectionId",
        op: "IN",
        value: [...connectionIds],
      });
    },

    async findUnrevokedFor(userId) {
      // By the person's index; a person holds a handful of rows, and ended
      // ones are filtered by the service, which owns what "ended" means.
      return selectRows({
        where: {
          and: [
            { column: "userId", op: "=", value: userId },
            { column: "revokedAt", op: "IS NULL" },
          ],
        },
      });
    },

    async findStanding(
      { person, door, now: at, ids, purpose, families },
      { limit, offset }
    ) {
      // None asked for: an empty IN list is not valid SQL on every dialect.
      if (ids?.length === 0 || families?.length === 0) {
        return { rows: [], total: 0 };
      }
      // The columns first, so a table missing one these conditions name is
      // refused before either statement runs, never by the count's error.
      const live = await liveColumns();
      const { table, columns } = declaredTable(adapter);
      const { users } = getDialectTables(adapter.getCapabilities().dialect);
      const db = adapter.getDrizzle<StandingSelect>();
      const signIn = aliasedTable(table, "pass_sign_in");
      const signInStands = db
        .select({ one: sql`1` })
        .from(signIn)
        .where(
          and(
            eq(signIn.id, table.familyId),
            eq(signIn.sessionEpoch, table.sessionEpoch),
            ownRowStands(signIn, at)
          )
        );
      const stands = and(
        ownRowStands(table, at),
        eq(table.door, door),
        or(ne(table.purpose, "agent-pass"), exists(signInStands)),
        person === null ? undefined : eq(table.userId, person),
        ids === undefined ? undefined : inArray(table.id, [...ids]),
        purpose === undefined ? undefined : eq(table.purpose, purpose),
        families === undefined
          ? undefined
          : inArray(table.familyId, [...families])
      );
      // The account as the sessions judge it: active, and at the epoch the
      // credential was made at, where none stored reads as zero.
      const ownersAccount = and(
        eq(users.id, table.userId),
        eq(users.isActive, true),
        eq(sql`coalesce(${users.sessionEpoch}, 0)`, table.sessionEpoch)
      );
      const named = Object.fromEntries(
        COLUMNS.filter(column => live.has(column)).map(column => [
          column,
          columns[column],
        ])
      );
      // Behind another request's open transaction on SQLite's one connection,
      // so an end still being made there is never read as made.
      return serializeOnSqlite(adapter, async () => {
        const raw = await db
          .select(named)
          .from(table)
          .innerJoin(users, ownersAccount)
          .where(stands)
          .orderBy(desc(table.createdAt), desc(table.id))
          .limit(limit)
          .offset(offset);
        const [counted] = await db
          .select({ total: sql`count(*)` })
          .from(table)
          .innerJoin(users, ownersAccount)
          .where(stands);
        return {
          rows: raw.flatMap(row => rowFrom(row, live) ?? []),
          total: time(counted?.total) ?? 0,
        };
      });
    },

    async standingOf(userId) {
      // The admin's own read of the two columns, uncached: a credential is
      // judged against the row as it is now, not as a process last saw it.
      return readSessionStanding(userId, adapter);
    },

    async rolesInForce(userId) {
      // The assignments in force now, under the condition every reader of
      // them that decides access shares, uncached: a pass is judged against
      // the person's roles as they are, not as a process last saw them.
      const { userRoles } = getDialectTables(adapter.getCapabilities().dialect);
      const db = adapter.getDrizzle<RoleSelect>();
      const rows = await db
        .select({ roleId: userRoles.roleId })
        .from(userRoles)
        .where(userRoleAssignmentsInForce(userRoles, userId, new Date()));
      return rows.map(row => String(row.roleId));
    },

    async rotate(change) {
      // Every column it writes and filters on is one no statement runs
      // without: a table missing one is refused, naming `nextly migrate`.
      await liveColumns();
      const moved = await adapter.updateCount(
        CLI_CREDENTIALS_TABLE,
        {
          refreshTokenHash: change.refreshTokenHash,
          refreshGeneration: change.fromGeneration + 1,
          lastUsedAt: change.usedAt,
          idleEndsAt: change.idleEndsAt,
        },
        {
          and: [
            { column: "id", op: "=", value: change.id },
            {
              column: "refreshGeneration",
              op: "=",
              value: change.fromGeneration,
            },
            { column: "revokedAt", op: "IS NULL" },
          ],
        }
      );
      return moved === 1;
    },

    async revoke(match, at, reason) {
      // No audience matches nothing: answered here, since an empty IN list
      // is not valid SQL on every dialect.
      if ("connectionId" in match && match.audienceIn?.length === 0) return 0;
      const matching = revokeMatching(match);
      const filtered = matching.map(condition => condition.column);
      // Read as the table is now, not as kept: a server running when
      // `nextly migrate` adds a column must still end what it matches.
      const live = await liveColumns(filtered);
      // A column the table lacks reads as holding nothing: a condition such a
      // row meets, the issuing plugin's, holds for every row and is not named.
      const named = matching.filter(
        condition => live.has(condition.column) || condition.orNull !== true
      );
      // Any other, such as the connection's, no row there can meet.
      if (named.some(condition => !live.has(condition.column))) return 0;
      return adapter.updateCount(
        CLI_CREDENTIALS_TABLE,
        { revokedAt: at, revokedReason: reason },
        {
          and: [...named.map(whereOf), { column: "revokedAt", op: "IS NULL" }],
        }
      );
    },

    async end(ids, { at, reason, record }) {
      if (ids.length === 0) return [];
      await liveColumns();
      const notEnded = { column: "revokedAt", op: "IS NULL" as const };
      const named = [...ids];
      // Which rows these are is read first, by their own ids and their
      // families', so the lock below names primary keys alone and never
      // holds a row this end is not about.
      const matching = await adapter.select<{ id: string }>(
        CLI_CREDENTIALS_TABLE,
        {
          columns: ["id"],
          where: {
            and: [
              notEnded,
              {
                or: [
                  { column: "id", op: "IN", value: named },
                  { column: "familyId", op: "IN", value: named },
                ],
              },
            ],
          },
        }
      );
      if (matching.length === 0) return [];
      const where = {
        and: [
          {
            column: "id",
            op: "IN" as const,
            value: matching.map(row => row.id),
          },
          notEnded,
        ],
      };
      return adapter.transaction(
        async tx => {
          // Locked in one order, so two ends of the same rows wait for each
          // other rather than deadlock, and the second finds none left. A
          // renewal that waits here then finds its row revoked, and loses.
          const ended = await tx.select<EndedCredential>(
            CLI_CREDENTIALS_TABLE,
            {
              columns: ["id", "userId", "familyId", "purpose"],
              where,
              orderBy: [{ column: "id", direction: "asc" }],
              forUpdate: true,
            }
          );
          if (ended.length === 0) return [];
          await tx.update(
            CLI_CREDENTIALS_TABLE,
            { revokedAt: at, revokedReason: reason },
            where
          );
          await record?.(ended, tx);
          return ended;
        },
        { retryCount: LOST_RACE_RETRIES }
      );
    },
  };
}
