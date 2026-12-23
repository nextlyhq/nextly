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
 * @module auth/cli-credentials/store
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { getDialectTables } from "../../database/index";
import { CLI_CREDENTIALS_TABLE } from "../../schemas/cli-credentials/table-name";
import { userRoleAssignmentsInForce } from "../../services/lib/role-assignments";
import {
  readSessionStanding,
  type SessionStanding,
} from "../session/session-standing";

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

/** The reads and writes the credential service makes. */
export interface CliCredentialStore {
  insert(row: CliCredentialRow): Promise<void>;
  /** The rows with these ids that exist, in no particular order. */
  find(ids: readonly string[]): Promise<CliCredentialRow[]>;
  /** Every credential issued for an AI-app connection, revoked or not. */
  findForConnection(connectionId: string): Promise<CliCredentialRow[]>;
  /** A person's credentials not revoked yet, in no particular order. */
  findUnrevokedFor(userId: string): Promise<CliCredentialRow[]>;
  /**
   * One page of a person's credentials that still stand at `now`, newest
   * first, with how many stand in all: not revoked, made at their session
   * epoch, and before both their end and their idle end. Filtered, ordered
   * and paged in the database, so a person's list costs the same however
   * many ended rows they have.
   */
  findStandingFor(
    userId: string,
    query: {
      sessionEpoch: number;
      now: number;
      limit: number;
      offset: number;
      /** Only credentials for this door. */
      door: CliCredentialDoor;
    }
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
   * audiences, decided in the same write), or everything a person holds.
   */
  revoke(
    match:
      | { id: string }
      | { familyId: string }
      | { connectionId: string; audienceIn?: readonly string[] }
      | { userId: string },
    at: number,
    reason: CliCredentialRevokeReason
  ): Promise<void>;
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
] as const satisfies readonly (keyof CliCredentialRow)[];

type RawRow = Partial<Record<(typeof COLUMNS)[number], unknown>>;

/** A text column's value, or null when it holds none. */
function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/**
 * A column kept as bytes on MySQL, so it compares exactly there (the
 * connection id and the audience): MySQL hands it back as bytes, the other
 * dialects as text. Both read as the same text, decoded as UTF-8.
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
 * or the client, redirect address and challenge its code is bound to. Such a
 * row is never acted on, so it refuses its token rather than guessing.
 */
function rowFrom(raw: RawRow): CliCredentialRow | null {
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
  };
}

/** A row as it is written: the roles as their JSON text. */
function writtenRow(row: CliCredentialRow): Record<string, unknown> {
  return {
    ...row,
    allowedByRoles:
      row.allowedByRoles === null ? null : JSON.stringify(row.allowedByRoles),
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

/** The store over a site's database. */
export function cliCredentialStore(
  adapter: DrizzleAdapter
): CliCredentialStore {
  return {
    async insert(row) {
      await adapter.insert(CLI_CREDENTIALS_TABLE, writtenRow(row));
    },

    async find(ids) {
      if (ids.length === 0) return [];
      const rows = await adapter.select<RawRow>(CLI_CREDENTIALS_TABLE, {
        columns: [...COLUMNS],
        where: { and: [{ column: "id", op: "IN", value: [...ids] }] },
      });
      return rows.flatMap(raw => rowFrom(raw) ?? []);
    },

    async findForConnection(connectionId) {
      const rows = await adapter.select<RawRow>(CLI_CREDENTIALS_TABLE, {
        columns: [...COLUMNS],
        where: {
          and: [{ column: "connectionId", op: "=", value: connectionId }],
        },
      });
      return rows.flatMap(raw => rowFrom(raw) ?? []);
    },

    async findUnrevokedFor(userId) {
      // By the person's index; a person holds a handful of rows, and ended
      // ones are filtered by the service, which owns what "ended" means.
      const rows = await adapter.select<RawRow>(CLI_CREDENTIALS_TABLE, {
        columns: [...COLUMNS],
        where: {
          and: [
            { column: "userId", op: "=", value: userId },
            { column: "revokedAt", op: "IS NULL" },
          ],
        },
      });
      return rows.flatMap(raw => rowFrom(raw) ?? []);
    },

    async findStandingFor(userId, { sessionEpoch, now, limit, offset, door }) {
      const where = {
        and: [
          { column: "userId", op: "=" as const, value: userId },
          { column: "door", op: "=" as const, value: door },
          { column: "revokedAt", op: "IS NULL" as const },
          { column: "sessionEpoch", op: "=" as const, value: sessionEpoch },
          { column: "endsAt", op: ">" as const, value: now },
          {
            or: [
              { column: "idleEndsAt", op: "IS NULL" as const },
              { column: "idleEndsAt", op: ">" as const, value: now },
            ],
          },
        ],
      };
      const [rows, total] = await Promise.all([
        adapter.select<RawRow>(CLI_CREDENTIALS_TABLE, {
          columns: [...COLUMNS],
          where,
          orderBy: [
            { column: "createdAt", direction: "desc" },
            { column: "id", direction: "desc" },
          ],
          limit,
          offset,
        }),
        adapter.count(CLI_CREDENTIALS_TABLE, { where }),
      ]);
      return { rows: rows.flatMap(raw => rowFrom(raw) ?? []), total };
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
      if ("connectionId" in match && match.audienceIn?.length === 0) return;
      const key =
        "id" in match
          ? { column: "id", op: "=" as const, value: match.id }
          : "familyId" in match
            ? { column: "familyId", op: "=" as const, value: match.familyId }
            : "connectionId" in match
              ? {
                  column: "connectionId",
                  op: "=" as const,
                  value: match.connectionId,
                }
              : { column: "userId", op: "=" as const, value: match.userId };
      // A connection ended for one plugin matches only that plugin's
      // audiences, in this one statement, so no read can go stale before it.
      const audience =
        "connectionId" in match && match.audienceIn !== undefined
          ? [
              {
                column: "audience",
                op: "IN" as const,
                value: [...match.audienceIn],
              },
            ]
          : [];
      await adapter.updateCount(
        CLI_CREDENTIALS_TABLE,
        { revokedAt: at, revokedReason: reason },
        { and: [key, ...audience, { column: "revokedAt", op: "IS NULL" }] }
      );
    },
  };
}
