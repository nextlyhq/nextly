// @vitest-environment jsdom

/**
 * What the site refuses about an app added by hand is said beside the field it
 * is about, and what is about neither field over the form.
 */
import { describe, expect, it } from "vitest";

import {
  MAX_BY_HAND_NAME_LENGTH,
  MAX_REDIRECT_URI_LENGTH,
  MAX_REDIRECT_URIS,
} from "../../oauth/limits";
import {
  ABOUT_NAME,
  ABOUT_RETURN_ADDRESSES,
  ADD_UNANSWERED,
} from "../status/words";

import { refusalsOf } from "./refusals";

/** A refusal as the admin's requests reject with it. */
const refusal = (
  status: number,
  message: string,
  errors?: readonly { path: string; message: string }[]
): Error =>
  Object.assign(new Error(message), {
    status,
    code: "REFUSED",
    ...(errors === undefined ? {} : { data: { errors } }),
  });

describe("where a refusal is said", () => {
  it("is beside each field that is wrong", () => {
    const error = refusal(400, "Validation failed.", [
      { path: "name", message: "The name is empty." },
      { path: "redirectUris", message: "List from 1 to 10." },
    ]);
    expect(refusalsOf(error, [])).toEqual({
      name: ["The name is empty."],
      redirectUris: ["List from 1 to 10."],
    });
  });

  it("names the line of each address it is about, where there are several", () => {
    const error = refusal(400, "Validation failed.", [
      { path: "redirectUris[0]", message: "Too long." },
      { path: "redirectUris[1]", message: "Use https." },
    ]);
    // The second was typed under a blank line.
    expect(refusalsOf(error, [1, 3])).toEqual({
      redirectUris: ["Line 1: Too long.", "Line 3: Use https."],
    });
  });

  it("names no line for an address that is the only one", () => {
    const error = refusal(400, "Validation failed.", [
      { path: "redirectUris.0", message: "Too long." },
    ]);
    expect(refusalsOf(error, [2])).toEqual({ redirectUris: ["Too long."] });
  });

  it("is over the form for a name another app has", () => {
    expect(refusalsOf(refusal(409, "The name is taken."), [1])).toEqual({
      form: "The name is taken.",
    });
  });

  it("is over the form for a problem that names neither field", () => {
    const error = refusal(400, "Validation failed.", [
      { path: "", message: "The body must be JSON." },
    ]);
    expect(refusalsOf(error, [1])).toEqual({ form: "The body must be JSON." });
  });

  it("is that no answer came, where the browser gave up on it", () => {
    expect(refusalsOf(new TypeError("Failed to fetch"), [1])).toEqual({
      form: ADD_UNANSWERED,
    });
  });
});

it("the fields say the limits the site holds them to", () => {
  expect(ABOUT_NAME).toContain(`${MAX_BY_HAND_NAME_LENGTH} characters`);
  expect(ABOUT_RETURN_ADDRESSES).toContain(`${MAX_REDIRECT_URIS} at most`);
  expect(ABOUT_RETURN_ADDRESSES).toContain(
    `${MAX_REDIRECT_URI_LENGTH} characters`
  );
});
