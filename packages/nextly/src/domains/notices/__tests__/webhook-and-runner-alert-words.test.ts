/**
 * What the "Webhook disabled" and "Scheduled work isn't running" alerts say,
 * and how a person's settings read the first one's locked email.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { scheduledWorkMessage } from "../../email/scheduled-work-email";
import {
  clearNoticeKindsForTests,
  registeredNoticeKind,
  registerNoticeKind,
} from "../notice-kinds";
import { NoticeSettings, type NoticeSettingsDb } from "../notice-settings";
import { scheduledWorkWords } from "../scheduled-work-notice";
import {
  WEBHOOK_DISABLED_NOTICE,
  webhookDisabledWords,
} from "../webhook-disabled-notice";

const HOUR = 60 * 60 * 1000;
const NOW = new Date("2026-11-28T06:30:00.000Z");

afterEach(() => {
  vi.useRealTimers();
  clearNoticeKindsForTests();
});

describe("the webhook disabled alert's words", () => {
  it("says when a failing endpoint will be disabled: a day after its run began", () => {
    vi.useFakeTimers({ now: NOW });
    const since = new Date(NOW.getTime() - 13 * HOUR).toISOString();
    expect(
      webhookDisabledWords({
        state: "failing",
        name: "Slack",
        host: "hooks.slack.com",
        since,
        failures: 5,
      })
    ).toEqual({
      title: "Webhook failing: Slack",
      body: "Will be disabled on 28 Nov, 17:30 UTC unless a delivery succeeds. 5 deliveries in a row have failed for good since 27 Nov, 17:30 UTC.",
    });
  });

  it("says it goes at its next failure once the day has passed", () => {
    vi.useFakeTimers({ now: NOW });
    const since = new Date(NOW.getTime() - 30 * HOUR).toISOString();
    expect(
      webhookDisabledWords({
        state: "failing",
        name: "Slack",
        host: "hooks.slack.com",
        since,
        failures: 1,
      }).body
    ).toMatch(
      /^Will be disabled at its next failure unless a delivery succeeds\. 1 delivery has failed for good/
    );
  });

  it("names the host, since when, the last error and the missed events once disabled", () => {
    expect(
      webhookDisabledWords({
        state: "disabled",
        name: "Stock sync",
        host: "pos.example.com",
        since: "2026-11-25T21:10:00.000Z",
        failures: 6,
        at: "2026-11-26T21:47:00.000Z",
        reason: "503 Service Unavailable",
        missed: 14,
      })
    ).toEqual({
      title: "Webhook disabled: Stock sync",
      body: "pos.example.com · failing since 25 Nov, 21:10 UTC · last error 503 Service Unavailable · 14 missed events, which you can resend once it's enabled.",
    });
  });
});

describe("the scheduled work alert's words", () => {
  const base = {
    lastPassStartedAt: new Date(NOW.getTime() - 42 * 60_000).toISOString(),
    missedReleases: 0,
    waitingEmails: 0,
  };

  it("is late with when it last ran", () => {
    expect(scheduledWorkWords({ ...base, level: "late" }, NOW)).toEqual({
      title: "Scheduled work is late",
      body: "Jobs have waited more than 15 minutes. Last ran 42 minutes ago.",
    });
  });

  it("names the missed releases and the waiting emails once not running", () => {
    expect(
      scheduledWorkWords(
        {
          level: "not-running",
          lastPassStartedAt: null,
          missedReleases: 2,
          waitingEmails: 101,
        },
        NOW
      )
    ).toEqual({
      title: "Scheduled work isn't running: a scheduled release was missed",
      body: "2 scheduled releases or publishes are overdue. 100 or more emails are waiting to be sent. It has never run.",
    });
  });

  it("emails the same words, with Background Jobs and the setup guide", () => {
    const message = scheduledWorkMessage(
      { ...base, level: "late" },
      "https://example.com",
      NOW
    );
    expect(message.subject).toBe("Scheduled work is late");
    expect(message.plainText).toContain("Last ran 42 minutes ago.");
    expect(message.plainText).toContain(
      "https://example.com/admin/settings/background-jobs"
    );
    expect(message.plainText).toContain(
      "https://nextlyhq.com/docs/jobs#when-scheduled-work-stops"
    );
  });
});

describe("a kind whose email always goes", () => {
  it("gives a reason that names no length of time, which the site's retention decides", () => {
    const reason = WEBHOOK_DISABLED_NOTICE.channels?.emailAlwaysReason ?? "";
    // True of a day's retention, the default 30 days, and events kept for
    // good alike: it says they can expire, never for how long.
    expect(reason).not.toMatch(/\d/);
    expect(reason).not.toMatch(/\b(days?|hours?|weeks?|months?)\b/);
    expect(reason).toContain("can expire");
  });

  it("reads Email on and locked, with its reason, over a stored choice to turn it off", async () => {
    registerNoticeKind(WEBHOOK_DISABLED_NOTICE);
    // As the settings are handed it: the kind as registered.
    const registered = registeredNoticeKind(WEBHOOK_DISABLED_NOTICE.key);
    expect(registered).toBeDefined();
    const db: NoticeSettingsDb = {
      tableExists: async () => true,
      select: async <T>() =>
        [{ kind: "webhooks.disabled", inApp: null, email: false }] as T[],
      upsert: async <T>() => undefined as T,
      updateCount: async () => 0,
      delete: async () => 0,
    };
    const [row] = await new NoticeSettings(db).list(
      "person",
      registered === undefined ? [] : [registered]
    );
    expect(row).toMatchObject({
      email: true,
      locked: { inApp: false, email: true },
      emailAlwaysReason:
        "Always sent: a disabled webhook's missed events can expire before they're resent.",
    });
  });
});
