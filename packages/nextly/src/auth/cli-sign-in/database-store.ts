/**
 * The command line's waiting sign-ins, kept in the site's database
 * (`nextly_cli_sign_in_requests`).
 *
 * Deciding and spending are each one conditional update of one row, so on
 * every instance sharing the database exactly one caller wins: the update
 * changes the row only while it is still undecided, or still unspent, and
 * still inside its ten minutes, and the count of rows it changed says who
 * won. A short code's hash is unique in the table, so a new sign-in that
 * drew a code another holds is told so and draws again.
 *
 * @module auth/cli-sign-in/database-store
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { CLI_SIGN_IN_REQUESTS_TABLE } from "../../schemas/cli-sign-in-requests/table-name";
import { isUniqueViolation } from "../../shared/lib/unique-violation";

import type {
  CliSignInFlow,
  CliSignInRequestRow,
  CliSignInRequestStore,
} from "./store";

const COLUMNS = [
  "id",
  "flow",
  "codeChallenge",
  "redirectUri",
  "state",
  "userCodeHash",
  "pollTokenHash",
  "machine",
  "system",
  "place",
  "createdAt",
  "expiresAt",
  "approvedBy",
  "approvedAt",
  "approverSessionEpoch",
  "deniedAt",
  "exchangeCodeHash",
  "spentAt",
] as const satisfies readonly (keyof CliSignInRequestRow)[];

type RawRow = Partial<Record<(typeof COLUMNS)[number], unknown>>;

const TEXT_COLUMNS = [
  "codeChallenge",
  "redirectUri",
  "state",
  "userCodeHash",
  "pollTokenHash",
  "machine",
  "system",
  "place",
  "approvedBy",
  "exchangeCodeHash",
] as const;

const TIME_COLUMNS = ["approvedAt", "deniedAt", "spentAt"] as const;

/**
 * A stored whole number (a time in milliseconds, an epoch) as a number.
 * Drivers hand an integer back as a number, a bigint or a numeric string
 * depending on the dialect and its settings.
 */
export function storedNumber(value: unknown): number | null {
  if (typeof value === "number") return value;
  if (typeof value !== "bigint" && typeof value !== "string") return null;
  const read = Number(value);
  return Number.isFinite(read) ? read : null;
}

function isFlow(value: unknown): value is CliSignInFlow {
  return value === "browser" || value === "phone";
}

/**
 * A row as the service reads it, or null for one it cannot trust (an unknown
 * way of signing in, or a required value missing), which is then never acted
 * on: its sign-in is refused rather than guessed at.
 */
function rowFrom(raw: RawRow): CliSignInRequestRow | null {
  const createdAt = storedNumber(raw.createdAt);
  const expiresAt = storedNumber(raw.expiresAt);
  if (
    typeof raw.id !== "string" ||
    !isFlow(raw.flow) ||
    createdAt === null ||
    expiresAt === null
  ) {
    return null;
  }
  const texts = Object.fromEntries(
    TEXT_COLUMNS.map(key => [
      key,
      typeof raw[key] === "string" ? raw[key] : null,
    ])
  ) as Record<(typeof TEXT_COLUMNS)[number], string | null>;
  const times = Object.fromEntries(
    TIME_COLUMNS.map(key => [key, storedNumber(raw[key])])
  ) as Record<(typeof TIME_COLUMNS)[number], number | null>;
  return {
    id: raw.id,
    flow: raw.flow,
    createdAt,
    expiresAt,
    ...texts,
    ...times,
    approverSessionEpoch: storedNumber(raw.approverSessionEpoch),
  };
}

/** The conditions that keep a sign-in open: unspent and inside its minutes. */
function liveAt(now: number) {
  return [
    { column: "spentAt", op: "IS NULL" as const },
    { column: "expiresAt", op: ">" as const, value: now },
  ];
}

/** And undecided: neither approved nor denied. */
const UNDECIDED = [
  { column: "approvedAt", op: "IS NULL" as const },
  { column: "deniedAt", op: "IS NULL" as const },
];

/** The store over a site's database. */
export function cliSignInRequestStore(
  adapter: DrizzleAdapter
): CliSignInRequestStore {
  return {
    async insert(row) {
      try {
        await adapter.insert(CLI_SIGN_IN_REQUESTS_TABLE, { ...row });
        return true;
      } catch (error) {
        // Only the code's hash is unique besides the id, which is 128 random
        // bits: a collision here is another sign-in holding the same code.
        if (isUniqueViolation(error)) return false;
        throw error;
      }
    },

    async find(id) {
      const rows = await adapter.select<RawRow>(CLI_SIGN_IN_REQUESTS_TABLE, {
        columns: [...COLUMNS],
        where: { and: [{ column: "id", op: "=", value: id }] },
        limit: 1,
      });
      return rows[0] ? rowFrom(rows[0]) : null;
    },

    async findByUserCodeHash(hash, now) {
      const rows = await adapter.select<RawRow>(CLI_SIGN_IN_REQUESTS_TABLE, {
        columns: [...COLUMNS],
        where: {
          and: [
            { column: "userCodeHash", op: "=", value: hash },
            ...liveAt(now),
            ...UNDECIDED,
          ],
        },
        limit: 1,
      });
      return rows[0] ? rowFrom(rows[0]) : null;
    },

    async decide(id, decision, now) {
      const changed = await adapter.updateCount(
        CLI_SIGN_IN_REQUESTS_TABLE,
        { ...decision },
        {
          and: [
            { column: "id", op: "=", value: id },
            ...liveAt(now),
            ...UNDECIDED,
          ],
        }
      );
      return changed === 1;
    },

    async spend(id, now) {
      const changed = await adapter.updateCount(
        CLI_SIGN_IN_REQUESTS_TABLE,
        { spentAt: now },
        { and: [{ column: "id", op: "=", value: id }, ...liveAt(now)] }
      );
      return changed === 1;
    },

    async sweep(before) {
      return adapter.delete(CLI_SIGN_IN_REQUESTS_TABLE, {
        and: [{ column: "expiresAt", op: "<", value: before }],
      });
    },
  };
}
