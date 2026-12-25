/**
 * What a refused save of one page is told as: a page saved since it was read
 * is named and asks to be read again, and any other refusal keeps its own
 * words, since reading the page again would not help.
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import { refusalAbout } from "../route";

const told = (error: unknown): string =>
  (refusalAbout(error, "Home") as NextlyError).publicMessage;

describe("refusalAbout", () => {
  it("names the page where it was saved since it was read", () => {
    expect(told(NextlyError.conflict({ reason: "version" }))).toContain(
      "“Home” was saved by someone else"
    );
  });

  it("passes on a refusal for the state the page is in, as it is", () => {
    const refused = NextlyError.conflict({
      reason: "state",
      message: "Publish the change instead.",
    });
    expect(refusalAbout(refused, "Home")).toBe(refused);
  });
});
