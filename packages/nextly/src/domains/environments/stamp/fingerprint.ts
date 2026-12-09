/**
 * The fingerprints a stamp records: the same for the same thing, different
 * for another, and never the thing itself.
 *
 * - Where the site keeps its media: a copy of a database started against the
 *   same storage keeps the same one, which is how two sites sharing one bucket
 *   can be told.
 * - The database the stamp was written in: the server's own identity where it
 *   gives one, with the database's address and name. A copy or a branch of
 *   the database is another database and has another, so a site started on
 *   the stamped database itself (a preview pointed at production's database)
 *   can be told from a site started on a copy of it.
 *
 * @module domains/environments/stamp/fingerprint
 * @experimental
 */

import { createHash } from "node:crypto";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

/** `sha256:` and the first 32 hex characters of the SHA-256 of `text`. */
function fingerprintOf(text: string): string {
  const digest = createHash("sha256").update(text).digest("hex");
  return `sha256:${digest.slice(0, 32)}`;
}

/** The fingerprint of `description` (`MediaStorage.locationDescription`). */
export function storageFingerprint(description: string): string {
  return fingerprintOf(description);
}

/**
 * The server's own identity, where the dialect has one and the connection may
 * read it: PostgreSQL's system identifier, MySQL's server UUID. Null on
 * SQLite, whose file is the database, and where the server refuses the read
 * (a managed host may restrict it): the address and name still tell databases
 * apart.
 */
async function serverIdentity(
  adapter: Pick<DrizzleAdapter, "dialect" | "getDrizzle">
): Promise<string | null> {
  if (adapter.dialect === "sqlite") return null;
  const { sql } = await import("drizzle-orm");
  // The driver's handle, typed here by the one call made on it.
  const db = adapter.getDrizzle() as {
    execute: (query: unknown) => Promise<unknown>;
  };
  try {
    const raw = await db.execute(
      adapter.dialect === "postgresql"
        ? sql`SELECT system_identifier::text AS id FROM pg_control_system()`
        : sql`SELECT @@server_uuid AS id`
    );
    // node-postgres answers `{ rows }`; mysql2 answers `[rows, fields]`.
    const rows: unknown = Array.isArray(raw)
      ? raw[0]
      : (raw as { rows?: unknown }).rows;
    const id = Array.isArray(rows)
      ? (rows[0] as { id?: unknown } | undefined)?.id
      : undefined;
    return typeof id === "string" && id !== "" ? id : null;
  } catch {
    return null;
  }
}

/**
 * The fingerprint of the database `adapter` is connected to, `place` being
 * where it is (`databaseIdentity`, a hash of the address and the database's
 * name, never the address itself). Null where the place can't be told (an
 * adapter handed in rather than built from `DATABASE_URL`).
 *
 * @experimental
 */
export async function databaseFingerprint(
  adapter: Pick<DrizzleAdapter, "dialect" | "getDrizzle">,
  place: string | null
): Promise<string | null> {
  if (place === null) return null;
  const server = await serverIdentity(adapter);
  return fingerprintOf(`${adapter.dialect}|${server ?? ""}|${place}`);
}
