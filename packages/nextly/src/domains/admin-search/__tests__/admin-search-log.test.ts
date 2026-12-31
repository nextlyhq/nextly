/**
 * What the server's log is told when the admin search leaves a content type
 * out: the type's slug and the kind of failure, never the failure's message,
 * which can repeat the text searched for or an entry's title.
 *
 * Each failure here carries both in its message, so a log context that passed
 * any message along would show them.
 */
import { describe, expect, it } from "vitest";

import { skipLogContext } from "../admin-search";

/** What a person searched for, and a title the failure happened to name. */
const SEARCHED = "meadow";
const TITLE = "Meadow party at the old mill";

/** Whether `context`, as a log line would hold it, says the text or the title. */
function tells(context: object): boolean {
  const line = JSON.stringify(context).toLowerCase();
  return line.includes(SEARCHED) || line.includes(TITLE.toLowerCase());
}

describe("the log of a content type the admin search left out", () => {
  it("names a thrown error by its class, not by its message", () => {
    class ReadHookFailure extends Error {
      override name = "ReadHookFailure";
    }
    const context = skipLogContext(
      "events",
      new ReadHookFailure(`no read of "${TITLE}" for "${SEARCHED}"`)
    );

    expect(context).toEqual({ slug: "events", errorClass: "ReadHookFailure" });
    expect(tells(context)).toBe(false);
  });

  it("names a failed answer by its code, not by its message", () => {
    const context = skipLogContext("events", {
      success: false,
      code: "VALIDATION_ERROR",
      message: `title "${TITLE}" does not match "${SEARCHED}"`,
    });

    expect(context).toEqual({ slug: "events", errorClass: "VALIDATION_ERROR" });
    expect(tells(context)).toBe(false);
  });

  it("says only that it failed where the failure names no class or code", () => {
    const context = skipLogContext("events", {
      message: `"${SEARCHED}" in "${TITLE}"`,
    });

    expect(context).toEqual({ slug: "events", errorClass: "failed" });
    expect(tells(context)).toBe(false);
  });
});
