/**
 * Approval requests: a run held for a person's approval on the approval
 * page, recorded on the site, decided once, and run by the server.
 *
 * - **Holding.** A run the approval policy sends to the page is recorded as
 *   a request holding exactly what would run (each operation, the input its
 *   caller sent, the plan's fingerprint), who asked and for whom, and a
 *   one-line summary. Nothing else changes. Asking again for the same plan
 *   (the same fingerprints, by the same credential) finds the request that
 *   waits, through a unique dedupe key cleared when it ends.
 * - **Ending.** A request waits one hour. It is approved or refused by its
 *   person (`decide`, one compare-and-set, so one decision wins), withdrawn
 *   by its caller within the same sign-in family, or expires. Expiry is
 *   read, not swept: a waiting request past its hour reads as expired and is
 *   written so on the next touch. When it ends, its Inbox item is taken
 *   away, and its inputs and steps, which may hold personal data, are
 *   cleared, leaving the summary.
 * - **Running.** An approved request is run by the server, once, as its
 *   caller (`./run-approved`).
 *
 * @module domains/agent-access/approvals/approval-requests
 */
import { createHash, randomUUID } from "node:crypto";

import { NextlyError } from "../../../errors/nextly-error";
import type { ApprovalRequestRef } from "../../../operations/run/approval";
import type { ApprovalRequestState } from "../../../schemas/approval-requests/types";
import type { NoticesService } from "../../notices/notices-service";

import { APPROVAL_WAITING_NOTICE } from "./approval-notice";
import { callerStanding, type CallerStandingStore } from "./caller-standing";
import {
  APPROVAL_REQUEST_LIFETIME_MS,
  inlineRunAbandoned,
  statesBefore,
  waitIsOver,
} from "./request-states";
import { approvalPagePath, stateClauseAt } from "./request-view";
import {
  ApprovalRequestsRepository,
  type ApprovalRequestsDatabase,
} from "./requests-repository";
import { abandonedEnd } from "./run-approved";
import { summaryOf } from "./summary";
import type {
  ApprovalCaller,
  ApprovalItem,
  ApprovalItemResult,
  ApprovalRequestRow,
} from "./types";

/**
 * A plan holds more operations than this, and it runs as a background data
 * run once approved rather than while the approval is answered.
 *
 * @experimental
 */
export const INLINE_PLAN_ITEMS = 5;

/**
 * The states in which a long plan's request still holds its background run:
 * not decided yet, approved, or running. A run cancelled then ends the request.
 */
const RUN_HELD_STATES: readonly ApprovalRequestState[] = [
  "waiting",
  "approved",
  "running",
];

/**
 * Where a long plan's data run is kept: recorded waiting for approval with
 * the request, let go once it is approved, and cancelled when it ends
 * otherwise.
 *
 * @experimental
 */
export interface ApprovalLongRuns {
  startWaiting(requestId: string): Promise<string>;
  release(runId: string): Promise<void>;
  cancel(runId: string): Promise<void>;
  /** The run's state as recorded (`waiting_for_approval`, `cancelled`, ...), or null when it is gone. */
  stateOf(runId: string): Promise<string | null>;
}

/**
 * What the requests are kept and told through.
 *
 * @experimental
 */
export interface ApprovalRequestsDeps {
  db: ApprovalRequestsDatabase;
  /** The Inbox: the person's "Approval waiting" item. */
  notices: () => Pick<NoticesService, "record" | "remove">;
  /** The credentials the callers hold, read for their standing. */
  credentials: CallerStandingStore;
  /** Long plans' data runs. Absent, a long plan can't be held. */
  longRuns?: () => ApprovalLongRuns;
  logger?: { warn(message: string, context?: Record<string, unknown>): void };
  now?: () => number;
}

/**
 * What holding a run takes: who asked, through which door, on which site,
 * and what would run.
 *
 * @experimental
 */
export interface HoldRequest {
  readonly caller: ApprovalCaller;
  readonly door: ApprovalRequestRow["door"];
  readonly environment: ApprovalRequestRow["environment"];
  readonly items: readonly ApprovalItem[];
}

/**
 * Takes back what was done right before a new request, which was then not
 * made.
 *
 * @experimental
 */
export type UndoBeforeNew = () => Promise<void>;

/**
 * A person's decision on the page.
 *
 * @experimental
 */
export interface ApprovalRequestDecision {
  readonly approve: boolean;
  /** The person deciding: only the person the request is for may. */
  readonly by: string;
  /** Where they decided: `phone` or `browser`. */
  readonly via: string;
  readonly device?: string | null;
  readonly place?: string | null;
}

/**
 * How a request ended, as the runner records it.
 *
 * @experimental
 */
export interface ApprovalRunEnd {
  readonly state: Extract<
    ApprovalRequestState,
    "ran" | "failed" | "out_of_date"
  >;
  readonly result: readonly ApprovalItemResult[];
  readonly errorCode: string | null;
}

/**
 * The dedupe key of a plan held for a caller: the person, the credential and
 * the fingerprints in the plan's order, since the items run in that order and
 * stop at the first that does not go on: `[A, B]` and `[B, A]` are two plans.
 */
function dedupeKeyOf(caller: ApprovalCaller, items: readonly ApprovalItem[]) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        caller.personId,
        caller.credentialId,
        items.map(item => item.fingerprint),
      ])
    )
    .digest("hex");
}

/** Items with what may hold personal data cleared: the input and the steps. */
function clearedItems(items: readonly ApprovalItem[]): readonly ApprovalItem[] {
  return items.map(item => ({ ...item, input: null, steps: null }));
}

/** The columns an ending writes: no dedupe key, and the inputs cleared. */
function endingColumns(
  row: ApprovalRequestRow,
  now: number
): Record<string, unknown> {
  return {
    dedupe_key: null,
    items: clearedItems(row.items),
    inputs_cleared_at: now,
  };
}

/**
 * The approval page's reference to a request, as a held run hands it back:
 * the page's link on the site at `origin`, and what it asks in one line.
 *
 * @experimental
 */
export function approvalRequestRef(
  request: Pick<ApprovalRequestRow, "id" | "endsAt" | "summary">,
  origin: string
): ApprovalRequestRef {
  return {
    id: request.id,
    link: `${origin}${approvalPagePath(request.id)}`,
    expiresAt: new Date(request.endsAt).toISOString(),
    state: "waiting",
    summary: request.summary.title,
  };
}

/**
 * `row` where it is the caller's, by the sign-in family it was made through: the one check every
 * reader of a caller's own request makes, so none answers whose request it is differently.
 */
function ofFamily(
  row: ApprovalRequestRow | null,
  id: string,
  caller: { readonly familyId: string }
): ApprovalRequestRow {
  if (row === null || row.credentialFamilyId !== caller.familyId) {
    throw NextlyError.notFound({
      logContext: { reason: "approval-request-not-the-callers", id },
    });
  }
  return row;
}

/** The approval requests of one site. */
export class ApprovalRequests {
  private readonly repo: ApprovalRequestsRepository;
  private readonly now: () => number;

  constructor(private readonly deps: ApprovalRequestsDeps) {
    this.repo = new ApprovalRequestsRepository(deps.db);
    this.now = deps.now ?? (() => Date.now());
  }

  /**
   * Record a run held for its person's approval, and changes nothing else;
   * or, when the same caller holds the same plan already, that request.
   *
   * `beforeNew` is asked once, right before a new request is made and never
   * for one found waiting: what it throws, nothing is held for. It may answer
   * with how to undo what it did, called when this call makes no request after
   * all, because an identical one made at the same moment took its place. An
   * undo that fails is logged and changes no answer, and none is called once
   * this call's own request is made, or may have been.
   *
   * @throws NextlyError (`INVALID_INPUT`) for a request holding nothing, or
   *   holding an operation that hands a secret over beside any other.
   */
  async hold(
    input: HoldRequest,
    beforeNew?: () => Promise<UndoBeforeNew | undefined>
  ): Promise<ApprovalRequestRow> {
    if (input.items.length === 0) {
      throw NextlyError.invalidInput({
        message: "An approval request holds at least one operation.",
      });
    }
    // A run that hands a secret over is the request's only item, whichever
    // way it was asked for: the secret then answers one decision on one
    // operation, and such a request never runs as a long plan's data run.
    if (
      input.items.length !== 1 &&
      input.items.some(item => item.handsOver === true)
    ) {
      throw NextlyError.invalidInput({
        message:
          "An approval request holding an operation that hands a secret over holds that operation alone.",
        logContext: { reason: "approval-hands-over-with-others" },
      });
    }
    const dedupeKey = dedupeKeyOf(input.caller, input.items);
    let undo: UndoBeforeNew | undefined;
    // Whether this call surely has no request of its own to keep `undo` for:
    // only between an insert the dedupe key refused and the next one, since an
    // insert that threw may have been stored.
    let refused = false;
    try {
      // Twice at most: a request found waiting past its hour is expired first,
      // which frees its key for this one.
      for (let attempt = 0; attempt < 2; attempt++) {
        const standing = await this.waitingFor(dedupeKey);
        // Found waiting, it is finished as a new request is: a long plan whose
        // run a stop part-way never attached gets it now, so it never runs
        // inline, and its person gets the Inbox item that stop may have kept
        // from them (recorded once per request, so never a second).
        if (standing !== null) return await this.afterHold(standing);
        if (attempt === 0) undo = await beforeNew?.();
        const now = this.now();
        const id = randomUUID();
        refused = false;
        const made = await this.repo.insert({
          id,
          personId: input.caller.personId,
          callerKind: input.caller.kind,
          credentialId: input.caller.credentialId,
          credentialFamilyId: input.caller.familyId,
          agentName: input.caller.agentName,
          door: input.door,
          machine: input.caller.machine,
          environment: input.environment,
          items: input.items,
          summary: summaryOf(input.items),
          dedupeKey,
          createdAt: now,
          endsAt: now + APPROVAL_REQUEST_LIFETIME_MS,
        });
        if (made) return await this.afterHold(await this.mustGet(id));
        refused = true;
      }
      // Another caller's request took the key twice in a row: read it.
      const raced = await this.waitingFor(dedupeKey);
      if (raced !== null) return raced;
      throw NextlyError.conflict({
        reason: "state",
        message: "The approval request changed while it was made. Ask again.",
      });
    } finally {
      // Not before the answer is known: a second attempt that makes a request
      // keeps what was done for the first, so it can neither be refused for
      // want of it nor have it done twice.
      if (refused && undo !== undefined) await this.tell(undo);
    }
  }

  /**
   * The request as stored, or null, with nothing written: not settled, so a
   * reader that has not yet decided it may act on the request (the approval
   * page, before it knows the request is the signed-in person's) records no
   * expiry by reading it. Its view still derives the state the clock gives
   * (`stateWordAt`).
   */
  // Reached through the runner's dependencies (`api/approvals/page-routes`).
  // fallow-ignore-next-line unused-class-member
  peek(id: string): Promise<ApprovalRequestRow | null> {
    return this.repo.get(id);
  }

  /** The request, as it reads now (a waiting one past its hour as expired), or null. */
  async get(id: string): Promise<ApprovalRequestRow | null> {
    const row = await this.repo.get(id);
    return row === null ? null : this.settled(row);
  }

  /**
   * The requests made through one sign-in and the passes made from it,
   * newest first: `limit` of them after the first `offset`, and how many
   * there are in all. By offset, so a page-numbered reader and a cursor
   * reader page the one list the same way.
   */
  // Reached through the store a door is handed (`api/approvals/requester-routes`).
  // fallow-ignore-next-line unused-class-member
  async listForFamily(
    familyId: string,
    { limit, offset }: { limit: number; offset: number },
    { settle = true }: { settle?: boolean } = {}
  ): Promise<{ rows: ApprovalRequestRow[]; total: number }> {
    const [rows, total] = await Promise.all([
      this.repo.listForFamily(familyId, limit, offset),
      this.repo.countForFamily(familyId),
    ]);
    return {
      // Unsettled for a reader that must write nothing; its view still derives the state the
      // clock gives (`stateWordAt`).
      rows: settle
        ? await Promise.all(rows.map(row => this.settled(row)))
        : rows,
      total,
    };
  }

  /**
   * The request, as it reads now, for its caller: only within the sign-in
   * family it was made through. Every reader of a caller's own request asks
   * this one question, so a door and an operation can't disagree on whose
   * request it is.
   *
   * @throws NextlyError (`NOT_FOUND`) for a request of another family, as
   *   for one that does not exist.
   */
  async getForFamily(
    id: string,
    caller: { readonly familyId: string }
  ): Promise<ApprovalRequestRow> {
    return ofFamily(await this.get(id), id, caller);
  }

  /**
   * The request as stored, for its caller, with nothing written: not settled, so no expiry or
   * abandoned run is recorded by reading it. For a reader that must write nothing, such as an
   * operation's plan; its view still derives the state the clock gives (`stateWordAt`). The
   * same family check as `getForFamily`.
   *
   * @throws NextlyError (`NOT_FOUND`) for a request of another family, as for one that does not
   *   exist.
   */
  // Reached through the run path's approvals dependency (`operations/run/run-operation`).
  // fallow-ignore-next-line unused-class-member
  async peekForFamily(
    id: string,
    caller: { readonly familyId: string }
  ): Promise<ApprovalRequestRow> {
    return ofFamily(await this.repo.get(id), id, caller);
  }

  /**
   * Withdraw a waiting request, for its caller: only within the sign-in
   * family it was made through, so another person, or another of the same
   * person's sign-ins, can't take it back.
   *
   * @throws NextlyError (`NOT_FOUND`) for a request of another family, as
   *   for one that does not exist; (`CONFLICT`) for one that has ended.
   */
  async withdraw(
    id: string,
    caller: { readonly familyId: string }
  ): Promise<ApprovalRequestRow> {
    const row = await this.getForFamily(id, caller);
    const now = this.now();
    const moved = await this.repo.move({
      id,
      from: ["waiting"],
      to: "withdrawn",
      set: endingColumns(row, now),
      where: [
        { column: "credentialFamilyId", op: "=", value: caller.familyId },
        { column: "endsAt", op: ">", value: now },
      ],
      now,
    });
    if (!moved) throw this.alreadyEnded(await this.mustGet(id));
    return this.afterEnd(await this.mustGet(id));
  }

  /**
   * Record its person's decision on a waiting request: the one compare-and-
   * set that moves it, so of two decisions one wins and the other changes
   * nothing. An approval records whether the caller's credential stood.
   * Running it is the runner's (`./run-approved`).
   *
   * @returns the request, and whether this call decided it.
   * @throws NextlyError (`NOT_FOUND`) when there is no such request, or it
   *   is not for the person deciding.
   */
  async decide(
    id: string,
    decision: ApprovalRequestDecision
  ): Promise<{ decided: boolean; request: ApprovalRequestRow }> {
    const row = await this.get(id);
    if (row === null || row.personId !== decision.by) {
      throw NextlyError.notFound({
        logContext: { reason: "approval-request-not-the-deciders", id },
      });
    }
    const now = this.now();
    const standing = decision.approve
      ? await callerStanding(this.deps.credentials, row.credentialId, now)
      : null;
    const moved = await this.repo.move({
      id,
      from: ["waiting"],
      to: decision.approve ? "approved" : "refused",
      set: {
        dedupe_key: null,
        decided_at: now,
        decided_by: decision.by,
        decided_via: decision.via,
        decided_device: decision.device ?? null,
        decided_place: decision.place ?? null,
        pass_at_approval: standing,
        // A refusal ends it; an approved request keeps its inputs to run.
        ...(decision.approve ? {} : endingColumns(row, now)),
      },
      where: [
        { column: "personId", op: "=", value: decision.by },
        { column: "endsAt", op: ">", value: now },
      ],
      now,
    });
    const request = await this.mustGet(id);
    if (!moved) return { decided: false, request };
    return { decided: true, request: await this.afterEnd(request) };
  }

  /**
   * Take an approved request up to run it: true for the one caller that
   * moved it to running.
   *
   * @experimental
   */
  async claim(id: string, runId?: string): Promise<boolean> {
    return this.repo.move({
      id,
      from: ["approved"],
      to: "running",
      ...(runId === undefined ? {} : { set: { run_id: runId } }),
      now: this.now(),
    });
  }

  /**
   * Record how a request ended once it was approved: from approved when it
   * never ran (its caller no longer stood), from running otherwise. Its
   * inputs are cleared and its result kept.
   *
   * @experimental
   */
  async finish(id: string, end: ApprovalRunEnd): Promise<ApprovalRequestRow> {
    const row = await this.mustGet(id);
    const now = this.now();
    await this.repo.move({
      id,
      from: statesBefore(end.state),
      to: end.state,
      set: {
        ...endingColumns(row, now),
        result: end.result,
        error_code: end.errorCode,
        ran_at: now,
      },
      now,
    });
    const ended = await this.mustGet(id);
    // A long plan stopped before its run started: its run waits no more.
    if (ended.state === "failed" && ended.runId !== null) {
      const runs = this.deps.longRuns?.();
      const runId = ended.runId;
      if (runs !== undefined) {
        await this.tell(async () => {
          if ((await runs.stateOf(runId)) === "waiting_for_approval") {
            await runs.cancel(runId);
          }
        });
      }
    }
    return ended;
  }

  /**
   * `row`, with the background run a long plan runs in: started waiting for
   * approval and attached where the request has none, as when a stop came
   * between making the request and attaching it. Of two callers attaching at
   * once, one run is kept and the other cancelled. A short plan, or one with
   * its run, is returned as it is.
   *
   * @experimental
   */
  async withLongRun(row: ApprovalRequestRow): Promise<ApprovalRequestRow> {
    if (row.items.length <= INLINE_PLAN_ITEMS || row.runId !== null) {
      return row;
    }
    const longRuns = this.deps.longRuns?.();
    if (longRuns === undefined) {
      throw NextlyError.internal({
        logContext: { reason: "approval-long-plan-without-runs", id: row.id },
      });
    }
    const runId = await longRuns.startWaiting(row.id);
    if (!(await this.repo.setRun(row.id, runId, this.now()))) {
      await this.tell(() => longRuns.cancel(runId));
    }
    return this.mustGet(row.id);
  }

  /**
   * Save the results so far of a running request, fenced on the request as
   * read: a long plan's data run saves after each step, and a short plan's
   * run before and after each operation, so a run that stops leaves them.
   *
   * @experimental
   */
  saveResults(
    row: ApprovalRequestRow,
    results: readonly ApprovalItemResult[]
  ): Promise<boolean> {
    return this.repo.saveResults(row.id, row, results, this.now());
  }

  /** The request that waits on `dedupeKey`, once its expiry is settled. */
  private async waitingFor(
    dedupeKey: string
  ): Promise<ApprovalRequestRow | null> {
    const found = await this.repo.byDedupeKey(dedupeKey);
    if (found === null) return null;
    const settled = await this.settled(found);
    return settled.state === "waiting" ? settled : null;
  }

  /**
   * `row`, its expiry written first when its hour is over, its end when the
   * background run a long plan runs in was cancelled, and its end when the
   * runner of a short plan abandoned it.
   */
  private async settled(row: ApprovalRequestRow): Promise<ApprovalRequestRow> {
    const now = this.now();
    if (inlineRunAbandoned(row, now)) return this.endedAbandoned(row, now);
    if (!waitIsOver(row, now)) return this.endedWithItsRun(row);
    const moved = await this.repo.move({
      id: row.id,
      from: ["waiting"],
      to: "expired",
      set: endingColumns(row, now),
      where: [{ column: "endsAt", op: "<=", value: now }],
      now,
    });
    const read = await this.mustGet(row.id);
    return moved ? this.afterEnd(read) : read;
  }

  /**
   * `row`, ended from the results its runner saved, once that runner has
   * saved nothing for the lease (`inlineRunAbandoned`): nothing runs again,
   * and its inputs are cleared. Fenced on the row as read, so a runner that
   * saved meanwhile keeps the request. Read, as its expiry is, not swept.
   */
  private async endedAbandoned(
    row: ApprovalRequestRow,
    now: number
  ): Promise<ApprovalRequestRow> {
    const end = abandonedEnd(row);
    await this.repo.move({
      id: row.id,
      from: ["running"],
      to: end.state,
      set: {
        ...endingColumns(row, now),
        result: end.result,
        error_code: end.errorCode,
        ran_at: now,
      },
      where: [{ column: "updatedAt", op: "=", value: row.updatedAt }],
      now,
    });
    return this.mustGet(row.id);
  }

  /**
   * `row`, ended failed when its long plan's background run was cancelled
   * (an administrator's cancel is final): the items that ran stay in its
   * result, and its inputs are cleared. Read, as its expiry is, rather than
   * swept; asked only of a long plan's request that has not ended.
   */
  private async endedWithItsRun(
    row: ApprovalRequestRow
  ): Promise<ApprovalRequestRow> {
    const runs = this.deps.longRuns?.();
    if (
      row.runId === null ||
      runs === undefined ||
      !RUN_HELD_STATES.includes(row.state) ||
      (await runs.stateOf(row.runId)) !== "cancelled"
    ) {
      return row;
    }
    const now = this.now();
    const moved = await this.repo.move({
      id: row.id,
      from: [row.state],
      to: "failed",
      set: {
        ...endingColumns(row, now),
        result: row.result ?? [],
        error_code: "APPROVAL_RUN_CANCELLED",
        ran_at: now,
      },
      now,
    });
    const read = await this.mustGet(row.id);
    if (moved) {
      await this.tell(() =>
        this.deps
          .notices()
          .remove({ kind: APPROVAL_WAITING_NOTICE, subjectId: row.id })
      );
    }
    return read;
  }

  /** After a request is made, or found waiting: its long plan's run, and its Inbox item. */
  private async afterHold(
    row: ApprovalRequestRow
  ): Promise<ApprovalRequestRow> {
    const held = await this.withLongRun(row);
    await this.tell(() =>
      this.deps.notices().record({
        kind: APPROVAL_WAITING_NOTICE,
        userId: row.personId,
        subjectId: row.id,
        occurrence: row.id,
        data: { title: row.summary.title, agent: row.agentName },
        // Nobody acted on the person's behalf here as far as the Inbox is
        // concerned: the asker is often the person's own sign-in.
        actor: null,
      })
    );
    // A decision or withdrawal between reading the request and recording its
    // item took any item away before this one was recorded: read the request
    // again, and take this one away too where it no longer waits.
    const current = await this.mustGet(row.id);
    if (current.state !== "waiting") {
      await this.tell(() =>
        this.deps
          .notices()
          .remove({ kind: APPROVAL_WAITING_NOTICE, subjectId: row.id })
      );
      return current;
    }
    return held;
  }

  /** After a request's waiting ended: its Inbox item goes, and a run that waits for it ends. */
  private async afterEnd(row: ApprovalRequestRow): Promise<ApprovalRequestRow> {
    await this.tell(() =>
      this.deps
        .notices()
        .remove({ kind: APPROVAL_WAITING_NOTICE, subjectId: row.id })
    );
    if (row.state === "approved") return row;
    await this.endRun(row);
    return row;
  }

  /** Cancel the data run a long plan's request held, which will not run. */
  private async endRun(row: ApprovalRequestRow): Promise<void> {
    const runs = this.deps.longRuns?.();
    if (row.runId === null || runs === undefined) return;
    await this.tell(() => runs.cancel(row.runId as string));
  }

  /**
   * Tell the Inbox or the run record, without failing the change it follows:
   * a request stands whether or not its item could be written.
   */
  private async tell(work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
    } catch (error) {
      this.deps.logger?.warn("An approval request's follow-up failed.", {
        reason: "approval-request-follow-up",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * The refusal to withdraw a request that no longer waits, naming its state
   * as its caller reads it everywhere else (a running one as approved, one
   * waiting past its hour as expired).
   */
  private alreadyEnded(row: ApprovalRequestRow): NextlyError {
    return NextlyError.conflict({
      reason: "state",
      message: `The approval request ${stateClauseAt(row, this.now())}, so it can't be withdrawn.`,
      logContext: { id: row.id, state: row.state },
    });
  }

  private async mustGet(id: string): Promise<ApprovalRequestRow> {
    const row = await this.repo.get(id);
    if (row === null) {
      throw NextlyError.notFound({ logContext: { id } });
    }
    return row;
  }
}
