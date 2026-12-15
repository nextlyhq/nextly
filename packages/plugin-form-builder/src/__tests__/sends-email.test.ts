import { describe, expect, it } from "vitest";

import { formBuilder } from "../plugin";

/**
 * The plugin says it sends email, and why, so the dashboard's "Set up email"
 * step tells the site's owner their forms need it. It says so with its
 * notifications turned off too: a submission's Resend still sends one then.
 */
describe("whether the form plugin says it sends email", () => {
  it("says so, with why, while its notifications are on, as they are by default", () => {
    expect(formBuilder().plugin.sendsEmail).toEqual({
      reason: "your forms send email",
    });
    expect(
      formBuilder({ notifications: { enabled: true } }).plugin.sendsEmail
    ).toEqual({ reason: "your forms send email" });
  });

  it("still says so once its notifications are off, since Resend sends one then", () => {
    expect(
      formBuilder({ notifications: { enabled: false } }).plugin.sendsEmail
    ).toEqual({ reason: "your forms send email" });
  });
});
