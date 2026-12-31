/**
 * A CLI credential store held in memory, for the service's unit tests. It
 * keeps the one property of the database store the service relies on: a
 * rotation moves the row only from the generation it names, and only while
 * the row is not revoked. The database store itself is tested on every
 * dialect in `cli-credentials.integration.test.ts`.
 */
import type { SessionStanding } from "../../session/session-standing";
import type {
  CliCredentialService,
  CliSignInTokens,
  VerifiedCliCredential,
} from "../service";
import type { CliCredentialRow, CliCredentialStore } from "../store";

export interface MemoryCliCredentialStore extends CliCredentialStore {
  rows: Map<string, CliCredentialRow>;
  /**
   * Each person's standing, as their user row would hold it. A person not
   * set here is active at epoch zero, where every account starts.
   */
  accounts: Map<string, SessionStanding | null>;
  /** Each person's role ids in force; a person not set here holds none. */
  roles: Map<string, readonly string[]>;
}

export function memoryCliCredentialStore(): MemoryCliCredentialStore {
  const rows = new Map<string, CliCredentialRow>();
  const accounts = new Map<string, SessionStanding | null>();
  const roles = new Map<string, readonly string[]>();
  return {
    rows,
    accounts,
    roles,
    async rolesInForce(userId) {
      return [...(roles.get(userId) ?? [])];
    },
    async findForConnection(connectionId) {
      return [...rows.values()]
        .filter(row => row.connectionId === connectionId)
        .map(row => ({ ...row }));
    },
    async findForConnections(connectionIds) {
      return [...rows.values()]
        .filter(
          row =>
            row.connectionId !== null &&
            connectionIds.includes(row.connectionId)
        )
        .map(row => ({ ...row }));
    },
    async standingOf(userId) {
      return accounts.has(userId)
        ? (accounts.get(userId) ?? null)
        : { isActive: true, sessionEpoch: 0 };
    },
    async insert(row) {
      rows.set(row.id, { ...row });
    },
    async find(ids) {
      return ids.flatMap(id => {
        const row = rows.get(id);
        return row ? [{ ...row }] : [];
      });
    },
    async findUnrevokedFor(userId) {
      return [...rows.values()]
        .filter(row => row.userId === userId && row.revokedAt === null)
        .map(row => ({ ...row }));
    },
    async findStanding(
      { person, door, now, ids, purpose, families },
      { limit, offset }
    ) {
      const account = (userId: string) =>
        accounts.has(userId)
          ? accounts.get(userId)
          : { isActive: true, sessionEpoch: 0 };
      const stands = (row: CliCredentialRow) =>
        row.revokedAt === null &&
        row.endsAt > now &&
        (row.idleEndsAt === null || row.idleEndsAt > now) &&
        account(row.userId)?.isActive === true &&
        account(row.userId)?.sessionEpoch === row.sessionEpoch;
      const standing = [...rows.values()]
        .filter(row => {
          const signIn = rows.get(row.familyId);
          return (
            stands(row) &&
            row.door === door &&
            (row.purpose !== "agent-pass" ||
              (signIn !== undefined && stands(signIn))) &&
            (person === null || row.userId === person) &&
            (ids === undefined || ids.includes(row.id)) &&
            (purpose === undefined || row.purpose === purpose) &&
            (families === undefined || families.includes(row.familyId))
          );
        })
        .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1));
      return {
        rows: standing.slice(offset, offset + limit).map(row => ({ ...row })),
        total: standing.length,
      };
    },
    async rotate(change) {
      const row = rows.get(change.id);
      if (
        !row ||
        row.refreshGeneration !== change.fromGeneration ||
        row.revokedAt !== null
      ) {
        return false;
      }
      row.refreshTokenHash = change.refreshTokenHash;
      row.refreshGeneration = change.fromGeneration + 1;
      row.lastUsedAt = change.usedAt;
      row.idleEndsAt = change.idleEndsAt;
      return true;
    },
    async revoke(match, at, reason) {
      let ended = 0;
      for (const row of rows.values()) {
        const matches =
          "id" in match
            ? row.id === match.id
            : "familyId" in match
              ? row.familyId === match.familyId
              : "connectionId" in match
                ? row.connectionId === match.connectionId &&
                  (match.audienceIn === undefined ||
                    (row.audience !== null &&
                      match.audienceIn.includes(row.audience))) &&
                  (match.issuedBy === undefined ||
                    row.issuedBy === null ||
                    row.issuedBy === match.issuedBy)
                : row.userId === match.userId;
        if (matches && row.revokedAt === null) {
          row.revokedAt = at;
          row.revokedReason = reason;
          ended += 1;
        }
      }
      return ended;
    },
    async end(ids, { at, reason }) {
      const ended = [...rows.values()].filter(
        row =>
          row.revokedAt === null &&
          (ids.includes(row.id) || ids.includes(row.familyId))
      );
      for (const row of ended) {
        row.revokedAt = at;
        row.revokedReason = reason;
      }
      return ended.map(({ id, userId, familyId, purpose }) => ({
        id,
        userId,
        familyId,
        purpose,
      }));
    },
  };
}

/**
 * The credential a door accepted for an access token, as a route would hold
 * it before making a pass from it. Throws when the token is refused, so a
 * test never makes a pass from a credential no door accepted.
 */
export async function credentialOf(
  service: CliCredentialService,
  accessToken: string
): Promise<VerifiedCliCredential> {
  const verified = await service.verify(accessToken, "command");
  if (!verified.ok) throw new Error(`token refused: ${verified.reason}`);
  return verified.credential;
}

/** A sign-in the service made, for a test whose person may sign in. */
export async function signedIn(
  service: CliCredentialService,
  input: { userId: string; machine: string | null }
): Promise<CliSignInTokens> {
  const made = await service.signIn(input);
  if (!made.ok) throw new Error(`sign-in refused: ${made.reason}`);
  return made;
}
