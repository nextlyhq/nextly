// @vitest-environment jsdom

/**
 * What the site refuses about an app added by hand is said beside the field it
 * is about, and what is about neither field over the form.
 */
import { describe, expect, it } from "vitest";

import { NOT_ADDED } from "../status/words";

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
      name: "The name is empty.",
      redirectUris: "List from 1 to 10.",
    });
  });

  it("names the address it is about where there are several", () => {
    const error = refusal(400, "Validation failed.", [
      { path: "redirectUris[1]", message: "Use https." },
    ]);
    const good = "https://a.example/back";
    expect(refusalsOf(error, [good, "http://b.example"])).toEqual({
      redirectUris: "http://b.example: Use https.",
    });
    expect(
      refusalsOf(
        refusal(400, "Validation failed.", [
          { path: "redirectUris.0", message: "Too long." },
        ]),
        [good]
      )
    ).toEqual({ redirectUris: "Too long." });
  });

  it("is over the form for a name another app has, and for no answer at all", () => {
    expect(refusalsOf(refusal(409, "The name is taken."), [])).toEqual({
      form: "The name is taken.",
    });
    expect(refusalsOf("offline", [])).toEqual({ form: NOT_ADDED });
  });

  it("is over the form for a problem that names neither field", () => {
    const error = refusal(400, "Validation failed.", [
      { path: "", message: "The body must be JSON." },
    ]);
    expect(refusalsOf(error, [])).toEqual({ form: "The body must be JSON." });
  });
});
