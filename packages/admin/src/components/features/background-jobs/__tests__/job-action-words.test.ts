/**
 * What a job row offers and says around Retry and Cancel.
 *
 * The properties that separate a correct row from a plausible broken one:
 * Retry only on a failed job and Cancel only on one that hasn't finished,
 * nothing on a sweep or on a running job whose cancel is already asked; the
 * one line Cancel asks differs by status; the line under the job names who
 * last acted, as the job recorded it, and tells a requested cancel from a
 * done one; and a refusal is told from its reason code, not the server's
 * words, so two refusals with the same message still read differently.
 *
 * @module components/features/background-jobs/__tests__/job-action-words.test
 */
import { describe, expect, it } from "vitest";

import type { ApiError } from "@admin/lib/api/parseApiError";
import type {
  JobActionRefusalReason,
  JobListItem,
  JobPersonAction,
} from "@admin/types/jobs";

import {
  actorName,
  cancelLine,
  jobActionLabel,
  jobActionOutcome,
  jobActionRefusal,
  jobActionsOffered,
  jobMenuLabel,
  jobRowNote,
} from "../job-action-words";

const NOW = new Date("2026-12-07T12:00:00.000Z");

function job(overrides: Partial<JobListItem> = {}): JobListItem {
  return {
    id: "j1",
    slug: "email:send",
    state: "failed",
    status: "failed",
    attemptCount: 5,
    lastError: "SMTP 550",
    runAt: null,
    nextAttemptAt: null,
    sweep: false,
    cancelRequestedAt: null,
    personActions: [],
    stuckSince: null,
    createdAt: "2026-12-07T11:00:00.000Z",
    updatedAt: "2026-12-07T11:35:00.000Z",
    ...overrides,
  };
}

const ADA: JobPersonAction["by"] = {
  type: "user",
  id: "u1",
  name: "Ada Lovelace",
};

function acted(
  action: JobPersonAction["action"],
  at: string,
  by: JobPersonAction["by"] = ADA
): JobPersonAction {
  return { action, at, by };
}

/** A refusal as the fetcher throws it, with the server's same words each time. */
function refusal(reason: string, code = "CONFLICT"): ApiError {
  const error = new Error("This job can't be changed.") as ApiError;
  error.status = 409;
  error.code = code;
  error.data = { reason };
  return error;
}

describe("which actions a row offers", () => {
  it.each([
    ["failed", ["retry", "cancel"]],
    ["stuck", ["retry", "cancel"]],
    ["waiting", ["cancel"]],
    ["retrying", ["cancel"]],
    ["running", ["cancel"]],
    ["succeeded", []],
    ["cancelled", []],
  ])("a %s job offers %j", (status, offered) => {
    expect(jobActionsOffered(job({ status }))).toEqual(offered);
  });

  it("offers nothing on a sweep that isn't Stuck, whatever its status", () => {
    for (const status of ["failed", "waiting", "running"]) {
      expect(jobActionsOffered(job({ status, sweep: true }))).toEqual([]);
    }
  });

  it("offers a Stuck sweep Retry now alone, never Discard", () => {
    // Discarded, the next pass would only queue the sweep again: the one
    // useful thing to do to a Stuck sweep is to try it now.
    expect(jobActionsOffered(job({ status: "stuck", sweep: true }))).toEqual([
      "retry",
    ]);
  });

  it("names each action for the job it is offered on", () => {
    expect(jobActionLabel("retry", job())).toBe("Retry");
    expect(jobActionLabel("retry", job({ status: "stuck" }))).toBe("Retry now");
    expect(jobActionLabel("cancel", job())).toBe("Discard");
    expect(jobActionLabel("cancel", job({ status: "stuck" }))).toBe("Discard");
    expect(jobActionLabel("cancel", job({ status: "waiting" }))).toBe("Cancel");
  });

  it("offers nothing on a running job whose cancel is already requested", () => {
    expect(
      jobActionsOffered(
        job({
          status: "running",
          cancelRequestedAt: "2026-12-07T11:59:00.000Z",
        })
      )
    ).toEqual([]);
  });

  it("names the menu for its job, its status and its last activity", () => {
    expect(jobMenuLabel(job(), NOW)).toBe(
      "Actions for email:send, failed, last activity 25 minutes ago"
    );
  });
});

describe("the one line Cancel asks with", () => {
  it("says what Cancel does for each status", () => {
    expect(cancelLine(job({ status: "waiting", attemptCount: 0 }), NOW)).toBe(
      "email:send hasn’t started yet. Cancelled, it never runs."
    );
    expect(
      cancelLine(
        job({
          status: "retrying",
          attemptCount: 1,
          nextAttemptAt: "2026-12-07T12:03:00.000Z",
        }),
        NOW
      )
    ).toBe(
      "email:send failed once and is due to try again in 3 minutes. Cancelled, it isn’t tried again."
    );
    expect(cancelLine(job({ status: "running" }), NOW)).toBe(
      "email:send is running now. That attempt finishes; if it fails, it isn’t tried again."
    );
    expect(cancelLine(job(), NOW)).toBe(
      "It won’t run again, and its alert closes. It stays in the list until finished jobs are cleaned up, after 7 days unless this installation keeps them for a different time."
    );
    expect(cancelLine(job({ status: "stuck" }), NOW)).toBe(
      "email:send keeps failing and is tried on a slow schedule. Discarded, it won’t run again and its alert closes. It stays in the list until finished jobs are cleaned up, after 7 days unless this installation keeps them for a different time."
    );
  });

  it("counts a retrying job's failed attempts, and says now once it is due", () => {
    expect(
      cancelLine(
        job({
          status: "retrying",
          attemptCount: 2,
          nextAttemptAt: "2026-12-07T11:58:00.000Z",
        }),
        NOW
      )
    ).toBe(
      "email:send failed 2 times and is due to try again now. Cancelled, it isn’t tried again."
    );
  });

  it("has no line for a finished job", () => {
    expect(cancelLine(job({ status: "succeeded" }), NOW)).toBeNull();
    expect(cancelLine(job({ status: "cancelled" }), NOW)).toBeNull();
  });
});

describe("the line under the job", () => {
  it("says a Stuck job keeps failing, a sweep's included, and leaves when to the Due column", () => {
    // When it is tried next is the row's Due (its column, or the line under
    // the name where the table has none): said again here, it read twice.
    expect(
      jobRowNote(
        job({
          status: "stuck",
          sweep: true,
          stuckSince: "2026-12-07T09:00:00.000Z",
          nextAttemptAt: "2026-12-07T12:40:00.000Z",
        }),
        NOW
      )
    ).toBe("Keeps failing");
    expect(jobRowNote(job({ status: "stuck", nextAttemptAt: null }), NOW)).toBe(
      "Keeps failing"
    );
  });

  it("says who retried it and when", () => {
    const row = job({
      status: "waiting",
      personActions: [acted("retry", "2026-12-07T11:59:50.000Z")],
    });
    expect(jobRowNote(row, NOW)).toBe("Retried by Ada Lovelace · just now");
  });

  it("says just now for an action recorded after the screen's clock last moved", () => {
    // The screen's clock moves on the poll's cadence, so an action taken
    // since then carries a later time than the one the row is drawn at.
    const row = job({
      status: "waiting",
      updatedAt: "2026-12-07T12:00:08.000Z",
      personActions: [acted("retry", "2026-12-07T12:00:08.000Z")],
    });
    expect(jobRowNote(row, NOW)).toBe("Retried by Ada Lovelace · just now");
    expect(jobMenuLabel(row, NOW)).toBe(
      "Actions for email:send, waiting, last activity just now"
    );
  });

  it("says who cancelled it, from the latest action", () => {
    const row = job({
      status: "cancelled",
      personActions: [
        acted("retry", "2026-12-07T09:00:00.000Z"),
        acted("cancel", "2026-12-07T11:00:00.000Z", {
          type: "user",
          id: "u2",
          name: "Omar Haddad",
        }),
      ],
    });
    expect(jobRowNote(row, NOW)).toBe("Cancelled by Omar Haddad · 1 hour ago");
  });

  it("says a running job's cancel is requested, with no further attempts", () => {
    const row = job({
      status: "running",
      cancelRequestedAt: "2026-12-07T11:59:50.000Z",
      personActions: [acted("cancel", "2026-12-07T11:59:50.000Z")],
    });
    expect(jobRowNote(row, NOW)).toBe(
      "Cancel requested by Ada Lovelace · just now · no further attempts"
    );
  });

  it("tells a cancel asked of an attempt that then succeeded as asked, not done", () => {
    const row = job({
      status: "succeeded",
      personActions: [acted("cancel", "2026-12-07T11:40:00.000Z")],
    });
    expect(jobRowNote(row, NOW)).toBe(
      "Cancel requested by Ada Lovelace · 20 minutes ago"
    );
  });

  it("says a sweep runs by itself, and says nothing of a job nobody acted on", () => {
    expect(jobRowNote(job({ sweep: true, status: "succeeded" }), NOW)).toBe(
      "Runs automatically, every round"
    );
    expect(jobRowNote(job(), NOW)).toBeNull();
  });

  it("says you for the signed-in person's own action, matched by stored id", () => {
    const row = job({
      status: "waiting",
      personActions: [acted("retry", "2026-12-07T11:59:50.000Z")],
    });
    expect(jobRowNote(row, NOW, "u1")).toBe("Retried by you · just now");
    // Another person reading the same row sees the name.
    expect(jobRowNote(row, NOW, "u2")).toBe(
      "Retried by Ada Lovelace · just now"
    );
    expect(jobRowNote(row, NOW, null)).toBe(
      "Retried by Ada Lovelace · just now"
    );
  });

  it("never calls a key, a deleted person or nobody you", () => {
    expect(
      actorName({ type: "apiKey", id: "u1", name: "Deploy bot" }, "u1")
    ).toBe("API key “Deploy bot”");
    expect(
      actorName({ type: "user", id: null, name: null, erased: true }, null)
    ).toBe("a deleted user");
    expect(actorName(null, "u1")).toBe("the site’s own code");
  });

  it("names whoever acted as the job recorded them", () => {
    expect(actorName(null)).toBe("the site’s own code");
    expect(actorName({ type: "apiKey", id: "k1", name: "Deploy bot" })).toBe(
      "API key “Deploy bot”"
    );
    expect(actorName({ type: "apiKey", id: null, name: null })).toBe(
      "an API key"
    );
    expect(
      actorName({ type: "user", id: null, name: null, erased: true })
    ).toBe("a deleted user");
  });
});

describe("what an outcome tells the person", () => {
  it("tells a retry, a done cancel and a requested cancel apart", () => {
    expect(jobActionOutcome("retry", job({ status: "waiting" })).title).toBe(
      "Job queued again"
    );
    expect(jobActionOutcome("cancel", job({ status: "cancelled" })).title).toBe(
      "Job cancelled"
    );
    expect(
      jobActionOutcome(
        "cancel",
        job({ status: "running", cancelRequestedAt: NOW.toISOString() })
      ).title
    ).toBe("Cancel requested");
  });

  it("tells each refusal by its reason, though the server's words are the same", () => {
    const reasons: JobActionRefusalReason[] = [
      "sweep",
      "running",
      "not-failed",
      "run-as-inactive",
      "run-as-missing",
      "finished",
      "not-cancellable",
      "superseded",
      "changed",
    ];
    const told = reasons.map(
      reason => jobActionRefusal("retry", refusal(reason)).description
    );
    expect(new Set(told).size).toBe(reasons.length);
    expect(told).not.toContain("This job can't be changed.");
    expect(jobActionRefusal("retry", refusal("run-as-inactive"))).toEqual({
      title: "Can’t retry this job",
      description:
        "It runs as a person whose account is deactivated, so it would only fail again. Reactivate that account, or cancel the job.",
    });
    expect(jobActionRefusal("cancel", refusal("finished"))).toEqual({
      title: "Can’t cancel this job",
      description: "It has already finished.",
    });
  });

  it("falls back to the server's words for a reason this build doesn't know", () => {
    expect(
      jobActionRefusal("cancel", refusal("something-new")).description
    ).toBe("This job can't be changed.");
  });

  it("says a job that is gone was pruned, and claims nothing after a lost answer", () => {
    expect(
      jobActionRefusal("retry", refusal("", "NOT_FOUND")).description
    ).toBe(
      "It’s no longer in the list. Finished and cancelled jobs are pruned."
    );
    expect(
      jobActionRefusal("cancel", new TypeError("Failed to fetch")).description
    ).toBe(
      "The server’s answer didn’t arrive, so it may have been done. The list now shows the job as it is."
    );
  });
});
