import { describe, expect, it } from "vitest";

import { formBuilder } from "../plugin";

/**
 * The plugin says it sends email, and why, so the dashboard's "Set up email"
 * step tells the site's owner their forms need it; and says nothing once its
 * notifications are turned off, when it sends none.
 */
describe("whether the form plugin says it sends email", () => {
  it("says so, with why, while its notifications are on, as they are by default", () => {
    expect(formBuilder().plugin.sendsEmail).toEqual({
      reason: "form notifications need it",
    });
    expect(
      formBuilder({ notifications: { enabled: true } }).plugin.sendsEmail
    ).toEqual({ reason: "form notifications need it" });
  });

  it("says nothing once its notifications are off, since it then sends no email", () => {
    expect(
      formBuilder({ notifications: { enabled: false } }).plugin.sendsEmail
    ).toBeUndefined();
  });
});
