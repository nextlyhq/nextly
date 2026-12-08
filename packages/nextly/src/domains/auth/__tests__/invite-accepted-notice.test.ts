/**
 * The accepted-invite item's declaration: a For-you item, never critical, in
 * the app and not emailed unless the person turns its email on, shown only to
 * a person who may read the users list, in the words the Inbox shows.
 */
import { describe, expect, it } from "vitest";

import { isCriticalKind } from "../../notices/notice-kinds";
import { INVITE_ACCEPTED_NOTICE } from "../invite-accepted-notice";

describe("the accepted-invite item's kind", () => {
  it("is a For-you item, not critical, with its email off", () => {
    expect(INVITE_ACCEPTED_NOTICE.intent).toBe("activity");
    expect(isCriticalKind(INVITE_ACCEPTED_NOTICE)).toBe(false);
    expect(INVITE_ACCEPTED_NOTICE.channels).toEqual({
      inApp: true,
      email: false,
      emailTiming: "ifUnread",
    });
    expect(INVITE_ACCEPTED_NOTICE.label).toBe("Invite accepted");
    expect(INVITE_ACCEPTED_NOTICE.subjectType).toBe("user");
  });

  it("reaches only a person who may read the users list", () => {
    expect(INVITE_ACCEPTED_NOTICE.audience).toEqual({
      action: "read",
      resource: "users",
    });
  });

  it("names the new account", () => {
    const render = (data: { name?: string }) =>
      INVITE_ACCEPTED_NOTICE.render(data, { subjectGone: false }).title;
    expect(render({ name: "Lin" })).toBe("Lin accepted your invite");
    expect(render({})).toBe("Someone accepted your invite");
  });
});
