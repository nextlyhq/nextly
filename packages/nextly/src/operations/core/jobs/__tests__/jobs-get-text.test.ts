/**
 * How `nextly jobs get` prints a queued job: as its lines when the answer carries every field
 * those lines read, and as JSON when `--fields` left any of them out.
 *
 * What separates a correct check from a plausible broken one: a check that asks for only some of
 * the fields the lines read (the kind, the task and the status, say) passes a projection the
 * lines then print with gaps, `Attempts: undefined` or `Last error: undefined`; and a projection
 * that left `kind` out, printed as a run (`Run … · unknown`) because it has an id and a state.
 */
import { describe, expect, it } from "vitest";

import { JOBS_OPERATIONS } from "..";
import type { QueuedJob } from "../queue";

const STYLE = { color: false, again: [] } as const;

/** `jobs get`'s text, as the command line prints it. */
function printed(job: Partial<QueuedJob>): readonly string[] {
  const get = JOBS_OPERATIONS.find(operation => operation.id === "jobs.get");
  const lines = get?.text?.(job, STYLE);
  if (lines === undefined) throw new Error("jobs.get prints no text");
  return lines;
}

const JOB: QueuedJob = {
  kind: "job",
  id: "job-1",
  task: "nextly:webhook-drain",
  state: "retrying",
  status: "retrying",
  attempts: 2,
  lastError: "the receiver answered 503",
  runAt: null,
  nextAttemptAt: "2026-12-24T10:00:00.000Z",
  sweep: false,
  cancelRequested: false,
  createdAt: "2026-12-24T09:00:00.000Z",
  updatedAt: "2026-12-24T09:30:00.000Z",
};

/** The fields the queued job's lines show. */
const SHOWN = [
  "id",
  "task",
  "status",
  "attempts",
  "nextAttemptAt",
  "cancelRequested",
  "lastError",
] as const;

function without(field: keyof QueuedJob): Partial<QueuedJob> {
  return Object.fromEntries(
    Object.entries(JOB).filter(([key]) => key !== field)
  ) as Partial<QueuedJob>;
}

describe("jobs get's text for a queued job", () => {
  it("prints a whole queued job as its lines", () => {
    expect(printed(JOB)).toEqual([
      "Job job-1 · nextly:webhook-drain · retrying",
      "  Attempts: 2, next at 2026-12-24T10:00:00.000Z",
      "  Last error: the receiver answered 503",
    ]);
  });

  it("prints a projection to the kind, id, task and status as JSON, with no gaps", () => {
    const projected: Partial<QueuedJob> = {
      kind: "job",
      id: "job-1",
      task: "nextly:webhook-drain",
      status: "retrying",
    };
    const lines = printed(projected);
    expect(lines).toEqual(JSON.stringify(projected, null, 2).split("\n"));
    expect(lines.join("\n")).not.toContain("undefined");
  });

  it("prints a projection without its kind as JSON, never as a run", () => {
    const projected: Partial<QueuedJob> = {
      id: "job-1",
      state: "retrying",
      task: "nextly:webhook-drain",
      status: "retrying",
    };
    expect(printed(projected)).toEqual(
      JSON.stringify(projected, null, 2).split("\n")
    );
  });

  it("still prints a run as a run's lines", () => {
    const get = JOBS_OPERATIONS.find(operation => operation.id === "jobs.get");
    const lines = get?.text?.(
      { kind: "run", id: "run-1", operation: "data.export", state: "running" },
      STYLE
    );
    expect(lines?.[0]).toBe("Run run-1 · data.export · running");
  });

  it.each(SHOWN)("prints the job as JSON when only %s is left out", field => {
    const projected = without(field);
    expect(printed(projected)).toEqual(
      JSON.stringify(projected, null, 2).split("\n")
    );
  });
});
