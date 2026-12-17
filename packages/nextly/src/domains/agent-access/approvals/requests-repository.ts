/**
 * Repository for `nextly_approval_requests`.
 *
 * The only place in the approvals domain that reads or writes the table.
 * Reads name the Drizzle property names (camelCase), which the adapter maps;
 * writes name the snake_case columns.
 *
 * ## Every move is a compare-and-set
 *
 * A write that moves a request names, in its WHERE clause, the states it
 * moves from (and, where it matters, whose request it is and whether its
 * hour is over), so of two writers only one moves a request: two approvals,
 * an approval racing a withdrawal or the expiry, two runners. The loser's
 * write matches no row and it is told so. Each such write changes `state`,
 * so MySQL, which counts changed rows rather than matched ones, counts a
 * matched row.
 *
 * @module domains/agent-access/approvals/requests-repository
 */
import type { WhereClause } from "@nextlyhq/adapter-drizzle/types";
import { z } from "zod";

import { storedNumber } from "../../../auth/cli-sign-in/database-store";
import { APPROVAL_REQUESTS_TABLE } from "../../../schemas/approval-requests/table-name";
import {
  APPROVAL_REQUEST_STATES,
  type ApprovalRequestState,
} from "../../../schemas/approval-requests/types";
import { isUniqueViolation } from "../../../shared/lib/unique-violation";

import type {
  ApprovalItem,
  ApprovalItemResult,
  ApprovalRequestRow,
  ApprovalSummary,
  CallerStanding,
} from "./types";

/** The database surface the repository needs; the adapter satisfies it. */
export interface ApprovalRequestsDatabase {
  insert<T = unknown>(
    table: string,
    data: Record<string, unknown>,
    options?: { returning?: string[] }
  ): Promise<T>;
  select<T = unknown>(
    table: string,
    options?: {
      where?: WhereClause;
      columns?: string[];
      orderBy?: { column: string; direction?: "asc" | "desc" }[];
      limit?: number;
      offset?: number;
    }
  ): Promise<T[]>;
  count(table: string, options?: { where?: WhereClause }): Promise<number>;
  updateCount(
    table: string,
    data: Record<string, unknown>,
    where: WhereClause
  ): Promise<number>;
}

/** The requests of one credential family, as the list and its count read them. */
function byFamily(familyId: string): WhereClause {
  return {
    and: [{ column: "credentialFamilyId", op: "=", value: familyId }],
  };
}

/** A request as it is first recorded. */
export type NewApprovalRequest = Omit<
  ApprovalRequestRow,
  | "state"
  | "runId"
  | "decidedAt"
  | "decidedBy"
  | "decidedVia"
  | "decidedDevice"
  | "decidedPlace"
  | "passAtApproval"
  | "result"
  | "errorCode"
  | "ranAt"
  | "inputsClearedAt"
  | "updatedAt"
>;

/** A move: the states it starts from, what it writes, and any further condition. */
export interface RequestMove {
  readonly id: string;
  readonly from: readonly ApprovalRequestState[];
  readonly to: ApprovalRequestState;
  /** The other columns the move writes, snake_case. */
  readonly set?: Readonly<Record<string, unknown>>;
  /** Further conditions the row must meet, camelCase. */
  readonly where?: WhereClause["and"];
  readonly now: number;
}

const byId = (id: string) => ({ column: "id", op: "=", value: id }) as const;

/** A stored JSON value: parsed where a driver hands text back. */
function storedJson(value: unknown): unknown {
  if (typeof value !== "string") return value ?? null;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** A stored time: a number, whatever form the driver hands it back in. */
const STORED_TIME = z.unknown().transform(storedNumber).pipe(z.number());

/**
 * The values a request cannot be trusted without. A row missing one, or in
 * a state this version does not know, fails the parse and is never acted on.
 * Declared as one schema rather than a chain of checks, so each value's rule
 * sits beside its name.
 */
const REQUIRED = z.object({
  id: z.string(),
  state: z.enum(APPROVAL_REQUEST_STATES),
  personId: z.string(),
  credentialId: z.string(),
  credentialFamilyId: z.string(),
  createdAt: STORED_TIME,
  endsAt: STORED_TIME,
  items: z.unknown().transform(storedJson).pipe(z.array(z.unknown())),
  // The summary's own shape is the service's to read; stored, it is an object.
  summary: z
    .unknown()
    .transform(storedJson)
    .pipe(
      z.custom<ApprovalSummary>(
        value => typeof value === "object" && value !== null
      )
    ),
});

/**
 * A row as the service reads it, or null for one it cannot trust (an
 * unknown state, a required value missing), which is then never acted on.
 */
function rowFrom(raw: Record<string, unknown>): ApprovalRequestRow | null {
  const required = REQUIRED.safeParse(raw);
  if (!required.success) return null;
  const { createdAt, endsAt, items, summary } = required.data;
  const result = storedJson(raw.result);
  return {
    id: required.data.id,
    state: required.data.state,
    personId: required.data.personId,
    callerKind: raw.callerKind as ApprovalRequestRow["callerKind"],
    credentialId: required.data.credentialId,
    credentialFamilyId: required.data.credentialFamilyId,
    agentName: text(raw.agentName),
    door: raw.door as ApprovalRequestRow["door"],
    machine: text(raw.machine),
    environment: raw.environment as ApprovalRequestRow["environment"],
    items: items as ApprovalItem[],
    summary,
    dedupeKey: text(raw.dedupeKey),
    runId: text(raw.runId),
    createdAt,
    endsAt,
    decidedAt: storedNumber(raw.decidedAt),
    decidedBy: text(raw.decidedBy),
    decidedVia: text(raw.decidedVia),
    decidedDevice: text(raw.decidedDevice),
    decidedPlace: text(raw.decidedPlace),
    passAtApproval: text(raw.passAtApproval) as CallerStanding | null,
    result: Array.isArray(result) ? (result as ApprovalItemResult[]) : null,
    errorCode: text(raw.errorCode),
    ranAt: storedNumber(raw.ranAt),
    inputsClearedAt: storedNumber(raw.inputsClearedAt),
    updatedAt: storedNumber(raw.updatedAt) ?? createdAt,
  };
}

/** The requests table, through the adapter. */
export class ApprovalRequestsRepository {
  constructor(private readonly db: ApprovalRequestsDatabase) {}

  /**
   * Record a new waiting request. False when another waiting request holds
   * the same dedupe key: the caller reads that one instead.
   */
  async insert(request: NewApprovalRequest): Promise<boolean> {
    try {
      await this.db.insert(
        APPROVAL_REQUESTS_TABLE,
        {
          id: request.id,
          state: "waiting" satisfies ApprovalRequestState,
          person_id: request.personId,
          caller_kind: request.callerKind,
          credential_id: request.credentialId,
          credential_family_id: request.credentialFamilyId,
          agent_name: request.agentName,
          door: request.door,
          machine: request.machine,
          environment: request.environment,
          items: request.items,
          summary: request.summary,
          dedupe_key: request.dedupeKey,
          run_id: null,
          created_at: request.createdAt,
          ends_at: request.endsAt,
          updated_at: request.createdAt,
        },
        { returning: [] }
      );
      return true;
    } catch (error) {
      // Only the dedupe key is unique besides the id, which is random: a
      // collision here is another waiting request for the same plan.
      if (isUniqueViolation(error)) return false;
      throw error;
    }
  }

  async get(id: string): Promise<ApprovalRequestRow | null> {
    const [row] = await this.db.select<Record<string, unknown>>(
      APPROVAL_REQUESTS_TABLE,
      { where: { and: [byId(id)] }, limit: 1 }
    );
    return row === undefined ? null : rowFrom(row);
  }

  /** The request that holds `dedupeKey`: one that waits, or none. */
  async byDedupeKey(dedupeKey: string): Promise<ApprovalRequestRow | null> {
    const [row] = await this.db.select<Record<string, unknown>>(
      APPROVAL_REQUESTS_TABLE,
      {
        where: { and: [{ column: "dedupeKey", op: "=", value: dedupeKey }] },
        limit: 1,
      }
    );
    return row === undefined ? null : rowFrom(row);
  }

  /** A credential family's requests, newest first: `limit` of them, after the first `offset`. */
  async listForFamily(
    familyId: string,
    limit: number,
    offset = 0
  ): Promise<ApprovalRequestRow[]> {
    const rows = await this.db.select<Record<string, unknown>>(
      APPROVAL_REQUESTS_TABLE,
      {
        where: byFamily(familyId),
        orderBy: [
          { column: "createdAt", direction: "desc" },
          { column: "id", direction: "desc" },
        ],
        limit,
        offset,
      }
    );
    return rows.flatMap(row => {
      const read = rowFrom(row);
      return read === null ? [] : [read];
    });
  }
  /** How many requests a credential family has made: the list's true total. */
  countForFamily(familyId: string): Promise<number> {
    return this.db.count(APPROVAL_REQUESTS_TABLE, {
      where: byFamily(familyId),
    });
  }

  /** Move a request if it is still in one of `move.from`; true when this call moved it. */
  async move(move: RequestMove): Promise<boolean> {
    const moved = await this.db.updateCount(
      APPROVAL_REQUESTS_TABLE,
      { ...move.set, state: move.to, updated_at: move.now },
      {
        and: [
          byId(move.id),
          { column: "state", op: "IN", value: [...move.from] },
          ...(move.where ?? []),
        ],
      }
    );
    return moved === 1;
  }

  /** Write the data run a long plan runs in, while the request still waits. */
  async setRun(id: string, runId: string, now: number): Promise<boolean> {
    const moved = await this.db.updateCount(
      APPROVAL_REQUESTS_TABLE,
      { run_id: runId, updated_at: now },
      {
        and: [
          byId(id),
          { column: "runId", op: "IS NULL" },
          // Waiting when the request is made, approved when a stop part-way
          // left an approved long plan without its run.
          { column: "state", op: "IN", value: ["waiting", "approved"] },
        ],
      }
    );
    return moved === 1;
  }

  /**
   * Write the results so far of a request that is running in a data run,
   * fenced on the results read: of two passes that took the same step, one
   * writes.
   */
  async saveResults(
    id: string,
    read: { readonly updatedAt: number },
    results: readonly ApprovalItemResult[],
    now: number
  ): Promise<boolean> {
    const moved = await this.db.updateCount(
      APPROVAL_REQUESTS_TABLE,
      // Always a later time than the one read, so MySQL counts the row.
      { result: results, updated_at: Math.max(now, read.updatedAt + 1) },
      {
        and: [
          byId(id),
          { column: "state", op: "=", value: "running" },
          { column: "updatedAt", op: "=", value: read.updatedAt },
        ],
      }
    );
    return moved === 1;
  }
}
