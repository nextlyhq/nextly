/**
 * The approval page's routes, for the signed-in person a request is for:
 *
 * - `GET {api}/approvals/<id>`: the request as its person reads it on the
 *   page; another person is told only that it isn't theirs.
 * - `POST {api}/approvals/<id>/decision`, `{ approve: boolean }`: approve or
 *   refuse it. An approved request is run at once: a short plan while the
 *   decision is answered, so the answer carries how it ended; a long plan is
 *   let go to its data run, and answered running. When the run hands back
 *   nothing (another runner took the request up first), the answer reads the
 *   request again, so it says how the request stands rather than how the
 *   decision left it. Posting an approval again for one the same person
 *   approved whose run never started resumes it (`runLeftBehind`).
 *
 * An approved request whose operation hands a secret over (a new API key) is
 * answered with the secret once, inside the decision's item
 * (`item.handOver`), as the key routes answer a new key inside theirs, and
 * only when it ran. Nothing stores it: the request, a read of it, the
 * caller's answers and the log never hold it, so a read after the decision,
 * and a hand-over lost to a run that stopped, show none.
 *
 * A session only: an API key, an agent pass and a command-line sign-in are
 * refused as person-only, whatever they hold, so only the page decides. Its
 * own route group, apart from the command door's bearer routes
 * (`./requester-routes`), so no bearer reaches a decision by its path. Every
 * answer, refusals included, is never stored by a cache.
 *
 * @module api/approvals/page-routes
 * @experimental
 */
import { z } from "zod";

import {
  approximatePlace,
  type PlaceSources,
} from "../../auth/cli-sign-in/place";
import { crossSiteSessionWrite } from "../../auth/csrf/cross-site-session-write";
import { acceptedOwnOrigin } from "../../auth/csrf/validate";
import type { AuthContext } from "../../auth/middleware";
import {
  approvalPageView,
  stateClauseAt,
  type ApprovalPageView,
} from "../../domains/agent-access/approvals/request-view";
import {
  runApproved,
  type ApprovedRunDeps,
} from "../../domains/agent-access/approvals/run-approved";
import type { ApprovalRequestRow } from "../../domains/agent-access/approvals/types";
import type { effectiveAIAccessLevel } from "../../domains/command-door/ai-access-setting";
import { NextlyError } from "../../errors/nextly-error";
import type {
  EntityPermissionAction,
  OperationHandOver,
} from "../../operations/definition";
import type { ListedOperation } from "../../operations/list";
import { MANAGE_BACKGROUND_JOBS } from "../../operations/run/access";
import { namedEntityOf } from "../../operations/run/entity-permission";
import { readBoundedJsonBody } from "../read-json-body";
import {
  privateToSession,
  respondAccepted,
  respondAction,
  respondDoc,
} from "../response-shapes";
import { withErrorHandler } from "../with-error-handler";

import { decidedDevice, decidedVia } from "./decided-on";

/** What the page's routes act through, read once a session is found. */
export interface ApprovalPageDeps {
  /** The site's requests, its operation list and the runner of an approved request. */
  runs: () => Promise<ApprovedRunDeps>;
  /** Whether a person holds a stored permission now, as the run asks it. */
  holds: (personId: string) => (permission: string) => Promise<boolean>;
  /**
   * Whether a person may take an action on a collection or Single now, by its
   * slug, as a run judged on what its input names (`entity`) asks it.
   */
  mayPerform: (
    personId: string
  ) => (action: EntityPermissionAction, slug: string) => Promise<boolean>;
  /** The AI access level in force, and the lock holding it at Off. */
  aiAccess: () => ReturnType<typeof effectiveAIAccessLevel>;
  /** Which hosts' location headers name the place a decision was made. */
  placeSources: PlaceSources;
}

/** How the routes find the caller, and the rest of what they need. */
interface ApprovalPageRouteDeps {
  /** The verified caller of a request: a session, or a refusal. */
  authenticate: (request: Request) => Promise<AuthContext>;
  load: () => Promise<ApprovalPageDeps>;
}

/** The view another person is shown: no content of the request. */
interface NotYoursView {
  readonly view: "not-you";
  readonly signedInAs: string;
}

/** A decision's body is one short field; nothing larger is a real one. */
const DECISION_BODY_LIMIT = 1024;

/** The decision's body: whether to approve, and nothing else. */
const DECISION_BODY = z.object({ approve: z.boolean() }).strict();

/** What the page refuses anything but a session as doing. */
const DOING = "decide an approval request";

/**
 * The signed-in person behind `request`, from its session cookie alone. A
 * bearer token is never verified here: the request is authenticated without
 * its `Authorization` header, and one that carried a bearer but no session is
 * refused as person-only, so an agent pass or a command-line sign-in is told
 * only a person decides, not that its token was unknown.
 */
async function signedInPerson(
  authenticate: ApprovalPageRouteDeps["authenticate"],
  request: Request
): Promise<AuthContext> {
  const bearer = request.headers.has("authorization");
  const headers = new Headers(request.headers);
  headers.delete("authorization");
  let caller: AuthContext;
  try {
    caller = await authenticate(new Request(request.url, { headers }));
  } catch (error) {
    if (!bearer) throw error;
    throw NextlyError.personOnly({
      doing: DOING,
      logContext: { reason: "approval-page-bearer" },
    });
  }
  // Without a bearer only a session authenticates; held here should that change.
  if (caller.authMethod !== "session") {
    throw NextlyError.personOnly({
      doing: DOING,
      logContext: { reason: "approval-page-not-session" },
    });
  }
  return caller;
}

/** The signed-in person by name, as the page names them. */
function nameOf(person: AuthContext): string {
  const name = person.userName?.trim();
  if (name) return name;
  return person.userEmail ?? person.userId;
}

function notFound(id: string): NextlyError {
  return NextlyError.notFound({
    logContext: { reason: "approval-request-not-the-persons", id },
  });
}

/** The decision a body asks for, or a validation error naming no value. */
async function decisionOf(request: Request): Promise<boolean> {
  const parsed = DECISION_BODY.safeParse(
    await readBoundedJsonBody(request, DECISION_BODY_LIMIT, {
      route: "approval-decision",
    })
  );
  if (!parsed.success) {
    throw NextlyError.validation({
      errors: parsed.error.issues.map(issue => ({
        path: issue.path.join("."),
        code: "INVALID",
        message: "Send only `approve`, as true or false.",
      })),
    });
  }
  return parsed.data.approve;
}

/**
 * What the approving person must hold for a run of `op` on `input`, the
 * request item's own, whatever identity the run itself acts as (a key's scope
 * included), so a person can approve only what they could do:
 *
 * - `permission`: that stored permission;
 * - `background-run`: the permission to follow every background run, since
 *   the page can't tell which run the item reads or steers;
 * - `entity`: that they may take its action on the collection or Single the
 *   item's input names, asked as the run through the site's door asks it, its
 *   rules included; never, where it names no one of them;
 * - `own-data`, `own-approval-requests` and `review-state`: to be the person
 *   the run acts for, and no more;
 * - `project` and `maintenance`: never, since no site door runs them and the
 *   page can't show what they would do.
 *
 * Exhaustive, so a kind added later must say what its approver holds.
 */
type ApproverNeed =
  | { readonly kind: "permission"; readonly name: string }
  | {
      readonly kind: "entity";
      readonly action: EntityPermissionAction;
      readonly slug: string;
    }
  | { readonly kind: "the-person" }
  | { readonly kind: "never" };

async function approverNeedOf(
  op: Pick<ListedOperation, "permission" | "input">,
  input: unknown
): Promise<ApproverNeed> {
  const { permission } = op;
  switch (permission.kind) {
    case "permission":
      return { kind: "permission", name: permission.name };
    case "background-run":
      return { kind: "permission", name: MANAGE_BACKGROUND_JOBS };
    case "entity": {
      // Parsed as the run parses it, so what is approved is what will run.
      const parsed = await op.input["~standard"].validate(input);
      if (parsed.issues !== undefined) return { kind: "never" };
      const named = namedEntityOf(permission.action, parsed.value);
      return "problem" in named
        ? { kind: "never" }
        : { kind: "entity", action: permission.action, slug: named.slug };
    }
    case "own-data":
    case "own-approval-requests":
    case "review-state":
      return { kind: "the-person" };
    case "project":
    case "maintenance":
      return { kind: "never" };
  }
}

/** Whether `personId` holds what `need` asks of the approver of `request`. */
async function approverHolds(
  need: ApproverNeed,
  request: ApprovalRequestRow,
  personId: string,
  deps: Pick<ApprovalPageDeps, "holds" | "mayPerform">
): Promise<boolean> {
  if (need.kind === "never") return false;
  if (need.kind === "the-person") return request.personId === personId;
  if (need.kind === "entity") {
    return deps.mayPerform(personId)(need.action, need.slug);
  }
  return deps.holds(personId)(need.name);
}

/**
 * Refuse an approval the person can't give now: an operation whose run asks
 * more than they hold (`approverNeedOf`, for every permission kind), asked
 * as the run asks it, or AI access Off or held there. A precondition, asked
 * before anything is decided or run, and of approvals alone, so a refusal
 * always goes through.
 */
async function mayApprove(
  deps: ApprovalPageDeps,
  run: ApprovedRunDeps,
  request: ApprovalRequestRow,
  personId: string
): Promise<void> {
  const list = await run.operations();
  for (const item of request.items) {
    const op = list.byId(item.operation);
    // An operation the site no longer lists can't be shown to be held.
    if (
      op === undefined ||
      !(await approverHolds(
        await approverNeedOf(op, item.input),
        request,
        personId,
        deps
      ))
    ) {
      throw NextlyError.approvalPermissionNotHeld({
        logContext: {
          reason: "approval-permission-not-held",
          id: request.id,
          operation: item.operation,
        },
      });
    }
  }
  const { level, lockedBy } = await deps.aiAccess();
  if (level === "off" || lockedBy !== null) {
    throw NextlyError.approvalPolicyRefusal({
      code: "RUN_REFUSED_AI_ACCESS_OFF",
      message:
        lockedBy === null
          ? "This request can't be approved while AI access is Off, so nothing was changed. You can still refuse it."
          : "This request can't be approved while AI is turned off where the site is deployed, so nothing was changed. You can still refuse it.",
      // Which of the two, for the page to say what changed and who can
      // change it back: an owner in Settings, or only the deploy's settings.
      publicData: {
        approvalBlocked:
          lockedBy === null ? "ai-access-off" : "ai-access-locked",
      },
    });
  }
}

/** The refusal of a decision on a request already decided or ended. */
function alreadyDecided(
  request: ApprovalRequestRow,
  approve: boolean,
  now: number
): NextlyError {
  return NextlyError.conflict({
    reason: "state",
    message: `This approval request ${stateClauseAt(request, now)}, so it can't be ${approve ? "approved" : "refused"}.`,
    logContext: { id: request.id, state: request.state },
  });
}

/**
 * Whether `request` is one `by` approved whose run a failure left behind:
 * approved but never taken up (the process ended between the decision and
 * its run), or a long plan's request taken up whose data run was never let
 * go. Approving it again takes the run up where it stopped, with no second
 * decision: `runApproved` claims an approved request once, and lets a long
 * plan's data run go only while it still waits, so nothing that ran runs
 * again. A short plan's request left running is settled by its lease instead.
 */
function runLeftBehind(request: ApprovalRequestRow, by: string): boolean {
  if (request.decidedBy !== by) return false;
  return (
    request.state === "approved" ||
    (request.state === "running" && request.runId !== null)
  );
}

/** How a decision left a request, and the secret its run handed over, if any. */
interface DecidedRequest {
  readonly row: ApprovalRequestRow;
  readonly handOver: OperationHandOver | null;
}

/**
 * Record the person's decision, from where `request` says it was made, and
 * run an approved request while the decision is answered: a short plan to
 * its end, a long one let go to its data run once that run is recorded as
 * queued. The request as it then stands, with the secret its run handed
 * over.
 *
 * @throws NextlyError (`CONFLICT`) when the compare-and-set found the
 *   request decided or ended already, unless it is the person's own approval
 *   whose run was left behind (`runLeftBehind`): nothing is decided or run.
 */
async function decidedAndRun(
  deps: ApprovalPageDeps,
  run: ApprovedRunDeps,
  request: Request,
  decision: { id: string; approve: boolean; by: string }
): Promise<DecidedRequest> {
  const { id, approve, by } = decision;
  const decided = await run.requests.decide(id, {
    approve,
    by,
    via: decidedVia(request.headers),
    device: decidedDevice(request.headers.get("user-agent")),
    place: approximatePlace(request, deps.placeSources),
  });
  if (!decided.decided) {
    if (approve && runLeftBehind(decided.request, by)) {
      return afterRun(run, id, decided.request);
    }
    throw alreadyDecided(decided.request, approve, (run.now ?? Date.now)());
  }
  if (!approve) return { row: decided.request, handOver: null };
  return afterRun(run, id, decided.request);
}

/**
 * Run the approved request `id`, and answer it as it then stands. Where the
 * run left nothing to answer with (it found no request to take up), the
 * request is read again, since another runner may have moved it on since the
 * decision; `decided`, the request as the decision left it, only when that
 * read finds nothing either. The secret the run handed over is kept here,
 * in this one decision's answer, and nowhere else.
 */
async function afterRun(
  run: ApprovedRunDeps,
  id: string,
  decided: ApprovalRequestRow
): Promise<DecidedRequest> {
  let handOver: OperationHandOver | null = null;
  const row =
    (await runApproved(run, id, secret => {
      handOver = secret;
    })) ??
    (await run.requests.get(id)) ??
    decided;
  return { row, handOver };
}

/**
 * The decision's answer: accepted while its run goes on, done otherwise. A
 * secret the run handed over goes inside the item, as `handOver`, only for a
 * request that ran: one that stopped after it was handed over shows the page's
 * lost hand-over instead, and no secret.
 */
function decisionAnswer(
  view: ApprovalPageView,
  handOver: OperationHandOver | null
): Response {
  const message = decisionMessage(view);
  if (view.running) return respondAccepted(message, { item: view });
  const item =
    handOver !== null && view.state === "ran"
      ? { ...view, handOver: { key: handOver.key } }
      : view;
  return respondAction(message, { item });
}

/** What the person is told of their decision, by how the request stands. */
function decisionMessage(view: ApprovalPageView): string {
  if (view.running) return "Approved. It is running.";
  switch (view.state) {
    case "ran":
      return "Approved. It ran.";
    case "failed":
      return "Approved, but the run failed.";
    case "out of date":
      return "Approved, but it was out of date, so nothing was changed.";
    case "refused":
      return "Refused. Nothing was changed.";
    default:
      return "Decided.";
  }
}

/**
 * The approval page's handlers, by the method name the route table gives
 * them, each taking the request id from the path.
 *
 * @experimental
 */
export function createApprovalPageHandlers({
  authenticate,
  load,
}: ApprovalPageRouteDeps) {
  const readApproval = privateToSession(
    withErrorHandler(async (request: Request, id: string) => {
      const person = await signedInPerson(authenticate, request);
      const run = await (await load()).runs();
      // Read with nothing written until it is known to be this person's.
      const stored = await run.requests.peek(id);
      if (stored === null) throw notFound(id);
      if (stored.personId !== person.userId) {
        const notYours: NotYoursView = {
          view: "not-you",
          signedInAs: nameOf(person),
        };
        return respondDoc(notYours);
      }
      const row = (await run.requests.get(id)) ?? stored;
      return respondDoc(
        approvalPageView(
          row,
          acceptedOwnOrigin(request),
          (run.now ?? Date.now)(),
          nameOf(person)
        )
      );
    })
  );

  // Every precondition is asked before anything is written, in this order:
  // the session, the origin, the decision, the request is the person's own,
  // and for an approval what the person may approve now. Then the decision is
  // one compare-and-set, so a lost race is told from its result.
  const decideApproval = privateToSession(
    withErrorHandler(async (request: Request, id: string) => {
      const person = await signedInPerson(authenticate, request);
      const crossSite = crossSiteSessionWrite(
        request,
        request.method,
        person,
        "approval-decision-cross-site"
      );
      if (crossSite !== null) throw crossSite;
      const approve = await decisionOf(request);
      const deps = await load();
      const run = await deps.runs();
      const stored = await run.requests.peek(id);
      if (stored === null || stored.personId !== person.userId) {
        throw notFound(id);
      }
      // An ended request is told by its state: its input is cleared, so what
      // it would ask of the person can no longer be read from it.
      if (approve && stored.inputsClearedAt !== null) {
        throw alreadyDecided(stored, approve, (run.now ?? Date.now)());
      }
      if (approve) await mayApprove(deps, run, stored, person.userId);
      const ended = await decidedAndRun(deps, run, request, {
        id,
        approve,
        by: person.userId,
      });
      return decisionAnswer(
        approvalPageView(
          ended.row,
          acceptedOwnOrigin(request),
          (run.now ?? Date.now)(),
          nameOf(person)
        ),
        ended.handOver
      );
    })
  );

  return { readApproval, decideApproval };
}

/** The handlers, by the method name the route table gives them. */
type ApprovalPageHandlers = ReturnType<typeof createApprovalPageHandlers>;

/**
 * Send a parsed route to its handler with the request id its path named.
 *
 * @experimental
 */
export function dispatchApprovalPage(
  handlers: ApprovalPageHandlers,
  request: Request,
  method: string,
  routeParams: Record<string, string>
): Promise<Response> {
  const id = routeParams.requestId ?? "";
  if (method === "readApproval") return handlers.readApproval(request, id);
  if (method === "decideApproval") return handlers.decideApproval(request, id);
  throw NextlyError.notFound({
    logContext: { service: "approvalPage", method },
  });
}
