/**
 * What a failed save or publish says in the editor's notice.
 */
import { describe, expect, it } from "vitest";

import { SERVER_UNREACHED } from "@admin/lib/api/no-answer";

import { submitFailed } from "../submit-outcome";

const said = (error: unknown): string => {
  const outcome = submitFailed(error);
  if (outcome.ok) throw new Error("a failure answered as stored");
  return outcome.message;
};

describe("what a failed save or publish says", () => {
  it.each([
    ["Chrome", "Failed to fetch"],
    ["Firefox", "NetworkError when attempting to fetch resource."],
    ["Safari", "Load failed"],
  ])("says the server couldn't be reached, for %s's words", (_, message) => {
    expect(said(new TypeError(message))).toBe(SERVER_UNREACHED);
    expect(SERVER_UNREACHED).toBe(
      "The server couldn't be reached. Check your connection, then try again."
    );
  });

  it("keeps the server's own reason", () => {
    expect(
      said(
        Object.assign(new Error("Title is required."), {
          status: 400,
          code: "VALIDATION_ERROR",
        })
      )
    ).toBe("Title is required.");
  });

  it.each([
    "fetch is not a function",
    "Cannot read properties of undefined (reading 'fetch')",
    "x is not a function",
  ])("is no network failure for a mistake in code: %s", message => {
    expect(said(new TypeError(message))).toBe(message);
  });
});
