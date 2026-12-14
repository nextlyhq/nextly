/**
 * A sign-in request store held in memory, for the service's unit tests. It
 * keeps the properties of the database store the service relies on: a code
 * hash is unique among live sign-ins, and deciding and spending are
 * conditional, so only one caller wins.
 */
import type {
  CliSignInDecision,
  CliSignInRequestRow,
  CliSignInRequestStore,
} from "../store";

export interface MemoryCliSignInRequestStore extends CliSignInRequestStore {
  rows: Map<string, CliSignInRequestRow>;
}

export function memoryCliSignInRequestStore(): MemoryCliSignInRequestStore {
  const rows = new Map<string, CliSignInRequestRow>();
  const live = (row: CliSignInRequestRow, now: number) =>
    row.expiresAt > now && row.spentAt === null;
  return {
    rows,
    async insert(row) {
      for (const other of rows.values()) {
        if (
          row.userCodeHash !== null &&
          other.userCodeHash === row.userCodeHash
        ) {
          return false;
        }
      }
      rows.set(row.id, { ...row });
      return true;
    },
    async find(id) {
      const row = rows.get(id);
      return row ? { ...row } : null;
    },
    async findByUserCodeHash(hash, now) {
      for (const row of rows.values()) {
        if (
          row.userCodeHash === hash &&
          live(row, now) &&
          row.approvedAt === null &&
          row.deniedAt === null
        ) {
          return { ...row };
        }
      }
      return null;
    },
    async decide(id, decision: CliSignInDecision, now) {
      const row = rows.get(id);
      if (
        !row ||
        !live(row, now) ||
        row.approvedAt !== null ||
        row.deniedAt !== null
      ) {
        return false;
      }
      Object.assign(row, decision);
      return true;
    },
    async spend(id, now) {
      const row = rows.get(id);
      if (!row || row.spentAt !== null || row.expiresAt <= now) return false;
      row.spentAt = now;
      return true;
    },
    async sweep(before) {
      let removed = 0;
      for (const [id, row] of rows) {
        if (row.expiresAt < before) {
          rows.delete(id);
          removed++;
        }
      }
      return removed;
    },
  };
}
