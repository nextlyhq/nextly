/**
 * `nextly approvals list|get|reject`: the caller's own approval requests on a live site, read and
 * taken back through the site's command door (`--site <name>`).
 *
 * A run on a live site that needs a person's approval is held there as an approval request
 * (`domains/agent-access/approvals`), kept under the command-line sign-in it was made through and
 * the agent passes made from it. These operations are handed only that sign-in's requests
 * (`own-approval-requests`), held to it by the door from the credential it resolved, never from
 * the input: another person's request, or one made through another of the same person's sign-ins,
 * reads as one that does not exist, whatever the caller may do on the site. An API key makes no
 * request, so a call with one is refused; so is a run on this machine, which keeps none.
 *
 * - `approvals list`: the requests, newest first, as `{ items, meta }` with a cursor (`--limit`,
 *   `--after`) and the true total.
 * - `approvals get`: one request: what it asks for, where it stands, its approval page and, once
 *   it ran, its result. Never its inputs.
 * - `approvals reject`: takes back a request that still waits, so it never runs. A request already
 *   decided, run, withdrawn or expired is refused, naming its state. Deciding a request is the
 *   approval page's alone.
 *
 * @module operations/core/approvals
 * @experimental
 */
import { z } from "zod";

import { listText } from "../../../cli/render/list-text";
import {
  APPROVAL_REQUEST_VIEW,
  APPROVAL_REQUESTS_PAGE_MOST,
  type ApprovalRequestView,
} from "../../../domains/agent-access/approvals/request-view";
import { NextlyError } from "../../../errors/nextly-error";
import {
  defineOperation,
  type OperationApprovalsContext,
  type OperationContext,
  type OperationDefinition,
  type OperationEffects,
} from "../../definition";
import { LIST_PAGE_META } from "../list-page";

/** Why these operations need no stored permission: whose requests they read is the sign-in's. */
const OWN_APPROVAL_REQUESTS = {
  kind: "own-approval-requests",
  reason:
    "A caller reads and takes back only the approval requests made through their own command-line sign-in and its agent passes.",
} as const;

/** Reads only. */
const READS: OperationEffects = {
  destroys: false,
  idempotent: true,
  outside: false,
  spendsAi: false,
};

/** A request's ID, as the site makes them. */
const REQUEST_ID = z.string().min(1).max(200);

/** How many requests one page lists unless told. */
const PAGE_DEFAULT = 20;

/** Where a page of requests ended, as `--after` takes it: how many came before the next page. */
const CURSOR = z.object({ o: z.number().int().min(0) });

function cursorOf(offset: number): string {
  return Buffer.from(JSON.stringify({ o: offset })).toString("base64url");
}

/** The offset a cursor names, or undefined where it is not one this list gave. */
function cursorRead(cursor: string): number | undefined {
  try {
    const parsed = CURSOR.safeParse(
      JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"))
    );
    return parsed.success ? parsed.data.o : undefined;
  } catch {
    return undefined;
  }
}

const LIST_INPUT = z
  .object({
    limit: z.number().int().min(1).max(APPROVAL_REQUESTS_PAGE_MOST).optional(),
    after: z
      .string()
      .refine(cursor => cursorRead(cursor) !== undefined, {
        message: "is not a cursor `nextly approvals list` gave",
      })
      .optional(),
  })
  .strict();

const LIST_OUTPUT = z.object({
  items: z.array(APPROVAL_REQUEST_VIEW),
  meta: LIST_PAGE_META,
});

const ONE_INPUT = z.object({ id: REQUEST_ID }).strict();

/** The caller's requests, as the run path hands them to these operations alone. */
function approvalsOf(context: OperationContext): OperationApprovalsContext {
  if (context.approvals === undefined) {
    throw NextlyError.internal({
      logContext: {
        reason: "approvals-operation-without-requests",
        door: context.door,
      },
    });
  }
  return context.approvals;
}

/** Who asked for a request, as a person reads it. */
function askedBy(request: ApprovalRequestView): string {
  return request.agent ?? "your sign-in";
}

/** The lines `approvals get` and `approvals reject` print for one request. */
function requestLines(request: ApprovalRequestView): string[] {
  const lines = [
    `Approval request ${request.id} · ${request.state}`,
    `  ${request.summary.title}`,
  ];
  if (request.summary.detail !== null) {
    lines.push(`  ${request.summary.detail}`);
  }
  lines.push(
    `  Asked by ${askedBy(request)} at ${request.createdAt}`,
    request.state === "waiting"
      ? `  Waits until ${request.expiresAt} on its approval page: ${request.link}`
      : `  Approval page: ${request.link}`
  );
  if (request.decidedAt !== null) {
    lines.push(
      `  Decided at ${request.decidedAt}${request.decidedVia === null ? "" : ` (${request.decidedVia})`}`
    );
  }
  for (const ran of request.result ?? []) {
    lines.push(
      `  ${ran.operation}: ${ran.status}${ran.error === undefined ? "" : ` (${ran.error.message})`}`
    );
  }
  return lines;
}

const approvalsListOperation = defineOperation({
  id: "approvals.list",
  version: 1,
  command: ["approvals", "list"],
  aliases: [],
  summary: "List your approval requests on a site, newest first",
  description:
    "Lists the approval requests made through your command-line sign-in and the agent passes made from it on a live site, newest first: each run that waited for a person's approval, with its state (waiting, approved, ran, failed, out of date, refused, withdrawn, expired), its one-line summary and its approval page. Never the inputs a request holds. Pages with limit and after; reads only. Runs only through a saved site's command door, with a command-line sign-in or agent pass.",
  input: LIST_INPUT,
  output: LIST_OUTPUT,
  level: "read",
  // A request holds what its run answered, and a summary that names what it was about.
  showsSiteData: true,
  effects: READS,
  // The requests are kept on the site, under the sign-in its command door resolved.
  doors: ["site"],
  permission: OWN_APPROVAL_REQUESTS,
  dryRun: false,
  long: false,
  examples: [
    { summary: "Your newest approval requests", input: {} },
    { summary: "Five at a time", input: { limit: 5 } },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  run: async (context, input) => {
    const limit = input.limit ?? PAGE_DEFAULT;
    const offset =
      input.after === undefined ? 0 : (cursorRead(input.after) ?? 0);
    const { items, total } = await approvalsOf(context).list({
      limit,
      offset,
    });
    const reached = offset + items.length;
    return {
      items: [...items],
      meta: {
        limit,
        // The true total says whether another page exists, so none is read ahead.
        next: items.length > 0 && reached < total ? cursorOf(reached) : null,
        total,
        truncated: false,
      },
    };
  },
  text: (result, style) =>
    result.items.length === 0 && result.meta.next === null
      ? ["No approval requests."]
      : listText({
          items: result.items.map(request => ({
            id: request.id,
            state: request.state,
            request: request.summary.title,
            askedBy: askedBy(request),
            createdAt: request.createdAt,
          })),
          columns: ["id", "state", "request", "askedBy", "createdAt"],
          page: result.meta,
          command: style.again,
          color: style.color,
        }),
});

const approvalsGetOperation = defineOperation({
  id: "approvals.get",
  version: 1,
  command: ["approvals", "get"],
  // The request's ID is the word after the command: `nextly approvals get <id>`.
  positional: ["id"],
  aliases: [],
  summary: "Show one of your approval requests and where it stands",
  description:
    "Reads one approval request made through your command-line sign-in or its agent passes by its id: what it asks to run (each operation, its level, steps and summary), its state, its approval page and when it waits until, who decided it and, once it ran, how each operation ended. Never the inputs it holds. A request made through another sign-in reads as one that does not exist. Reads only; call it again to follow a request.",
  input: ONE_INPUT,
  output: APPROVAL_REQUEST_VIEW,
  level: "read",
  // What the run answered is in it, once it ran.
  showsSiteData: true,
  effects: READS,
  doors: ["site"],
  permission: OWN_APPROVAL_REQUESTS,
  dryRun: false,
  long: false,
  examples: [
    {
      summary: "Where a request stands",
      input: { id: "6f1d2c3b-4a5e-4f60-8b7a-9c0d1e2f3a4b" },
    },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  run: async (context, input) => approvalsOf(context).get(input.id),
  text: request => requestLines(request),
});

const approvalsRejectOperation = defineOperation({
  id: "approvals.reject",
  version: 1,
  command: ["approvals", "reject"],
  // The request's ID is the word after the command: `nextly approvals reject <id>`.
  positional: ["id"],
  aliases: [],
  summary: "Take back one of your approval requests that still waits",
  description:
    "Takes back an approval request made through your command-line sign-in or its agent passes that still waits for a person's approval, so it never runs; its approval page then says it was withdrawn. A request already approved, refused, run, withdrawn or expired is refused, naming its state, and nothing changes. It approves or refuses nothing for anyone: only the approval page decides a request. Answers the request as it stands.",
  input: ONE_INPUT,
  output: APPROVAL_REQUEST_VIEW,
  // Taking back one's own request grants nothing and changes nothing anyone else relies on.
  level: "draft",
  // The request and its summary are kept; what goes is the copy of the caller's own input it held.
  effects: READS,
  doors: ["site"],
  permission: OWN_APPROVAL_REQUESTS,
  dryRun: true,
  long: false,
  examples: [
    {
      summary: "Take a request back",
      input: { id: "6f1d2c3b-4a5e-4f60-8b7a-9c0d1e2f3a4b" },
    },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  plan: async (context, input) => {
    const request = await approvalsOf(context).get(input.id);
    return {
      steps: [
        `Withdraw approval request ${request.id} (${request.summary.title}), which is ${request.state}, so it never runs.`,
      ],
      triggers: [],
      target: { id: request.id, state: request.state },
      summary: {
        action: "Withdraw",
        count: 1,
        unit: { one: "approval request", other: "approval requests" },
      },
    };
  },
  run: async (context, input) => approvalsOf(context).withdraw(input.id),
  text: request => requestLines(request),
});

/** The operations on the caller's own approval requests. */
export const APPROVALS_OPERATIONS: readonly OperationDefinition[] = [
  approvalsListOperation,
  approvalsGetOperation,
  approvalsRejectOperation,
];
