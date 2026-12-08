/**
 * The takeover item's declaration: a For-you item, never critical, in the app
 * and not emailed unless the person turns its email on, in the words the
 * Inbox shows.
 */
import { describe, expect, it } from "vitest";

import { isCriticalKind } from "../../notices/notice-kinds";
import {
  DOCUMENT_TAKEOVER_NOTICE,
  takeoverNoticeActor,
} from "../takeover-notice";

describe("the takeover item's kind", () => {
  it("is a For-you item, not critical, with its email off", () => {
    expect(DOCUMENT_TAKEOVER_NOTICE.intent).toBe("activity");
    expect(isCriticalKind(DOCUMENT_TAKEOVER_NOTICE)).toBe(false);
    expect(DOCUMENT_TAKEOVER_NOTICE.channels).toEqual({
      inApp: true,
      email: false,
      emailTiming: "ifUnread",
    });
    expect(DOCUMENT_TAKEOVER_NOTICE.label).toBe("Someone took over your edit");
    expect(DOCUMENT_TAKEOVER_NOTICE.subjectType).toBe("document");
  });

  it("names who took it over and the document", () => {
    const render = (
      data: Parameters<typeof DOCUMENT_TAKEOVER_NOTICE.render>[0]
    ) => DOCUMENT_TAKEOVER_NOTICE.render(data, { subjectGone: false }).title;
    expect(render({ actor: "Sara", document: "Homepage" })).toBe(
      "Sara took over your edit of Homepage"
    );
    expect(render({ actor: null })).toBe(
      "Someone took over your edit of a document"
    );
  });

  it("keeps a person by account and a key as a key, never a name", () => {
    expect(takeoverNoticeActor({ type: "user", id: "u1" })).toEqual({
      actor: null,
      actorUserId: "u1",
    });
    expect(takeoverNoticeActor({ type: "apiKey", id: "k1" })).toEqual({
      actor: "An API key",
    });
    expect(takeoverNoticeActor({ type: "system" })).toEqual({ actor: null });
  });

  it("stores no title: one is only ever filled in for the reader", () => {
    expect(
      DOCUMENT_TAKEOVER_NOTICE.data.parse(
        takeoverNoticeActor({ type: "user", id: "u1" })
      )
    ).not.toHaveProperty("document");
  });
});
