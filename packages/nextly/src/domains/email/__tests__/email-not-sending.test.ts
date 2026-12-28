/**
 * The "Email isn't sending" kind as declared, and its words.
 *
 * The kind is an alert (it stays until fixed), critical (the Inbox button is
 * marked), reaches the people who may change the email settings, is never
 * emailed and is always in the app. Its words name a band, never a count,
 * because they are rendered from the snapshot stored when the alert was last
 * shown, and a count would go stale as more emails queue.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  clearNoticeKindsForTests,
  registerNoticeKind,
  registeredNoticeKind,
} from "../../notices/notice-kinds";
import {
  NoticeSettings,
  type NoticeSettingsDb,
} from "../../notices/notice-settings";
import {
  EMAIL_NOT_SENDING_NOTICE,
  EMAIL_SENDING_AUDIENCE,
  failureIsTheProviders,
  unsentBand,
} from "../email-not-sending";

afterEach(() => clearNoticeKindsForTests());

describe("the Email isn't sending kind", () => {
  it("is a critical system alert, shown only to those who may open the email settings", () => {
    expect(EMAIL_NOT_SENDING_NOTICE.intent).toBe("operational");
    expect(EMAIL_NOT_SENDING_NOTICE.critical).toBe(true);
    expect(EMAIL_NOT_SENDING_NOTICE.audience).toEqual({
      action: "receive",
      resource: "system-alerts",
    });
    expect(EMAIL_NOT_SENDING_NOTICE.alsoHolding).toEqual({
      action: "read",
      resource: "email-providers",
    });
    // Who it reaches, with the screen check answered:
    // `notices/__tests__/system-alerts.test.ts`. Needs attention still asks
    // the email settings' change permission.
    expect(EMAIL_SENDING_AUDIENCE).toEqual({
      action: "update",
      resource: "email-providers",
    });
  });

  it("is never emailed and always in the app", () => {
    expect(EMAIL_NOT_SENDING_NOTICE.channels).toEqual({
      inApp: true,
      email: "never",
    });
  });

  it("shows in a person's settings as one that can't be emailed, both switches locked, Email on refused", async () => {
    // Email on stored for the kind before it was never emailed: still off.
    const db: NoticeSettingsDb = {
      tableExists: async () => true,
      select: async <T>() =>
        [{ kind: "email.not-sending", inApp: true, email: true }] as T[],
      upsert: async <T>() => undefined as T,
      updateCount: async () => 0,
      delete: async () => 0,
    };
    const settings = new NoticeSettings(db);
    // As the service hands kinds over: read back from the registry.
    registerNoticeKind(EMAIL_NOT_SENDING_NOTICE);
    const kind = registeredNoticeKind("email.not-sending")!;
    const [row] = await settings.list("alice", [kind]);
    // No timing is what the section reads as "can't email this one".
    expect(row).toMatchObject({
      kind: "email.not-sending",
      inApp: true,
      email: false,
      defaults: { inApp: true, email: false },
      emailTiming: null,
      locked: { inApp: true, email: true },
    });
    await expect(settings.emailOn("alice", kind)).resolves.toBe(false);
    await expect(
      settings.update("alice", kind, { email: true })
    ).rejects.toMatchObject({
      logContext: { reason: "notice-setting-never-emailed" },
    });
  });

  it("links to the email settings", async () => {
    const links = await EMAIL_NOT_SENDING_NOTICE.link?.(["email-sending"]);
    expect(links?.get("email-sending")).toBe("/admin/settings/email/sending");
  });

  it("says roughly how many emails haven't been sent, by band", () => {
    const words = (band: "some" | "ten" | "hundred") =>
      EMAIL_NOT_SENDING_NOTICE.render(
        { band, since: "2026-12-03T09:12:00.000Z" },
        { subjectGone: false }
      );
    expect(words("some")).toEqual({
      title: "Email isn't sending",
      body: "Emails haven't been sent. Check the email settings.",
    });
    expect(words("ten").body).toBe(
      "10 or more emails haven't been sent. Check the email settings."
    );
    expect(words("hundred").body).toBe(
      "100 or more emails haven't been sent. Check the email settings."
    );
  });

  it("keeps a stale count out of its words: the band moves only at 10 and 100", () => {
    expect([1, 2, 9].map(unsentBand)).toEqual(["some", "some", "some"]);
    expect([10, 11, 99].map(unsentBand)).toEqual(["ten", "ten", "ten"]);
    expect([100, 101, 5000].map(unsentBand)).toEqual([
      "hundred",
      "hundred",
      "hundred",
    ]);
  });

  it("closes nothing at read time when the rule cannot be asked", async () => {
    // No email service registered here: an alert is never closed on a guess.
    const fixed = await EMAIL_NOT_SENDING_NOTICE.resolve?.(["email-sending"]);
    expect(fixed?.size).toBe(0);
  });
});

describe("whether a failure is the provider's", () => {
  const stored = (failure: Record<string, unknown>) => JSON.stringify(failure);

  it("counts a failure a retry may fix, or one with no status", () => {
    expect(
      failureIsTheProviders(stored({ retryable: true, status: 503 }))
    ).toBe(true);
    expect(failureIsTheProviders(stored({ retryable: true }))).toBe(true);
    expect(failureIsTheProviders(stored({ retryable: false }))).toBe(true);
  });

  it("counts a refusal of the site's account: a wrong key, a login refused", () => {
    for (const status of [401, 403, 530, 534, 535]) {
      expect(failureIsTheProviders(stored({ retryable: false, status }))).toBe(
        true
      );
    }
  });

  it("does not count a refusal of one email, or a template that failed", () => {
    for (const status of [550, 553, 400, 422]) {
      expect(failureIsTheProviders(stored({ retryable: false, status }))).toBe(
        false
      );
    }
    expect(
      failureIsTheProviders(stored({ retryable: true, template: true }))
    ).toBe(false);
  });

  it("does not count a fault of the site's own: a queued message it can no longer read", () => {
    expect(
      failureIsTheProviders(
        stored({
          retryable: false,
          reason: "The queued message could not be read.",
          local: true,
        })
      )
    ).toBe(false);
  });

  it("counts a failure it cannot read, as it is not known to be the email's", () => {
    expect(failureIsTheProviders("not json")).toBe(true);
  });
});
