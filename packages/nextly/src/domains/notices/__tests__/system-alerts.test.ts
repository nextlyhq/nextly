/**
 * System alerts: who the three of them reach, what the site says when they
 * reach nobody, and whether their email goes under the "Email system alerts"
 * setting and its environment override.
 *
 * The recording is driven through the real notices service, with each
 * permission's holders answered from a table here, as `notice-audience`
 * finds them through the roles: every holder of the permission, super admins
 * always. A kind's audience and its `alsoHolding` are each asked that way.
 * Each write is observed at `record`, the call that stores one person's
 * item. The same against a real database, through the real roles, on every
 * dialect, is in `system-alerts.integration.test.ts`.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";

import { container } from "../../../di/container";
import {
  getNextlyLogger,
  setNextlyLogger,
  type NextlyLogger,
} from "../../../observability/logger";
import {
  EMAIL_NOT_SENDING_NOTICE,
  type EmailNotSendingNoticeData,
} from "../../email/email-not-sending";
import {
  JOB_FAILED_NOTICE,
  type FailedJobNoticeData,
} from "../../jobs/job-failed-notice";
import type { MetaEntry } from "../../meta/services/meta-service";
import {
  clearNoticeKindsForTests,
  registerNoticeKind,
  registeredNoticeKind,
  type NoticeAudience,
  type NoticeKind,
} from "../notice-kinds";
import {
  NoticesService,
  type NoticesLogger,
  type RecordForAudienceInput,
} from "../notices-service";
import {
  SCHEDULED_WORK_NOTICE,
  type ScheduledWorkNoticeData,
} from "../scheduled-work-notice";
import {
  changeSystemAlertEmails,
  forgetSystemAlertEmailsWarningsForTests,
  readSystemAlertEmails,
  systemAlertEmailsOverride,
} from "../system-alert-emails";

/** Each person's permissions, as stored (`action resource`). */
const HOLDS: Record<string, readonly string[]> = {
  // Holds every permission by the bypass.
  owner: ["*"],
  // Given "Receive system alerts" by an owner, and the screens.
  ops: [
    "receive system-alerts",
    "manage background-jobs",
    "read email-providers",
  ],
  // The built-in Admin role's reach: every screen, never the new permission.
  admin: ["manage background-jobs", "read email-providers"],
  // Given "Receive system alerts" alone: no screen an alert links to.
  receiveOnly: ["receive system-alerts"],
};

function holds(userId: string, action: string, resource: string): boolean {
  const own = HOLDS[userId] ?? [];
  return own.includes("*") || own.includes(`${action} ${resource}`);
}

/** Everyone holding an audience's permission, as `notice-audience` finds them. */
async function holdersOf(audience: NoticeAudience): Promise<string[]> {
  return Object.keys(HOLDS).filter(userId =>
    holds(userId, audience.action, audience.resource)
  );
}

/**
 * A notices service whose tables exist, and whose people's stored
 * notification choices are `choices` (none by default: every kind's own).
 */
function noticesService(
  logger?: NoticesLogger,
  holders: (audience: NoticeAudience) => Promise<string[]> = holdersOf,
  choices: { kind: string; inApp: boolean | null; email: boolean | null }[] = []
): NoticesService {
  return new NoticesService({
    db: {
      dialect: "sqlite",
      tableExists: async () => true,
      select: async () => choices,
    } as never,
    ...(logger === undefined ? {} : { logger }),
    audienceHolders: holders,
  });
}

/** The people `record` was called for, in order. */
function recordedFor(spy: MockInstance<NoticesService["record"]>): string[] {
  return spy.mock.calls.map(([input]) => input.userId);
}

/** A kind as the registry hands it out, as the email paths read it. */
function registered(key: string): NoticeKind<unknown> {
  const kind = registeredNoticeKind(key);
  if (kind === undefined) throw new Error(`${key} is not registered`);
  return kind;
}

/** The stored "Email system alerts" setting, as the site's meta store holds it. */
function storeSetting(enabled: boolean | undefined): void {
  const entry: MetaEntry =
    enabled === undefined
      ? { present: false }
      : {
          present: true,
          value: {
            changeId: "c1",
            enabled,
            changedAt: "2026-12-01T00:00:00.000Z",
            changedBy: null,
          },
        };
  const meta = { getEntry: async () => entry };
  // A plain registration, so a later call replaces it.
  container.register("metaService", () => meta);
}

const failure: RecordForAudienceInput<FailedJobNoticeData> = {
  kind: JOB_FAILED_NOTICE,
  subjectId: "job:j1",
  occurrence: "j1@2026-12-01T00:00:00.000Z",
  data: { slug: "email:send", error: "SMTP refused" },
  actor: null,
};

const notRunning: RecordForAudienceInput<ScheduledWorkNoticeData> = {
  kind: SCHEDULED_WORK_NOTICE,
  subjectId: "site",
  occurrence: "pass-1",
  data: {
    level: "late",
    lastPassStartedAt: null,
    missedReleases: 0,
    waitingEmails: 0,
  },
  actor: null,
};

const emailStopped: RecordForAudienceInput<EmailNotSendingNoticeData> = {
  kind: EMAIL_NOT_SENDING_NOTICE,
  subjectId: "email-sending",
  occurrence: "2026-12-01T00:00:00.000Z",
  data: { band: "some", since: "2026-12-01T00:00:00.000Z" },
  actor: null,
};

let record: MockInstance<NoticesService["record"]>;

beforeEach(() => {
  registerNoticeKind(JOB_FAILED_NOTICE);
  registerNoticeKind(SCHEDULED_WORK_NOTICE);
  record = vi
    .spyOn(NoticesService.prototype, "record")
    .mockResolvedValue({ created: true, id: "n1" });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  container.clear();
  clearNoticeKindsForTests();
  forgetSystemAlertEmailsWarningsForTests();
});

describe("who a system alert reaches", () => {
  it("records a failed job only for those holding Receive system alerts and the jobs screen: never the Admin role, never the permission alone", async () => {
    await noticesService().recordForAudience(failure);
    expect(recordedFor(record)).toEqual(["owner", "ops"]);
  });

  it("records scheduled work that isn't running for the same people", async () => {
    await noticesService().recordForAudience(notRunning);
    expect(recordedFor(record)).toEqual(["owner", "ops"]);
  });

  it("records email that isn't sending for those holding Receive system alerts and the email settings' read", async () => {
    await noticesService().recordForAudience(emailStopped);
    expect(recordedFor(record)).toEqual(["owner", "ops"]);
  });
});

/** The warning where nobody holds "Receive system alerts". */
const NOBODY_HOLDS =
  'No one receives system alerts; give "Receive system alerts" to a role.';

/** The warning where its holders can't open the alert's screen, `screen`. */
const cannotOpen = (screen: string) =>
  `No one receives this system alert: the people with "Receive system alerts" can't open its screen; give them "${screen}" too.`;

describe("a system alert nobody receives", () => {
  it("records nothing, and says so once an hour at most for each kind", async () => {
    const logger = { warn: vi.fn<NoticesLogger["warn"]>() };
    const service = noticesService(logger, async () => []);
    const start = Date.parse("2026-12-01T10:00:00.000Z");
    vi.useFakeTimers({ toFake: ["Date"], now: start });

    await service.recordForAudience(failure);
    // The same kind again within the hour: no second line.
    vi.setSystemTime(start + 30 * 60_000);
    await service.recordForAudience(failure);
    // Another kind within the hour: a line of its own.
    vi.setSystemTime(start + 59 * 60_000);
    await service.recordForAudience(notRunning);
    expect(record).not.toHaveBeenCalled();
    expect(logger.warn.mock.calls).toEqual([
      [NOBODY_HOLDS, { kind: "jobs.failed" }],
      [NOBODY_HOLDS, { kind: "jobs.not-running" }],
    ]);

    // An hour after the first kind's line, its next; the other kind's hour
    // has not passed yet.
    vi.setSystemTime(start + 60 * 60_000);
    await service.recordForAudience(failure);
    await service.recordForAudience(notRunning);
    expect(logger.warn.mock.calls.slice(2)).toEqual([
      [NOBODY_HOLDS, { kind: "jobs.failed" }],
    ]);
  });

  it("names the screen's permission, not Receive system alerts, when its holders can't open the alert's screen", async () => {
    const logger = { warn: vi.fn<NoticesLogger["warn"]>() };
    // A site whose only holder of the permission can open no screen.
    const onlyReceiveOnly = async (audience: NoticeAudience) =>
      (await holdersOf(audience)).filter(userId => userId === "receiveOnly");
    const service = noticesService(logger, onlyReceiveOnly);
    await service.recordForAudience(failure);
    await service.recordForAudience(emailStopped);
    expect(record).not.toHaveBeenCalled();
    expect(logger.warn.mock.calls).toEqual([
      [cannotOpen("manage-background-jobs"), { kind: "jobs.failed" }],
      [cannotOpen("read-email-providers"), { kind: "email.not-sending" }],
    ]);
  });
});

describe("whether a system alert's email goes", () => {
  it("goes while the setting is on and nothing overrides it", async () => {
    storeSetting(true);
    expect(
      await noticesService().emailWanted("ops", registered("jobs.failed"))
    ).toBe(true);
  });

  it("goes on a site where nobody changed the setting", async () => {
    storeSetting(undefined);
    expect(
      await noticesService().emailWanted("ops", registered("jobs.failed"))
    ).toBe(true);
  });

  it("stops while the setting is off, and the Inbox item is still recorded", async () => {
    storeSetting(false);
    const service = noticesService();
    expect(await service.emailWanted("ops", registered("jobs.failed"))).toBe(
      false
    );
    await service.recordForAudience(failure);
    expect(recordedFor(record)).toEqual(["owner", "ops"]);
  });

  it("stops scheduled work's email too while the setting is off, for a person who turned it on", async () => {
    // Its email is off by default; this person turned it on.
    const turnedOn = [{ kind: "jobs.not-running", inApp: null, email: true }];
    storeSetting(true);
    expect(
      await noticesService(undefined, holdersOf, turnedOn).emailWanted(
        "ops",
        registered("jobs.not-running")
      )
    ).toBe(true);
    storeSetting(false);
    expect(
      await noticesService(undefined, holdersOf, turnedOn).emailWanted(
        "ops",
        registered("jobs.not-running")
      )
    ).toBe(false);
  });

  it("stops under NEXTLY_SYSTEM_ALERT_EMAILS=off though the setting is on: the environment wins", async () => {
    storeSetting(true);
    vi.stubEnv("NEXTLY_SYSTEM_ALERT_EMAILS", " OFF ");
    expect(
      await noticesService().emailWanted("ops", registered("jobs.failed"))
    ).toBe(false);
  });

  it("follows the setting under a value the variable doesn't accept, warning once", async () => {
    const saved = getNextlyLogger();
    const warn = vi.fn();
    const logger: NextlyLogger = {
      warn,
      error: () => {},
      info: () => {},
      debug: () => {},
    };
    setNextlyLogger(logger);
    try {
      vi.stubEnv("NEXTLY_SYSTEM_ALERT_EMAILS", "maybe");
      storeSetting(true);
      expect(
        await noticesService().emailWanted("ops", registered("jobs.failed"))
      ).toBe(true);
      storeSetting(false);
      expect(
        await noticesService().emailWanted("ops", registered("jobs.failed"))
      ).toBe(false);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]?.[0]).toMatchObject({
        kind: "system-alert-emails-invalid-override",
      });
    } finally {
      setNextlyLogger(saved);
    }
  });
});

describe("the environment override as it is read", () => {
  it.each([
    ["off", "off"],
    ["OFF", "off"],
    ["  off\n", "off"],
    ["false", "off"],
    ["FALSE", "off"],
    ["0", "off"],
    ["no", "off"],
    [" No ", "off"],
    ["on", null],
    ["On", null],
    ["true", null],
    ["1", null],
    ["YES", null],
    ["", null],
    ["   ", null],
  ])("reads %j as %j", (value, expected) => {
    expect(
      systemAlertEmailsOverride({ NEXTLY_SYSTEM_ALERT_EMAILS: value })
    ).toBe(expected);
  });

  it("reads no variable as leaving it to the setting", () => {
    expect(systemAlertEmailsOverride({})).toBeNull();
  });
});

describe("the setting under the override", () => {
  it("reads off, names the variable, and keeps the stored setting as it stands", async () => {
    const meta = {
      getEntry: async () => ({
        present: true as const,
        value: {
          changeId: "c1",
          enabled: true,
          changedAt: "2026-12-01T00:00:00.000Z",
          changedBy: null,
        },
      }),
    };
    expect(
      await readSystemAlertEmails(meta, { NEXTLY_SYSTEM_ALERT_EMAILS: "off" })
    ).toEqual({
      enabled: false,
      setting: true,
      lockedBy: "NEXTLY_SYSTEM_ALERT_EMAILS",
      changedAt: "2026-12-01T00:00:00.000Z",
    });
  });

  it("refuses a change before anything is read or written", async () => {
    const transaction = vi.fn();
    await expect(
      changeSystemAlertEmails(
        {
          meta: {
            getEntry: vi.fn(),
            insertIfAbsent: vi.fn(),
            compareAndSet: vi.fn(),
          },
          transaction,
          recordChange: vi.fn(),
        },
        {
          enabled: true,
          actor: { type: "user", id: "owner" },
          env: { NEXTLY_SYSTEM_ALERT_EMAILS: "off" },
        }
      )
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(transaction).not.toHaveBeenCalled();
  });
});
