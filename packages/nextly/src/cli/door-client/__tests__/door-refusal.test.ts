/**
 * A content save that a saved site refused reads as the same code as one refused on this machine:
 * told by the error's code and data, which is all a site sends. What it says is made safe to print,
 * and a refusal that something named would put right ends the run with exit code 2.
 *
 * @module cli/door-client/__tests__/door-refusal.test
 */
import { describe, expect, it } from "vitest";

import { documentProblemOf } from "../../render/json-document";
import { doorRefusal, siteRefusalExitCode } from "../site-run";

const SITE = { name: "live", url: "https://example.com" } as Parameters<
  typeof doorRefusal
>[0];

const answered = (
  status: number,
  error: { code: string; message: string; data?: unknown }
) => doorRefusal(SITE, { status, body: { error } });

describe("a content save a site refused", () => {
  it("names each wrong value by its place, for the terminal and for a program", () => {
    const error = answered(400, {
      code: "VALIDATION_ERROR",
      message: "Validation failed.",
      data: {
        errors: [
          {
            path: "fields.title",
            code: "TOO_LONG",
            message: "Must be at most \u001b[31m60 characters.",
          },
          {
            path: "fields.servings",
            code: "INVALID_TYPE",
            message: "This is text.",
            needs: "a number",
          },
        ],
      },
    });
    expect(error.code).toBe("CONTENT_INPUT_NOT_VALID");
    expect(error.why).toBe(
      "fields.title: Must be at most  [31m60 characters.\nfields.servings: This is text. Needs: a number."
    );
    expect(documentProblemOf(error).problems).toEqual([
      {
        path: "fields.title",
        code: "TOO_LONG",
        message: "Must be at most  [31m60 characters.",
      },
      {
        path: "fields.servings",
        code: "INVALID_TYPE",
        message: "This is text.",
        needs: "a number",
      },
    ]);
    // Wrong values are corrected, not allowed.
    expect(siteRefusalExitCode(error)).toBe(1);
  });

  it.each([
    ["an edit of a rich text", 'richText["seo.intro"].edits[0].find'],
    ["a row to remove", "removeRows[0]"],
  ])("knows %s by its place, where nothing else is wrong", (_, path) => {
    const error = answered(400, {
      code: "VALIDATION_ERROR",
      message: "Validation failed.",
      data: { errors: [{ path, code: "WRONG", message: "Line 3: no." }] },
    });
    expect(error.code).toBe("CONTENT_INPUT_NOT_VALID");
    expect(error.why).toBe(`${path}: Line 3: no.`);
    expect(siteRefusalExitCode(error)).toBe(1);
  });

  it.each([
    [
      "VALIDATION_ERROR",
      {
        errors: [
          { path: "fields.body", code: "TEXT_NOT_KEPT", message: "It's gone." },
        ],
      },
      "CONTENT_TEXT_NOT_KEPT",
    ],
    ["VERSION_REQUIRED", {}, "VERSION_REQUIRED"],
    ["STALE_VERSION", { currentVersion: "13" }, "STALE_VERSION"],
    ["CONFLICT", { draftRefusal: "open-in-admin" }, "CONTENT_OPEN_IN_ADMIN"],
    ["CONFLICT", { draftRefusal: "would-go-live" }, "CONTENT_WOULD_GO_LIVE"],
    ["FORBIDDEN", { draftRefusal: "not-allowed" }, "CONTENT_SAVE_NOT_ALLOWED"],
    [
      "FORBIDDEN",
      { draftRefusal: "for-a-person" },
      "CONTENT_FOR_GOOD_NEEDS_PERSON",
    ],
  ])("reads %s with %j as %s, and ends with 2", (code, data, expected) => {
    const error = answered(409, {
      code,
      message: "Nothing was saved.",
      data: { ...data, runRefused: true },
    });
    expect(error.code).toBe(expected);
    expect(siteRefusalExitCode(error)).toBe(2);
  });

  it.each([
    ["CONFLICT", {}],
    ["FORBIDDEN", { draftRefusal: "something-newer" }],
    [
      "VALIDATION_ERROR",
      {
        errors: [{ path: "fields[0].name", code: "TAKEN", message: "Taken." }],
      },
    ],
  ])(
    "leaves any other %s the site's own, with its code and words",
    (code, data) => {
      const error = answered(409, { code, message: "The site says no.", data });
      expect(error.code).toBe("SITE_CALL_FAILED");
      expect(error.what).toContain(`(${code}): The site says no.`);
    }
  );
});
