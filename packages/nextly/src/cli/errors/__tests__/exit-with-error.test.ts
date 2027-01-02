/**
 * `exitWithError` prints the error shape and then ends the process with the status a command
 * gives, 1 unless it names its own: the one place a command ends on a failure.
 */
import { DrizzleQueryError } from "drizzle-orm/errors";
import { afterEach, describe, expect, it, vi } from "vitest";

import { databaseSettingsDisagree } from "../areas/database";
import { endingStatusOf, exitWithError, exitWithJsonError } from "../report";
import { recordRunRefusal, startRunWithoutRefusal } from "../run-refusal";

/** What `process.exit` was called with, and the order the print and the exit came in. */
function capture() {
  const events: string[] = [];
  vi.spyOn(process.stderr, "write").mockImplementation(() => {
    events.push("print");
    return true;
  });
  vi.spyOn(console, "error").mockImplementation(() => {
    events.push("print");
  });
  const exit = vi.spyOn(process, "exit").mockImplementation((code => {
    events.push(`exit ${String(code)}`);
    throw new Error("exited");
  }) as typeof process.exit);
  return { events, exit };
}

const logger = { getOptions: () => ({ verbose: false, noColor: true }) };

afterEach(() => {
  vi.restoreAllMocks();
  startRunWithoutRefusal();
});

describe("exitWithError", () => {
  it("exits with the status a command gives for its error", () => {
    const { exit } = capture();
    expect(() => exitWithError(logger, new Error("edited"), 2)).toThrow(
      "exited"
    );
    expect(exit).toHaveBeenCalledWith(2);
  });

  it("exits 1 when the command gives none", () => {
    const { exit } = capture();
    expect(() => exitWithError(logger, new Error("failed"))).toThrow("exited");
    expect(exit).toHaveBeenCalledWith(1);
  });

  it("prints the error shape before it exits", () => {
    const { events } = capture();
    expect(() => exitWithError(logger, new Error("failed"), 2)).toThrow(
      "exited"
    );
    expect(events.indexOf("print")).toBeGreaterThanOrEqual(0);
    expect(events.indexOf("print")).toBeLessThan(events.indexOf("exit 2"));
  });
});

describe("exitWithJsonError", () => {
  it("prints a failed statement in its document without the values it was sent with", () => {
    const { exit } = capture();
    const print = vi.spyOn(console, "log").mockImplementation(() => {});
    const failed = new DrizzleQueryError(
      "select body from notes where id = ?",
      ["words of a note"]
    );
    expect(() =>
      exitWithJsonError({ error: { code: "X", message: failed.message } })
    ).toThrow("exited");
    expect(JSON.parse(String(print.mock.calls[0]?.[0]))).toEqual({
      error: {
        code: "X",
        message: "Failed query: select body from notes where id = ?",
      },
    });
    expect(exit).toHaveBeenCalledWith(1);
  });
});

/**
 * A run whose error a command it reused printed already ends, without printing it again, with
 * the status `exitWithError` would have ended it with.
 */
describe("endingStatusOf", () => {
  it("is the status a command gives when the run met no refusal", () => {
    expect(endingStatusOf(new Error("printed by the step"), 1)).toBe(1);
    expect(endingStatusOf(new Error("printed by the step"), 2)).toBe(2);
  });

  it("is the run's refusal status when the run met its refusal", () => {
    // As a reused command meets database settings that name two databases: it prints the
    // refusal and exits, and the refusal is the run's, so the run ends with 2, not the 1 the
    // command gave its own error.
    const refusal = databaseSettingsDisagree({
      stated: "sqlite",
      addressed: "postgresql",
    });
    recordRunRefusal(refusal);
    expect(endingStatusOf(refusal, 1)).toBe(2);
  });
});
