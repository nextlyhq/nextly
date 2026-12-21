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

import type { AuthContext } from "../../../auth/middleware";
import { ApprovalRequests } from "../../../domains/agent-access/approvals/approval-requests";
import type { ApprovedRunDeps } from "../../../domains/agent-access/approvals/run-approved";
import type { AIAccessLock } from "../../../domains/command-door/ai-access-level";
import type {
  ApprovalItem,
  ApprovalRequestRow,
} from "../../../domains/agent-access/approvals/types";
import { writeOperation } from "../../../operations/__tests__/fixtures";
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
    door: "command",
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
 * The page's handlers, with Ada holding `held` permissions, AI access at
 * `level`, and the lock holding it Off where `lockedBy` names one.
 */
function handlers(
  options: {
    held?: readonly string[];
    level?: "full" | "off";
    lockedBy?: AIAccessLock;
  } = {}
) {
  const held = options.held ?? ["update-posts"];
  const run: ApprovedRunDeps = {
    requests,
    credentials: { find: unreachable, standingOf: unreachable },
    operations: () => assembleOperationList({ core: [star] }),
    callerFor: unreachable,
    now: () => NOW,
  };
  return createApprovalPageHandlers({
    authenticate: () => Promise.resolve(ada),
    load: () =>
      Promise.resolve({
        runs: () => Promise.resolve(run),
        holds: () => permission => Promise.resolve(held.includes(permission)),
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
