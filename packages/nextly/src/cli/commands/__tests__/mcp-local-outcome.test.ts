/**
 * What a run on this machine becomes for the agent that asked: its result, or the refusal that
 * ends it. A run that did not go ahead ends with an error of Nextly's own whatever it carries,
 * since the adapter reads its code and status to say what to do next: an outcome with no error, or
 * with one that is not Nextly's, is core's internal error under every status, never a thrown
 * `undefined`.
 */
import { describe, expect, it } from "vitest";

import { NextlyError } from "../../../errors/nextly-error";
import type { OperationRunStatus } from "../../../operations/run/request";
import { CliError } from "../../errors/cli-error";
import { outcomeForAgent } from "../mcp-local";

/** What `outcomeForAgent` throws for a run that ended so. */
function thrownFor(status: OperationRunStatus, ending: { error?: unknown }) {
  try {
    outcomeForAgent({ status, exitCode: 1, result: null, ...ending });
  } catch (error) {
    return error;
  }
  throw new Error("nothing was thrown");
}

const NOT_RUN = ["refused", "invalid", "failed"] as const;

describe("a run that did not go ahead, for the agent", () => {
  it.each(
    NOT_RUN.flatMap(status => [
      [status, "no error", {}],
      [status, "an error that is not Nextly's", { error: new Error("other") }],
    ]) as [OperationRunStatus, string, { error?: unknown }][]
  )("is core's internal error when %s with %s", (status, _with, ending) => {
    const error = thrownFor(status, ending);
    expect(NextlyError.is(error)).toBe(true);
    expect(error).toMatchObject({
      code: "INTERNAL_ERROR",
      statusCode: 500,
      logContext: { reason: "mcp-run-ended-without-error", status },
    });
  });

  it("keeps the run path's own error, a refusal with the status its advice follows", () => {
    const own = new CliError("INPUT_REFUSED", {
      what: "No such name.",
      why: "It is not there.",
      next: "Check it.",
    });
    for (const status of ["refused", "invalid"] as const) {
      expect(thrownFor(status, { error: own })).toMatchObject({
        code: "INPUT_REFUSED",
        statusCode: 400,
        publicMessage: "No such name.",
      });
    }
    // The control: a failure is handed on as it is.
    expect(thrownFor("failed", { error: own })).toBe(own);
  });
});
