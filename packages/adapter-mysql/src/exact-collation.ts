/**
 * The collation this server compares `utf8mb4` text exactly by.
 *
 * Two values are equal under it only when they are the same characters, so
 * `café` and `cafe`, `About` and `about`, and `tail` and `tail ` are each two
 * values. That takes a binary collation that is also NO PAD: a PAD SPACE
 * collation (`utf8mb4_bin`) ignores trailing spaces when it compares, so its
 * unique index holds `tail` and `tail ` as one value.
 *
 * The servers name theirs differently:
 * - MySQL 8.0.17 and later (Aurora MySQL 3, PlanetScale and Vitess on 8.0):
 *   `utf8mb4_0900_bin`.
 * - MariaDB 10.2.2 and later: `utf8mb4_nopad_bin`. MariaDB 11.4.5 added
 *   `utf8mb4_0900_bin` as an alias, first of the PAD SPACE `utf8mb4_bin`
 *   (fixed in 11.4.6 and 11.8.2), so on MariaDB its own name is asked first.
 * - TiDB 7.4 and later, under its new collation framework: `utf8mb4_0900_bin`.
 *   Under the old framework every collation compares as binary without
 *   padding.
 * - MySQL 8.0.0 to 8.0.16 has none: only `utf8mb4_bin`, which pads.
 *
 * So each candidate is asked of the server itself rather than read from its
 * version: how it compares `'a'` with `'a '`, and the name it gives the
 * collation (`COLLATION()`), which is the name a column declared with it
 * reports.
 *
 * @module exact-collation
 */
import type { ExactCollation } from "@nextlyhq/adapter-drizzle/types";
import type { DialectVariant } from "@nextlyhq/adapter-drizzle/version-check";

/** What the probe needs of a connection: mysql2's `query`, answering `[rows, fields]`. */
export interface CollationQueryClient {
  query(sql: string): Promise<unknown>;
}

/** MySQL's own name, also TiDB's. */
const MYSQL_EXACT = "utf8mb4_0900_bin";
/** MariaDB's own name. */
const MARIADB_EXACT = "utf8mb4_nopad_bin";
/** Every server has it; it pads trailing spaces on all but TiDB's old framework. */
const PADDED_BINARY = "utf8mb4_bin";

/**
 * The candidates in the order they are asked: the server's own name for its
 * exact collation first, so an alias is never the one chosen.
 */
export function exactCollationCandidates(
  variant: DialectVariant | null
): readonly string[] {
  return variant === "mariadb"
    ? [MARIADB_EXACT, MYSQL_EXACT, PADDED_BINARY]
    : [MYSQL_EXACT, MARIADB_EXACT, PADDED_BINARY];
}

/**
 * MySQL's errors for a collation the server lacks: `ER_UNKNOWN_COLLATION`
 * (1273), and `ER_COLLATION_CHARSET_MISMATCH` (1253) for one not of the
 * character set. MariaDB and TiDB answer with the same numbers.
 */
const ABSENT_COLLATION_ERRNOS: ReadonlySet<number> = new Set([1273, 1253]);

function isAbsentCollation(error: unknown): boolean {
  const errno = (error as { errno?: unknown } | null)?.errno;
  return typeof errno === "number" && ABSENT_COLLATION_ERRNOS.has(errno);
}

/**
 * One candidate as the server answered it, or undefined where the server has
 * no such collation. Throws on any other failure.
 */
async function ask(
  client: CollationQueryClient,
  candidate: string
): Promise<ExactCollation | undefined> {
  // The candidate is one of the constants above, never input.
  const literal = `_utf8mb4'a' COLLATE ${candidate}`;
  let answer: unknown;
  try {
    answer = await client.query(
      `SELECT COLLATION(${literal}) AS name, (${literal} = _utf8mb4'a ') AS padded`
    );
  } catch (error) {
    // The server has no such collation. Any other failure (a lost
    // connection, a timeout) says nothing about the candidate, so the whole
    // answer is unknown rather than a later candidate's.
    if (isAbsentCollation(error)) return undefined;
    throw error;
  }
  const rows = Array.isArray(answer) ? (answer[0] as unknown) : undefined;
  const row = Array.isArray(rows)
    ? (rows[0] as { name?: unknown; padded?: unknown } | undefined)
    : undefined;
  if (row === undefined || typeof row.name !== "string" || row.name === "") {
    return undefined;
  }
  return { name: row.name, padsTrailingSpaces: Number(row.padded) === 1 };
}

/**
 * The server's exact collation: the first candidate that compares without
 * padding, else the first it has at all (which pads, and is reported so).
 * Undefined where the server answered none, which callers read as not known;
 * rejects where a query failed for another reason than a missing collation.
 */
export async function probeExactCollation(
  client: CollationQueryClient,
  variant: DialectVariant | null
): Promise<ExactCollation | undefined> {
  let padded: ExactCollation | undefined;
  for (const candidate of exactCollationCandidates(variant)) {
    const found = await ask(client, candidate);
    if (found === undefined) continue;
    if (!found.padsTrailingSpaces) return found;
    padded ??= found;
  }
  return padded;
}
