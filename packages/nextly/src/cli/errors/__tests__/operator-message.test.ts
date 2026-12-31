/**
 * What a terminal says a failure was: the words written for the person running the command,
 * with credentials and the home folder taken out.
 *
 * A `NextlyError`'s `message` is its public message, and two codes keep that deliberately
 * generic ("Server configuration error.", "An unexpected error occurred."): the words that say
 * what to change are in its `logMessage`. A command's operator is the person who reads those, so
 * they are what a terminal prints, with the deepest cause after them. That text can quote a
 * driver's message or a path, so it is redacted the way a log line is before it is printed.
 */
import { describe, expect, it } from "vitest";

import { NextlyError } from "../../../errors/nextly-error";
import { operatorMessage } from "../messages";

const HOME = "/Users/ada";

describe("operatorMessage", () => {
  it("says a configuration error's log message, not its generic public one", () => {
    const error = NextlyError.configuration({
      logMessage:
        "nextly cannot start: this app installs next@16.4.6 (supported: ^16.5.1). Install versions inside those ranges.",
    });
    expect(error.message).toBe("Server configuration error.");
    expect(operatorMessage(error, { home: HOME })).toBe(
      "nextly cannot start: this app installs next@16.4.6 (supported: ^16.5.1). Install versions inside those ranges."
    );
  });

  it("says an internal error's log message, with its deepest cause", () => {
    const error = NextlyError.internal({
      cause: new Error("no such table: dc_pages"),
    });
    expect(
      operatorMessage(
        new NextlyError({
          code: "INTERNAL_ERROR",
          publicMessage: "An unexpected error occurred.",
          logMessage: "the usage index could not be filled",
          cause: error,
        }),
        { home: HOME }
      )
    ).toBe("the usage index could not be filled: no such table: dc_pages");
  });

  it("keeps the public message of every other code, which is written for its reader", () => {
    const error = NextlyError.conflict({
      reason: "state",
      message: "Another migrate holds the lock.",
      logContext: { reason: "migrate-lock-held" },
    });
    expect(operatorMessage(error, { home: HOME })).toBe(
      "Another migrate holds the lock."
    );
  });

  it("keeps a plain error's own message", () => {
    expect(
      operatorMessage(new Error("the index is unreachable"), { home: HOME })
    ).toBe("the index is unreachable");
  });

  it("takes the password out of a database address in the cause", () => {
    const error = NextlyError.configuration({
      logMessage: "the database could not be reached",
      cause: new Error(
        "connect ECONNREFUSED postgres://site:hunter2@db.internal:5432/site"
      ),
    });
    const said = operatorMessage(error, { home: HOME });
    expect(said).toBe(
      "the database could not be reached: connect ECONNREFUSED postgres://[redacted]@db.internal:5432/site"
    );
    expect(said).not.toContain("hunter2");
  });

  it("takes the value out of an environment-style secret in the log message", () => {
    const error = NextlyError.configuration({
      logMessage:
        "the storage plugin refused its settings: NEXTLY_STORAGE_SECRET=not-a-real-value is not a key it accepts",
    });
    const said = operatorMessage(error, { home: HOME });
    expect(said).not.toContain("not-a-real-value");
    expect(said).toContain("NEXTLY_STORAGE_SECRET=[redacted]");
  });

  it("shortens a path under the home folder to ~", () => {
    const error = NextlyError.configuration({
      logMessage:
        "nextly's own package.json was not found above /Users/ada/sites/demo/node_modules/nextly/dist",
    });
    const said = operatorMessage(error, { home: HOME });
    expect(said).toBe(
      "nextly's own package.json was not found above ~/sites/demo/node_modules/nextly/dist"
    );
    expect(said).not.toContain("/Users/ada");
  });

  it("does not shorten a folder that only starts with the home folder's name", () => {
    expect(
      operatorMessage(new Error("read /Users/adam/site failed"), {
        home: HOME,
      })
    ).toBe("read /Users/adam/site failed");
  });
});
