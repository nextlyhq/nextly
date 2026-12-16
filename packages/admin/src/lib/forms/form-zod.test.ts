import * as mini from "zod/mini";
import { describe, expect, it } from "vitest";

import { emailCheck, z } from "./form-zod";

/**
 * The zod the form screens validate with. `zod/mini` loads no locale, so these
 * hold the two things the module adds: English messages for a check that
 * states none, and an email check that judges addresses exactly as `z.email()`
 * does while reporting the form's own message.
 */

describe("form zod", () => {
  // Without the English locale this reads "Invalid input".
  it("words a check that states no message in English", () => {
    const result = z.string().check(z.maxLength(3)).safeParse("abcd");

    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe(
      "Too big: expected string to have <=3 characters"
    );
  });
});

describe("emailCheck", () => {
  const message = "Please enter a valid email address";
  const field = z.string().check(emailCheck(message));
  const zodEmail = mini.string().check(mini.email());

  // Each would be judged differently by a looser or stricter pattern than
  // zod's: a plus tag, a dotted local part, a subdomain, no top-level domain,
  // a doubled dot, a space, a one-letter top-level domain, a missing local
  // part and a trailing dot.
  const addresses = [
    "ada@example.com",
    "ada+news@example.co.uk",
    "ada.lovelace@mail.example.org",
    "ada@example",
    "ada..lovelace@example.com",
    "ada lovelace@example.com",
    "ada@example.c",
    "@example.com",
    "ada@example.com.",
  ];

  it.each(addresses)("judges %s as z.email() does", address => {
    expect(field.safeParse(address).success).toBe(
      zodEmail.safeParse(address).success
    );
  });

  it("passes a valid address", () => {
    expect(field.safeParse("ada@example.com").success).toBe(true);
  });

  it("refuses an invalid address with the form's own message", () => {
    const result = field.safeParse("ada@example");

    expect(result.success).toBe(false);
    expect(result.error?.issues.map(issue => issue.message)).toEqual([message]);
  });
});
