/**
 * The approval page's decision route over a stand-in request store, for what
 * the dialect suite (`approval-decision.integration.test.ts`) can't stage
 * without a race: an approval whose run found no request to take up is
 * answered as the request now reads, not as the decision left it; and each
 * approval the page can't take now carries why, beside its own words, so the
 * page can say what changed: a permission no longer held, AI access Off, or
 * AI turned off where the site is deployed. A refusal still goes through.
 *
 * What separates a correct route from a plausible broken one: answering with
 * the row the decision returned (the answer would say approved after the
 * request ran), or a refusal that carries the generic forbidden words and no
 * reason (the page could not tell the three apart).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { AuthContext } from "../../../auth/middleware";
import { ApprovalRequests } from "../../../domains/agent-access/approvals/approval-requests";
import type { ApprovedRunDeps } from "../../../domains/agent-access/approvals/run-approved";
import type { AIAccessLock } from "../../../domains/command-door/ai-access-level";
import type {
  ApprovalItem,
  ApprovalRequestRow,
} from "../../../domains/agent-access/approvals/types";
import { JOBS_OPERATIONS } from "../../../operations/core/jobs";
import {
  readOperation,
  writeOperation,
} from "../../../operations/__tests__/fixtures";
import { assembleOperationList } from "../../../operations/list";
import { createApprovalPageHandlers } from "../page-routes";

const SITE = "http://localhost";
const ID = "0b6f3c1e-2d4a-4f5b-9c8d-7e6f5a4b3c2d";
const NOW = Date.parse("2026-12-21T10:42:00.000Z");

/** The operation a request holds, needing `update-posts`. */
const star = writeOperation({
  id: "posts.star",
  command: ["posts", "star"],
  level: "critical",
  permission: { kind: "permission", name: "update-posts" },
});

const item: ApprovalItem = {
  operation: star.id,
  command: star.command,
  input: { id: "1" },
  planId: "plan-1",
  fingerprint: "fingerprint-1",
  level: "critical",
  cannotBeUndone: false,
  group: null,
  steps: ['Star "Hello"'],
  summary: { action: "Star", count: 1, unit: { one: "post", other: "posts" } },
};

/** A request of Ada's in `state`, as stored. */
function row(
  state: ApprovalRequestRow["state"],
  more: Partial<ApprovalRequestRow> = {}
): ApprovalRequestRow {
  return {
    id: ID,
    state,
    personId: "ada",
    callerKind: "agent-pass",
    credentialId: "pass-1",
    credentialFamilyId: "sign-in-1",
    agentName: "Build agent",
    door: "site",
    machine: "Ada's laptop",
    environment: "production",
    items: [item],
    summary: {
      title: "Star 1 post",
      detail: null,
      counts: [{ action: "Star", count: 1, unit: item.summary?.unit ?? null }],
      cannotBeUndone: false,
    },
    dedupeKey: null,
    runId: null,
    createdAt: NOW,
    endsAt: NOW + 60 * 60 * 1000,
    decidedAt: null,
    decidedBy: null,
    decidedVia: null,
    decidedDevice: null,
    decidedPlace: null,
    passAtApproval: null,
    result: null,
    errorCode: null,
    ranAt: null,
    inputsClearedAt: null,
    updatedAt: NOW,
    ...more,
  };
}

/** An agent's key request, needing `create-api-keys`. */
const keyRequest = writeOperation({
  id: "keys.ask",
  command: ["keys", "ask"],
  level: "critical",
  doors: ["site"],
  permission: { kind: "permission", name: "create-api-keys" },
  pageOnly: true,
  handsOver: true,
});

/** Schema upkeep, which no site door runs. */
const upkeep = writeOperation({
  id: "migrate",
  command: ["migrate"],
  doors: ["local", "deploy"],
  permission: {
    kind: "maintenance",
    reason: "Brings the schema up to the code.",
  },
});

/** Project work, which no site door runs. */
const projectWork = writeOperation({
  id: "types.generate",
  command: ["types", "generate"],
  level: "draft",
  doors: ["local"],
  dryRun: false,
  permission: { kind: "project", reason: "Writes the generated types file." },
});

/** A plugin's read of its own data, on the site's door. */
const ownData = readOperation({
  id: "seo.report",
  command: ["seo", "report"],
  doors: ["site"],
  source: { kind: "plugin", name: "@nextlyhq/plugin-seo" },
  permission: {
    kind: "own-data",
    reason: "Reads only the SEO plugin's own scores.",
  },
});

/** A publish of an entry of the collection or Single its input names, spelled in any case. */
const publishNamed = writeOperation({
  id: "content.publish",
  command: ["content", "publish"],
  level: "critical",
  input: z
    .object({
      collection: z
        .string()
        .transform(slug => slug.toLowerCase())
        .optional(),
      single: z.string().optional(),
    })
    .strict(),
  examples: [{ summary: "A post", input: { collection: "posts" } }],
  permission: {
    kind: "entity",
    action: "publish",
    reason: "Needs the permission on the collection or Single it names.",
  },
});

/** A read of review state, judged by the service as whoever asks. */
const reviewRead = readOperation({
  id: "workflows.peek",
  command: ["workflows", "peek"],
  permission: {
    kind: "review-state",
    reason: "The workflow service decides what the caller may see.",
  },
});

/** Core's operations of the kinds the approver tests below hold a request to. */
const KIND_OPERATIONS = [
  keyRequest,
  upkeep,
  projectWork,
  publishNamed,
  reviewRead,
];

/** A store no test reaches: every read and write is answered by a spy. */
function unreachable(): Promise<never> {
  return Promise.reject(new Error("the store is not reached in these tests"));
}

const requests = new ApprovalRequests({
  db: {
    insert: unreachable,
    select: unreachable,
    count: unreachable,
    updateCount: unreachable,
  },
  notices: () => ({ record: unreachable, remove: unreachable }),
  credentials: { find: unreachable, standingOf: unreachable },
  now: () => NOW,
});

const ada: AuthContext = {
  userId: "ada",
  userName: "Ada Lovelace",
  permissions: [],
  roles: [],
  authMethod: "session",
};

/**
 * The page's handlers, with Ada holding `held` permissions (or any there could be), AI access at
 * `level`, and the lock holding it Off where `lockedBy` names one.
 */
function handlers(
  options: {
    held?: readonly string[] | "everything";
    level?: "full" | "off";
    lockedBy?: AIAccessLock;
  } = {}
) {
  const held = options.held ?? ["update-posts"];
  const run: ApprovedRunDeps = {
    requests,
    credentials: { find: unreachable, standingOf: unreachable },
    operations: () =>
      assembleOperationList({
        core: [star, ...KIND_OPERATIONS, ...JOBS_OPERATIONS],
        plugins: [
          {
            name: "@nextlyhq/plugin-seo",
            operations: [ownData],
            owns: { collections: [], permissions: [] },
          },
        ],
      }),
    callerFor: unreachable,
    now: () => NOW,
  };
  return createApprovalPageHandlers({
    authenticate: () => Promise.resolve(ada),
    load: () =>
      Promise.resolve({
        runs: () => Promise.resolve(run),
        // Judged as the site's door judges a run: Ada's rule on `own` answers a
        // write with a filter, which the permission alone does not show.
        mayPerform: () => (action, slug) =>
          Promise.resolve(
            slug !== "own" &&
              (held === "everything" || held.includes(`${action}-${slug}`))
          ),
        holds: () => permission =>
          Promise.resolve(held === "everything" || held.includes(permission)),
        aiAccess: async () =>
          options.lockedBy === undefined
            ? { level: options.level ?? "full", lockedBy: null }
            : { level: "off", lockedBy: options.lockedBy },
        placeSources: { vercel: false, cloudflare: false },
      }),
  });
}

/** Ada's decision from the site's own page, and its answer read. */
async function decide(
  page: ReturnType<typeof handlers>,
  approve: boolean
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await page.decideApproval(
    new Request(`${SITE}/api/approvals/${ID}/decision`, {
      method: "POST",
      headers: {
        cookie: "nextly_session=stand-in",
        origin: SITE,
        "content-type": "application/json",
      },
      body: JSON.stringify({ approve }),
    }),
    ID
  );
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("an approval whose run found nothing to take up", () => {
  it("is answered as the request now reads, not as the decision left it", async () => {
    vi.spyOn(requests, "peek").mockResolvedValue(row("waiting"));
    vi.spyOn(requests, "decide").mockResolvedValue({
      decided: true,
      request: row("approved", { decidedBy: "ada", decidedAt: NOW }),
    });
    // The run's own read finds nothing; the read after it finds the request
    // another runner has since run.
    const ran = row("ran", { decidedBy: "ada", decidedAt: NOW, ranAt: NOW });
    const get = vi
      .spyOn(requests, "get")
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(ran);

    const answer = await decide(handlers(), true);

    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({
      message: "Approved. It ran.",
      item: { id: ID, state: "ran", running: false },
    });
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("is answered as the decision left it when the request reads as nothing at all", async () => {
    vi.spyOn(requests, "peek").mockResolvedValue(row("waiting"));
    vi.spyOn(requests, "decide").mockResolvedValue({
      decided: true,
      request: row("approved", { decidedBy: "ada", decidedAt: NOW }),
    });
    vi.spyOn(requests, "get").mockResolvedValue(null);

    const answer = await decide(handlers(), true);

    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ item: { id: ID, state: "approved" } });
  });

  it("is answered as the request now reads when the person approves a run left behind again", async () => {
    vi.spyOn(requests, "peek").mockResolvedValue(row("waiting"));
    // Approved before, by Ada, and never run: this decision changes nothing.
    vi.spyOn(requests, "decide").mockResolvedValue({
      decided: false,
      request: row("approved", { decidedBy: "ada", decidedAt: NOW }),
    });
    vi.spyOn(requests, "get")
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(
        row("ran", { decidedBy: "ada", decidedAt: NOW, ranAt: NOW })
      );

    const answer = await decide(handlers(), true);

    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ item: { id: ID, state: "ran" } });
  });
});

describe("an approval the page can't take now", () => {
  /** Nothing is decided: the refusal comes before the compare-and-set. */
  function waiting() {
    vi.spyOn(requests, "peek").mockResolvedValue(row("waiting"));
    return vi.spyOn(requests, "decide").mockResolvedValue({
      decided: true,
      request: row("refused", { decidedBy: "ada", decidedAt: NOW }),
    });
  }

  it("says the person no longer holds what the request needs, and why, and still takes a refusal", async () => {
    const decided = waiting();
    const page = handlers({ held: [] });

    const refused = await decide(page, true);
    expect(refused.status).toBe(403);
    expect(refused.body.error).toMatchObject({
      code: "FORBIDDEN",
      message:
        "You no longer have permission for what this request asks, so it can't be approved. You can still refuse it.",
      data: { approvalBlocked: "permission" },
    });
    expect(decided).not.toHaveBeenCalled();

    expect((await decide(page, false)).status).toBe(200);
    expect(decided).toHaveBeenCalledTimes(1);
  });

  it("says AI access is Off, apart from a lock", async () => {
    const decided = waiting();

    const refused = await decide(handlers({ level: "off" }), true);
    expect(refused.status).toBe(403);
    expect(refused.body.error).toMatchObject({
      code: "RUN_REFUSED_AI_ACCESS_OFF",
      message:
        "This request can't be approved while AI access is Off, so nothing was changed. You can still refuse it.",
      data: { approvalBlocked: "ai-access-off" },
    });
    expect(decided).not.toHaveBeenCalled();
  });

  it("says AI is turned off where the site is deployed, apart from Off", async () => {
    const decided = waiting();
    const page = handlers({ lockedBy: 'ai: "off"' });

    const refused = await decide(page, true);
    expect(refused.status).toBe(403);
    expect(refused.body.error).toMatchObject({
      code: "RUN_REFUSED_AI_ACCESS_OFF",
      message:
        "This request can't be approved while AI is turned off where the site is deployed, so nothing was changed. You can still refuse it.",
      data: { approvalBlocked: "ai-access-locked" },
    });
    expect(decided).not.toHaveBeenCalled();
    expect((await decide(page, false)).status).toBe(200);
  });
});

/**
 * The approver holds what the run will do, for every permission kind, whatever identity the run
 * itself acts as. What separates a correct check from a plausible broken one: one asked only of
 * the `permission` kind lets an approver approve a background run they may not follow, or work
 * no site door runs, and a check made after the decision would have decided it. Each refusal is
 * a 403 carrying `approvalBlocked: "permission"`, with nothing decided; an approval that passes
 * reaches the decision, which here answers 409 (decided already) so nothing runs either.
 */
describe("an approval of a run that asks more than the approver holds", () => {
  /** Ada's waiting request holding one item of `operation`, decided already if it gets that far. */
  function holding(operation: string) {
    const held = row("waiting", {
      items: [{ ...item, operation, command: operation.split(".") }],
    });
    vi.spyOn(requests, "peek").mockResolvedValue(held);
    return vi.spyOn(requests, "decide").mockResolvedValue({
      decided: false,
      request: row("refused", { decidedBy: "ada", decidedAt: NOW }),
    });
  }

  it.each([
    ["a key request, without the permission to make keys", keyRequest.id, []],
    [
      "a background run's steering, without the permission to follow every run",
      "jobs.cancel",
      ["update-posts"],
    ],
    [
      "schema upkeep, which no site door runs, whatever is held",
      upkeep.id,
      ["create-api-keys", "manage-background-jobs"],
    ],
    [
      "project work, which no site door runs, whatever is held",
      projectWork.id,
      ["create-api-keys", "manage-background-jobs"],
    ],
  ] satisfies [string, string, string[]][])(
    "is refused for %s, before anything is decided",
    async (_case, operation, held) => {
      const decided = holding(operation);

      const refused = await decide(handlers({ held }), true);

      expect(refused.status).toBe(403);
      expect(refused.body.error).toMatchObject({
        data: { approvalBlocked: "permission" },
      });
      expect(decided).not.toHaveBeenCalled();
    }
  );

  it.each([
    [
      "a key request, with the permission to make keys",
      keyRequest.id,
      ["create-api-keys"],
    ],
    [
      "a background run's steering, with the permission to follow every run",
      "jobs.cancel",
      ["manage-background-jobs"],
    ],
    [
      "a plugin's read of its own data, by the person it acts for",
      ownData.id,
      [],
    ],
    ["a read of review state, by the person it acts for", reviewRead.id, []],
  ] satisfies [string, string, string[]][])(
    "reaches the decision for %s (control)",
    async (_case, operation, held) => {
      const decided = holding(operation);

      const answer = await decide(handlers({ held }), true);

      expect(answer.status).toBe(409);
      expect(decided).toHaveBeenCalledTimes(1);
    }
  );
});

/**
 * An operation judged on the collection or Single its input names: the approver holds the
 * permission on what the item's own input names. What separates a correct check from a plausible
 * broken one: one that reads the declaration alone has no name to ask about; one that judges the
 * first item lets the second through; and one that reads the input unparsed asks about another
 * name than the run will.
 */
describe("an approval of a run judged on the collection or Single it names", () => {
  /** Ada's waiting request with an item for each of `inputs`, decided already if it gets that far. */
  function holding(...inputs: ApprovalItem["input"][]) {
    vi.spyOn(requests, "peek").mockResolvedValue(
      row("waiting", {
        items: inputs.map(input => ({
          ...item,
          operation: publishNamed.id,
          command: publishNamed.command,
          input,
        })),
      })
    );
    return vi.spyOn(requests, "decide").mockResolvedValue({
      decided: false,
      request: row("refused", { decidedBy: "ada", decidedAt: NOW }),
    });
  }

  it.each<[string, ApprovalItem["input"][], string[] | "everything"]>([
    [
      "who holds it on another collection",
      [{ collection: "pages" }],
      ["publish-posts"],
    ],
    [
      "who holds another action on it",
      [{ collection: "posts" }],
      ["read-posts", "update-posts"],
    ],
    [
      "who holds it for the first item alone",
      [{ collection: "posts" }, { single: "site-settings" }],
      ["publish-posts"],
    ],
    [
      "who holds it on a collection whose rule refuses the run",
      [{ collection: "own" }],
      ["publish-own"],
    ],
    ["of an item that names neither", [{}], "everything"],
    [
      "of an item that names both",
      [{ collection: "posts", single: "site-settings" }],
      "everything",
    ],
    ["of an item that names no slug", [{ single: "-posts" }], "everything"],
    [
      "of an item its operation can't read",
      [{ collection: ["posts"] }],
      "everything",
    ],
    ["of an item with no input", [null], "everything"],
  ])("is refused to a person %s", async (_case, inputs, held) => {
    const decided = holding(...inputs);

    const refused = await decide(handlers({ held }), true);

    expect(refused.status).toBe(403);
    expect(refused.body.error).toMatchObject({
      data: { approvalBlocked: "permission" },
    });
    expect(decided).not.toHaveBeenCalled();
  });

  it.each<[string, ApprovalItem["input"][], string[]]>([
    ["a collection", [{ collection: "posts" }], ["publish-posts"]],
    ["a Single", [{ single: "site-settings" }], ["publish-site-settings"]],
    [
      "a collection as the operation reads its input",
      [{ collection: "POSTS" }],
      ["publish-posts"],
    ],
    [
      "each of two",
      [{ collection: "posts" }, { single: "site-settings" }],
      ["publish-posts", "publish-site-settings"],
    ],
  ])(
    "reaches the decision for the holder of the permission on %s (control)",
    async (_case, inputs, held) => {
      const decided = holding(...inputs);

      const answer = await decide(handlers({ held }), true);

      expect(answer.status).toBe(409);
      expect(decided).toHaveBeenCalledTimes(1);
    }
  );
});

/**
 * Approving a request that has ended, its input cleared: told by its state, whatever its operation
 * asks of the approver, and before anything is decided. A check that reads the cleared input finds
 * no name in it and would say the person lost a permission they hold.
 */
describe("an approval of a request that has ended", () => {
  const ended = (
    operation: string,
    input: ApprovalItem["input"],
    state: "ran" | "failed" = "ran"
  ) =>
    row(state, {
      items: [
        {
          ...item,
          operation,
          command: operation.split("."),
          input,
          steps: null,
        },
      ],
      decidedBy: "ada",
      decidedAt: NOW,
      ranAt: NOW,
      inputsClearedAt: NOW,
    });

  it.each([publishNamed.id, star.id])(
    "answers that %s ran, and decides nothing",
    async operation => {
      vi.spyOn(requests, "peek").mockResolvedValue(ended(operation, null));
      const decided = vi.spyOn(requests, "decide");

      const answer = await decide(handlers({ held: "everything" }), true);

      expect(answer.status).toBe(409);
      expect(answer.body.error).toMatchObject({
        code: "CONFLICT",
        message:
          "This approval request has already run, so it can't be approved.",
      });
      expect(decided).not.toHaveBeenCalled();
    }
  );

  it("answers that one failed", async () => {
    vi.spyOn(requests, "peek").mockResolvedValue(
      ended(publishNamed.id, null, "failed")
    );

    const answer = await decide(handlers({ held: "everything" }), true);

    expect(answer.status).toBe(409);
    expect(answer.body.error).toMatchObject({
      message: "This approval request has failed, so it can't be approved.",
    });
  });
});

/**
 * Approving a request its caller withdrew: the decision's compare-and-set finds it withdrawn, so
 * the route answers 409 naming its state, and nothing is claimed or run.
 */
describe("an approval of a withdrawn request", () => {
  it("answers 409, naming that it was withdrawn, and runs nothing", async () => {
    const withdrawn = row("withdrawn");
    vi.spyOn(requests, "peek").mockResolvedValue(row("waiting"));
    const decided = vi
      .spyOn(requests, "decide")
      .mockResolvedValue({ decided: false, request: withdrawn });
    const claim = vi.spyOn(requests, "claim").mockResolvedValue(false);
    const get = vi.spyOn(requests, "get").mockResolvedValue(withdrawn);

    const answer = await decide(handlers(), true);

    expect(answer.status).toBe(409);
    expect(answer.body.error).toMatchObject({
      code: "CONFLICT",
      message: "This approval request is withdrawn, so it can't be approved.",
    });
    expect(decided).toHaveBeenCalledTimes(1);
    expect(claim).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  });
});
