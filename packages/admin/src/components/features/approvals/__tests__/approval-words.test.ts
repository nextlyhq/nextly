/**
 * What the approval page says of a request in each state, from the request
 * as the server answers it: the heading, the result box's words, the line
 * added when a tap didn't count, and the past tense of an action.
 *
 * What separates these words from plausible broken ones: an agent named in
 * code rather than read from the request, a count written in the wrong form
 * ("1 posts"), a part-way run counted from the plan rather than from which
 * operations went on, and a tap that agreed reported as one that didn't.
 */
import { describe, expect, it } from "vitest";

import type { ApprovalPageView } from "@admin/services/approvalsApi";

import { request, UNIT } from "./approval-request.fixture";
import {
  blockedResult,
  boxOf,
  headingOf,
  isDimmed,
  pastOf,
  requestListOf,
  resultOf,
  tapNotUsed,
  type ApprovalTimes,
} from "../approval-words";

const TIMES: ApprovalTimes = {
  requested: "10:42",
  ends: "11:42",
  decided: "10:51",
  withdrawn: "10:47",
};

/** A plan of two operations of one kind, 18 and 22 submissions. */
function twoParts(more: Partial<ApprovalPageView> = {}): ApprovalPageView {
  const part = (count: number) => ({
    operation: "forms.purge",
    command: ["forms", "purge"],
    level: "critical",
    steps: null,
    summary: { action: "Delete", count, unit: UNIT },
  });
  return request({
    summary: {
      title: "Delete 40 form submissions",
      detail: null,
      counts: [{ action: "Delete", count: 40, unit: UNIT }],
      cannotBeUndone: true,
    },
    operations: [part(18), part(22)],
    decidedAt: "2026-12-21T10:51:00.000Z",
    decidedVia: "phone",
    ...more,
  });
}

describe("the request's heading", () => {
  it("names the agent from the request, and what it asks", () => {
    expect(headingOf(request())).toBe(
      "Build agent wants to permanently delete 40 form submissions"
    );
    expect(headingOf(request({ agent: "Deploy bot" }))).toBe(
      "Deploy bot wants to permanently delete 40 form submissions"
    );
  });

  it("names the person's own command line where no agent asked", () => {
    expect(headingOf(request({ agent: null }))).toBe(
      "Your command line wants to permanently delete 40 form submissions"
    );
  });
});

describe("an action in the past", () => {
  it.each([
    ["Delete", "deleted"],
    ["Permanently delete", "permanently deleted"],
    ["Publish", "published"],
    ["Move to trash", "moved to trash"],
    ["Copy", "copied"],
    ["Run", "run"],
    // The approvals' own withdraw operation names its action "Withdraw".
    ["Withdraw", "withdrawn"],
    ["Reset", "reset"],
    ["Stop", "stopped"],
    ["Submit", "submitted"],
  ])("%s → %s", (action, past) => {
    expect(pastOf(action)).toBe(past);
  });
});

describe("the result box", () => {
  it("offers no box while the request waits", () => {
    expect(resultOf(request(), TIMES)).toBeNull();
  });

  it("says it ran, what changed, and where and when it was approved", () => {
    const result = resultOf(
      request({
        state: "ran",
        decidedAt: "2026-12-21T10:51:00.000Z",
        decidedVia: "phone",
      }),
      TIMES
    );
    expect(result).toEqual({
      tone: "done",
      title: "Done",
      lines: [
        "40 form submissions were permanently deleted. Build agent has been told and can go on.",
        "Approved by you on phone at 10:51. It’s in the Activity log.",
      ],
    });
  });

  it("doesn't say done when the work was handed to a background job", () => {
    const result = resultOf(
      request({
        state: "ran",
        decidedAt: "2026-12-21T10:51:00.000Z",
        decidedVia: "phone",
        result: [{ operation: "forms.purge", status: "started", exitCode: 0 }],
      }),
      TIMES
    );
    expect(result).toEqual({
      tone: "running",
      title: "Handed to a background job",
      lines: [
        "The 40 form submissions are being permanently deleted now. It carries on in the background, and Build agent has been told.",
        "Approved by you on phone at 10:51. You can follow it in Jobs; how it ends is in the Activity log.",
      ],
    });
  });

  it("writes one change in the singular", () => {
    const one = { one: "post", other: "posts" };
    const result = resultOf(
      request({
        state: "ran",
        summary: {
          title: "Publish 1 post",
          detail: null,
          counts: [{ action: "Publish", count: 1, unit: one }],
          cannotBeUndone: false,
        },
        decidedVia: "browser",
        decidedAt: "2026-12-21T10:51:00.000Z",
      }),
      TIMES
    );
    expect(result?.lines[0]).toBe(
      "1 post was published. Build agent has been told and can go on."
    );
    expect(result?.lines[1]).toBe(
      "Approved by you in browser at 10:51. It’s in the Activity log."
    );
  });

  it("says it is running, with no count, and that the page can be closed", () => {
    const result = resultOf(
      request({
        state: "approved",
        running: true,
        decidedAt: "2026-12-21T10:51:00.000Z",
        decidedVia: "phone",
      }),
      TIMES
    );
    expect(result).toEqual({
      tone: "running",
      title: "Running",
      lines: [
        "You approved this on phone at 10:51. The 40 form submissions are being permanently deleted now.",
        "You can close this page. It carries on, and Build agent will be told when it’s done.",
      ],
    });
  });

  it("says an approval whose run never started changed nothing, and can be started", () => {
    const result = resultOf(
      request({
        state: "approved",
        running: false,
        decidedAt: "2026-12-21T10:51:00.000Z",
        decidedVia: "phone",
      }),
      TIMES
    );
    expect(result).toEqual({
      tone: "warning",
      title: "It hasn’t started",
      lines: [
        "You approved this on phone at 10:51, but it hasn’t started, so nothing was changed yet.",
        "Start it now to run it. Build agent is still waiting.",
      ],
    });
  });

  it("says nothing was changed when it was not allowed", () => {
    expect(resultOf(request({ state: "refused" }), TIMES)).toEqual({
      tone: "refused",
      title: "Not allowed",
      lines: ["Nothing was changed. Build agent has been told."],
    });
  });

  it("counts a part-way run from the operations that went on, and marks the rest unchanged", () => {
    const result = resultOf(
      twoParts({
        state: "failed",
        errorCode: "DATABASE_UNAVAILABLE",
        result: [
          { operation: "forms.purge", status: "done", exitCode: 0 },
          {
            operation: "forms.purge",
            status: "failed",
            exitCode: 1,
            error: {
              code: "DATABASE_UNAVAILABLE",
              message: "The site lost its connection to the database.",
            },
          },
        ],
      }),
      TIMES
    );
    expect(result).toEqual({
      tone: "warning",
      title: "It stopped part-way",
      lines: [
        "18 of 40 form submissions were deleted, then it stopped: the site lost its connection to the database. The other 22 weren’t changed. Build agent has been told.",
        "Approved by you on phone at 10:51. What ran is in the Activity log. If you still want the rest deleted, ask Build agent again.",
      ],
    });
  });

  it("says it didn't run when nothing went on, and why", () => {
    const result = resultOf(
      twoParts({
        state: "failed",
        errorCode: "APPROVAL_CALLER_REVOKED",
        result: [],
      }),
      TIMES
    );
    expect(result?.title).toBe("It didn’t run");
    expect(result?.lines[0]).toBe(
      "It didn’t run: the sign-in it ran as was revoked. Nothing was changed. Build agent has been told."
    );
  });

  it("says the agent took a withdrawn request back, and when", () => {
    expect(resultOf(request({ state: "withdrawn" }), TIMES)).toEqual({
      tone: "withdrawn",
      title: "Build agent took this request back",
      lines: [
        "It withdrew the request at 10:47, before you answered. Nothing was changed. You don’t need to do anything.",
      ],
    });
  });

  it("words a request taken back from the person's own command line apart", () => {
    expect(
      resultOf(request({ state: "withdrawn", agent: null }), TIMES)
    ).toEqual({
      tone: "withdrawn",
      title: "This request was taken back",
      lines: [
        "It was withdrawn from Sara’s MacBook Pro at 10:47, before you answered. Nothing was changed. You don’t need to do anything.",
      ],
    });
  });

  it("says a request that ran out of time has ended", () => {
    expect(resultOf(request({ state: "expired" }), TIMES)).toEqual({
      tone: "expired",
      title: "This request has ended",
      lines: [
        "Requests last one hour. Nothing was changed. If you still want this, ask Build agent again.",
      ],
    });
  });

  it("says what changed for a request out of date", () => {
    const result = resultOf(
      request({
        state: "out of date",
        result: [
          {
            operation: "forms.purge",
            status: "refused",
            exitCode: 1,
            error: {
              code: "OPERATION_PLAN_CHANGED",
              message: "43 submissions match now, not 40.",
            },
          },
        ],
      }),
      TIMES
    );
    expect(result?.title).toBe("This request is out of date");
    expect(result?.lines).toEqual([
      "Something changed since Build agent asked: 43 submissions match now, not 40. Nothing was changed. Ask Build agent to make a new request.",
    ]);
  });
});

describe("a request out of date after part of it ran", () => {
  // The run stopped at an operation whose target changed: the one before it
  // ran, and the stopped one's own earlier writes stay too.
  const stopped = twoParts({
    state: "out of date",
    errorCode: "OPERATION_STOPPED_AT_CHANGED_TARGET",
    result: [
      { operation: "forms.purge", status: "done", exitCode: 0 },
      {
        operation: "forms.purge",
        status: "refused",
        exitCode: 1,
        error: {
          code: "OPERATION_STOPPED_AT_CHANGED_TARGET",
          message: "3 of the submissions changed after it was asked.",
        },
      },
    ],
  });

  it("says what ran before it stopped stays, rather than that nothing changed", () => {
    expect(resultOf(stopped, TIMES)).toEqual({
      tone: "warning",
      title: "It stopped where something had changed",
      lines: [
        // A request of more than one step says each was planned before the first ran.
        "Something changed since Build agent asked: 3 of the submissions changed after it was asked. It stopped there, and what ran before that stays. Every step was planned against the site as it was before the first one ran, so a step that changes what a later one works on stops it at that later step. Build agent has been told.",
        "Approved by you on phone at 10:51. What ran is in the Activity log. If you still want the rest, ask Build agent to make a new request.",
      ],
    });
  });

  it("lists which ran, the stopped one as part-way, and isn't quietened", () => {
    expect(requestListOf(stopped)).toEqual({
      kind: "ran",
      rows: [
        { label: "Delete 18 form submissions", ran: true, mark: "Deleted" },
        {
          label: "Delete 22 form submissions",
          ran: true,
          mark: "Stopped part-way",
        },
      ],
    });
    expect(isDimmed(stopped)).toBe(false);
  });

  it("stays quietened, with no list, when nothing ran before it changed", () => {
    const untouched = twoParts({
      state: "out of date",
      result: [
        {
          operation: "forms.purge",
          status: "refused",
          exitCode: 1,
          error: { code: "OPERATION_PLAN_CHANGED", message: "It changed." },
        },
      ],
    });
    expect(requestListOf(untouched)).toBeNull();
    expect(isDimmed(untouched)).toBe(true);
  });
});

describe("a run the site stopped in the middle of", () => {
  // Settled after a restart: the operation that was running has no saved
  // result, so whether it wrote anything isn't known.
  it("doesn't say nothing changed when it stopped during the first operation", () => {
    const interrupted = twoParts({
      state: "failed",
      errorCode: "APPROVAL_RUN_INTERRUPTED",
      result: [],
    });
    expect(resultOf(interrupted, TIMES)).toEqual({
      tone: "warning",
      title: "The site stopped before it finished",
      lines: [
        "It stopped while it was running, so some of it may have been done. Build agent has been told.",
        "Approved by you on phone at 10:51. Check the Activity log before you ask again: what ran is recorded there.",
      ],
    });
  });

  it("counts what is known to have run, and doesn't vouch for the rest", () => {
    const interrupted = twoParts({
      state: "failed",
      errorCode: "APPROVAL_RUN_INTERRUPTED",
      result: [{ operation: "forms.purge", status: "done", exitCode: 0 }],
    });
    expect(resultOf(interrupted, TIMES)).toEqual({
      tone: "warning",
      title: "The site stopped before it finished",
      lines: [
        "18 of 40 form submissions were deleted, then the site stopped before it finished. The other 22 may or may not have been changed. Build agent has been told.",
        "Approved by you on phone at 10:51. Check the Activity log before you ask again: what ran is recorded there.",
      ],
    });
    expect(requestListOf(interrupted)).toEqual({
      kind: "ran",
      rows: [
        { label: "Delete 18 form submissions", ran: true, mark: "Deleted" },
        { label: "Delete 22 form submissions", ran: false, mark: "Not known" },
      ],
    });
  });
});

describe("an approval that hasn't started and can't be started now", () => {
  it("says why, without offering to say no or naming an end", () => {
    const stalled = request({
      state: "approved",
      running: false,
      decidedAt: "2026-12-21T10:51:00.000Z",
      decidedVia: "phone",
    });
    expect(
      boxOf(stalled, { reason: "permission" }, TIMES, "Harbor Café")
    ).toEqual({
      tone: "warning",
      title: "You can’t start this now",
      lines: [
        "Your permissions changed after Build agent asked. You can no longer permanently delete form submissions. Nothing was changed.",
        "It can’t be started until that changes. If this looks wrong, ask an owner of Harbor Café.",
      ],
    });
    expect(
      boxOf(stalled, { reason: "ai-access-off" }, TIMES, "Harbor Café")
    ).toEqual({
      tone: "warning",
      title: "AI access is Off on this site",
      lines: [
        "An owner turned it Off after Build agent asked, so agents’ requests can’t be started now. Nothing was changed.",
        "It can’t be started until that changes. An owner can turn AI access back on in Settings › AI › Access.",
      ],
    });
  });
});

describe("an approval the server can't take now", () => {
  it("says the person's permissions changed, what they can no longer do, and who to ask", () => {
    expect(
      blockedResult(request(), { reason: "permission" }, TIMES, "Harbor Café")
    ).toEqual({
      tone: "warning",
      title: "You can’t approve this now",
      lines: [
        "Your permissions changed after Build agent asked. You can no longer permanently delete form submissions. Nothing was changed.",
        "You can still say no. Otherwise it ends at 11:42. If this looks wrong, ask an owner of Harbor Café.",
      ],
    });
  });

  it("says AI access was turned Off, and where it is turned back on", () => {
    const result = blockedResult(
      request(),
      { reason: "ai-access-off" },
      TIMES,
      "Harbor Café"
    );
    expect(result.title).toBe("AI access is Off on this site");
    expect(result.lines[1]).toBe(
      "You can still say no. Otherwise it ends at 11:42. An owner can turn AI access back on in Settings › AI › Access."
    );
  });

  it("says AI is off where the site is deployed, apart from Off", () => {
    const result = blockedResult(
      request(),
      { reason: "ai-access-locked" },
      TIMES,
      "Harbor Café"
    );
    expect(result.title).toBe("AI access is off where this site is deployed");
    expect(result.lines).toEqual([
      "So agents’ requests can’t be approved. Nothing was changed. Only the site’s deploy settings can change this.",
      "You can still say no. Otherwise it ends at 11:42.",
    ]);
  });

  it("shows any other refusal's own words as they are", () => {
    const result = blockedResult(
      request(),
      { reason: "other", message: "The site said no." },
      TIMES,
      "Harbor Café"
    );
    expect(result.lines[0]).toBe("The site said no.");
  });
});

describe("a tap that didn't count", () => {
  const decided = {
    decidedAt: "2026-12-21T10:50:00.000Z",
    decidedVia: "browser",
  };
  const at1050 = { ...TIMES, decided: "10:50" };

  it("says an Approve wasn't used after a no from another device", () => {
    expect(
      tapNotUsed("approve", request({ state: "refused", ...decided }), at1050)
    ).toBe(
      "Your Approve wasn’t used. You had already said no in browser at 10:50."
    );
  });

  it("says a Don't allow wasn't used after an approval", () => {
    expect(
      tapNotUsed("refuse", request({ state: "ran", ...decided }), at1050)
    ).toBe(
      "Your Don’t allow wasn’t used. You had already approved this in browser at 10:50."
    );
  });

  it("adds nothing when the tap agreed with the answer already given", () => {
    expect(
      tapNotUsed("approve", request({ state: "ran", ...decided }), at1050)
    ).toBeNull();
    expect(
      tapNotUsed("refuse", request({ state: "refused", ...decided }), at1050)
    ).toBeNull();
  });
});

/**
 * A key's hand-over the site lost: the run stopped after the key may have been made. What
 * separates these words from plausible broken ones: they are said only for a request whose
 * operation hands a key over (the same stop of any other request keeps its own words), and they
 * point at the key to revoke rather than saying nothing was changed.
 */
describe("a lost hand-over", () => {
  const interrupted = {
    state: "failed",
    decidedAt: "2026-12-21T10:51:00.000Z",
    decidedVia: "browser",
    result: [],
    errorCode: "APPROVAL_RUN_INTERRUPTED",
  } as const;

  it("says the key may have been made and to check API keys and revoke it", () => {
    const view = request({
      ...interrupted,
      operations: [
        {
          operation: "api-keys.request",
          command: ["api-keys", "request"],
          level: "critical",
          steps: null,
          summary: null,
          handsOver: true,
        },
      ],
    });
    expect(resultOf(view, TIMES)).toEqual({
      tone: "warning",
      title: "The key may have been made",
      lines: [
        "The site stopped before it could show you the key. The key may have been made: check API keys and revoke it.",
        "Approved by you in browser at 10:51. If you still want a key, ask Build agent again.",
      ],
    });
  });

  it("says the same where the key was made and a failure after it ended the run with another code", () => {
    // The item's run is saved as done, so the key was made; the request then
    // failed (its save after the run, say) under a code of its own.
    const view = request({
      ...interrupted,
      errorCode: "DATABASE_BUSY",
      result: [{ operation: "api-keys.request", status: "done", exitCode: 0 }],
      operations: [
        {
          operation: "api-keys.request",
          command: ["api-keys", "request"],
          level: "critical",
          steps: null,
          summary: null,
          handsOver: true,
        },
      ],
    });
    const words = resultOf(view, TIMES);
    expect(words?.title).toBe("The key may have been made");
    expect(words?.lines[0]).toContain("check API keys and revoke it");
  });

  it("keeps a request that hands nothing over to its own words (control)", () => {
    const words = resultOf(request(interrupted), TIMES);
    expect(words?.title).toBe("The site stopped before it finished");
    expect(words?.lines.join(" ")).not.toContain("API keys");
  });
});
