/**
 * An error no CLI code describes, as a command ends with it: its Why says what the operator must
 * change, in the text shape and in `--json` alike, and never prints a credential.
 *
 * A configuration error's public message is only "Server configuration error.", so a command
 * stopped by one (a hook boot refused over a Next.js outside its range) said nothing of what to
 * install. Its `logMessage` says it, and the CLI's reader is the operator.
 */
import { homedir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { NextlyError } from "../../../errors/nextly-error";
import { documentProblemOf } from "../../render/json-document";
import { toCliError } from "../from-thrown";

const NEXT_OUT_OF_RANGE =
  "nextly cannot start: this app installs next@16.4.6 (supported: ^16.5.1). Install versions inside those ranges.";

describe("an unexpected error's Why", () => {
  it("says a configuration error's log message, in the text shape and in --json", () => {
    const error = NextlyError.configuration({ logMessage: NEXT_OUT_OF_RANGE });
    expect(toCliError(error).why).toBe(NEXT_OUT_OF_RANGE);
    expect(documentProblemOf(error).cause).toBe(NEXT_OUT_OF_RANGE);
  });

  it("prints no password from a cause, in the text shape or in --json", () => {
    const error = NextlyError.internal({
      cause: new Error(
        "connect ECONNREFUSED postgres://site:hunter2@db.internal:5432/site"
      ),
    });
    expect(toCliError(error).why).not.toContain("hunter2");
    expect(documentProblemOf(error).cause).not.toContain("hunter2");
    expect(toCliError(error).why).toContain(
      "postgres://[redacted]@db.internal"
    );
  });

  it("prints no secret value written in a log message", () => {
    const error = NextlyError.configuration({
      logMessage: "NEXTLY_SECRET=abc123def is shorter than 32 characters",
    });
    expect(toCliError(error).why).toBe(
      "NEXTLY_SECRET=[redacted] is shorter than 32 characters"
    );
    expect(documentProblemOf(error).cause).not.toContain("abc123def");
  });

  it("shortens a path under the home folder to ~", () => {
    const error = NextlyError.configuration({
      logMessage: `no nextly.config.ts in ${join(homedir(), "sites", "demo")}`,
    });
    expect(toCliError(error).why).toBe(
      `no nextly.config.ts in ${join("~", "sites", "demo")}`
    );
  });

  it("keeps the public message of a code written for its reader", () => {
    const error = NextlyError.conflict({
      reason: "state",
      message: "Another migrate holds the lock.",
      logContext: { reason: "an-unmapped-conflict" },
    });
    expect(toCliError(error).why).toBe("Another migrate holds the lock.");
  });
});
