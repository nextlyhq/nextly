/**
 * What the email screens say of the site's email rule: one sentence for each
 * environment whose rule sends otherwise than as addressed, none where email
 * is sent as addressed; and what a test said under that rule.
 */
import { describe, expect, it } from "vitest";

import type { EmailRule } from "@admin/services/emailProviderApi";

import { acceptedTest, emailRuleSentence, loggedTest } from "../setup-copy";

const LOCAL: EmailRule = { environment: "local", route: "log" };
const STAGING: EmailRule = {
  environment: "staging",
  route: "catch-all",
  address: "qa@harborcafe.com",
};
const STAGING_NO_INBOX: EmailRule = { environment: "staging", route: "log" };

describe("the email rule's sentence", () => {
  it.each([
    [LOCAL, "This is a local site: email is written to the log."],
    [STAGING, "This is a staging site: email goes to qa@harborcafe.com."],
    [
      STAGING_NO_INBOX,
      "This is a staging site: email is written to the log until a test inbox is set.",
    ],
  ] as const)("says %o as %j", (rule, sentence) => {
    expect(emailRuleSentence(rule)).toBe(sentence);
  });

  it.each([
    ["a production site", { environment: "production", route: "normal" }],
    ["no rule known", null],
    ["an older server", undefined],
  ] as const)("says nothing for %s", (_name, rule) => {
    expect(emailRuleSentence(rule)).toBeNull();
  });
});

describe("a test under the site's rule", () => {
  it("written to the log says so, and why", () => {
    expect(loggedTest(LOCAL)).toEqual({
      title: "The test email was written to the log, not sent.",
      check:
        "This is a local site: email is written to the log. Look in the terminal where the site runs, or in your host's log viewer.",
    });
  });

  it("accepted for the test inbox says where to look for it", () => {
    const accepted = acceptedTest("Resend", "qa@harborcafe.com", STAGING);
    expect(accepted.title).toBe("Resend accepted the test email.");
    expect(accepted.check).toBe(
      "This is a staging site: email goes to qa@harborcafe.com. Check that inbox for the test, which names you as who it was meant for; it can take a minute."
    );
  });

  it("through the Log provider on a production site reads as before", () => {
    expect(loggedTest().title).toBe("The test email was logged, not sent.");
    expect(acceptedTest("Resend", "me@example.com").check).toMatch(
      /^Check me@example.com;/
    );
  });
});
