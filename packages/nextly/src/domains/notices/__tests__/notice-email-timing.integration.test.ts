/**
 * When a notice's email goes, on a real site and its real jobs queue, on
 * every configured dialect.
 *
 * Each kind's timing decides it: at once (`immediate`), an hour after the
 * notice if it is still unread (`ifUnread`), or in one summary per person and
 * kind for each clock hour (`hourly`) or day in the site's zone (`daily`). What
 * only a database and the jobs runner can show: the job a notice queues, and
 * when it may run; that a run before then sends nothing and a run after sends
 * once; that what was read, marked Done, fixed, turned off or no longer
 * visible by then is not sent; that a summary window sends one email
 * however its jobs were queued or erased, and when two of its jobs see the
 * same notices, while two that see different notices send one each; that a
 * failed attempt never keeps a window's summary from going; and that a
 * notice is in the window it was last reported anew in, its `updatedAt`,
 * which a repeat that reports it again moves and marking it read, unread or
 * Done does not.
 *
 * Time is the test's: only `Date` is faked (timers stay real, so the drivers
 * and the runner's lease keep working), set before each record so a notice's
 * `createdAt` and `updatedAt` and its job's run-at are the instants the case
 * names, and handed
 * to the runner as its `now`. Mail goes through core's own send service to a
 * capturing provider, so an idempotency key decides a repeat as it does on a
 * real site, and what a person would receive is read as the provider was
 * handed it.
 *
 * Runs against whichever dialects the integration run configures; CI covers
 * SQLite, PostgreSQL and MySQL.
 */
// Read through the env proxy by the send claims' digests: set before it is
// imported. A throwaway value, made for this file.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { container } from "../../../di/container";
import { seedPermissionsAndRolePresets } from "../../../init/seed-permissions";
import {
  definePlugin,
  type PluginDefinition,
} from "../../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { NOTICES_TABLE } from "../../../schemas/notices/table-name";
import type { GeneralSettingsService } from "../../../services/general-settings/general-settings-service";
import { isSuperAdmin } from "../../../services/lib/permissions";
import { configuredTimezone } from "../../../shared/lib/date-formatting";
import { httpFailure, withEmailFailure } from "../../email/failure";
import { defineEmailProvider } from "../../email/provider-definition";
import type { EmailService } from "../../email/services/email-service";
import type { EmailProviderAdapter } from "../../email/types";
import { JobRegistry } from "../../jobs/job-registry";
import { runJobNow, runJobsPass } from "../../jobs/jobs-runner";
import { JOBS_TABLE } from "../../jobs/jobs-table";
import type { RunJobsResult } from "../../jobs/run-jobs";
import {
  abandonedDeliveryAlerts,
  PLUGIN_EVENT_ABANDONED_NOTICE,
} from "../../plugin-events/delivery-abandoned-notice";
import {
  deactivate,
  seedLiveAuthor,
} from "../../releases/__tests__/helpers/live-author";
import {
  createNoticeEmailJob,
  enqueueNoticeEmail,
  NOTICE_EMAIL_UNREAD_DELAY_MS,
  type NoticeEmail,
  type NoticeEmailDeps,
} from "../notice-email";
import {
  clearNoticeKindsForTests,
  defineNoticeKind,
  registerNoticeKind,
  type NoticeKind,
} from "../notice-kinds";
import { createNoticeSummaryEmailJob } from "../notice-summary-email";
import {
  NOTICE_SUMMARY_EMAIL_JOB,
  NOTICE_SUMMARY_SEND_DELAY_MS,
  queueNoticeSummary,
} from "../notice-summary-queue";
import type { NoticesDb, NoticesService } from "../notices-service";

import { BILLING_PLUGIN, billingPlugin } from "./fixtures/billing-plugin";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

// ---------------------------------------------------------------------------
// The kinds of this file, one per timing, in a test namespace.
// ---------------------------------------------------------------------------

const titled = z.object({ title: z.string() });
type Titled = z.infer<typeof titled>;

/** People whose `visible` answers no for the ifUnread kind. */
const hidden = new Set<string>();

/**
 * Subjects whose problem is over for the fixable alert kinds' `resolve`,
 * though nothing told the notices service: a fix by a path that did not say so.
 */
const fixedSubjects = new Set<string>();

/** The fixable kinds' `resolve`: of these subjects, the ones in `fixedSubjects`. */
async function fixedOf(
  subjectIds: readonly string[]
): Promise<ReadonlySet<string>> {
  return new Set(subjectIds.filter(id => fixedSubjects.has(id)));
}

/** A critical alert whose email goes at once. */
const CRITICAL_NOW = defineNoticeKind<Titled>({
  key: "test-timing.critical-now",
  intent: "operational",
  critical: true,
  label: "Critical now",
  subjectType: "thing",
  data: titled,
  render: data => ({ title: data.title }),
  channels: { inApp: true, email: true, emailTiming: "immediate" },
});

/** An activity emailed an hour on if still unread, seen only by whom `visible` allows. */
const IF_UNREAD = defineNoticeKind<Titled>({
  key: "test-timing.if-unread",
  intent: "activity",
  label: "If unread",
  subjectType: "thing",
  data: titled,
  render: data => ({ title: data.title }),
  visible: async userId => !hidden.has(userId),
  channels: { inApp: true, email: true, emailTiming: "ifUnread" },
});

/** An alert, not critical, emailed an hour on if still unread and not fixed. */
const IF_UNREAD_ALERT = defineNoticeKind<Titled>({
  key: "test-timing.if-unread-alert",
  intent: "operational",
  critical: false,
  label: "If unread alert",
  subjectType: "thing",
  data: titled,
  render: data => ({ title: data.title }),
  channels: { inApp: true, email: true, emailTiming: "ifUnread" },
});

/**
 * An alert emailed an hour on if still unread and not fixed, whose kind can
 * tell when its problem is over (`resolve`). Apart from IF_UNREAD_ALERT so
 * the other cases' alerts are never asked whether they are fixed.
 */
const IF_UNREAD_FIXABLE_ALERT = defineNoticeKind<Titled>({
  key: "test-timing.if-unread-fixable-alert",
  intent: "operational",
  critical: false,
  label: "If unread fixable alert",
  subjectType: "thing",
  data: titled,
  render: data => ({ title: data.title }),
  resolve: fixedOf,
  channels: { inApp: true, email: true, emailTiming: "ifUnread" },
});

/** An activity summed up once an hour. */
const HOURLY = defineNoticeKind<Titled>({
  key: "test-timing.hourly",
  intent: "activity",
  label: "Hourly",
  subjectType: "thing",
  data: titled,
  render: data => ({ title: data.title }),
  channels: { inApp: true, email: true, emailTiming: "hourly" },
});

/** An alert summed up once an hour. */
const HOURLY_ALERT = defineNoticeKind<Titled>({
  key: "test-timing.hourly-alert",
  intent: "operational",
  critical: false,
  label: "Hourly alert",
  subjectType: "thing",
  data: titled,
  render: data => ({ title: data.title }),
  channels: { inApp: true, email: true, emailTiming: "hourly" },
});

/**
 * An alert summed up once an hour whose kind can tell when its problem is
 * over (`resolve`). Apart from HOURLY_ALERT so the other cases' alerts are
 * never asked whether they are fixed.
 */
const HOURLY_FIXABLE_ALERT = defineNoticeKind<Titled>({
  key: "test-timing.hourly-fixable-alert",
  intent: "operational",
  critical: false,
  label: "Hourly fixable alert",
  subjectType: "thing",
  data: titled,
  render: data => ({ title: data.title }),
  resolve: fixedOf,
  channels: { inApp: true, email: true, emailTiming: "hourly" },
});

/**
 * An alert summed up once an hour whose changed repeat, while it is open, is
 * the same problem still standing: it only rewrites what the item says.
 */
const HOURLY_QUIET_ALERT = defineNoticeKind<Titled>({
  key: "test-timing.hourly-quiet-alert",
  intent: "operational",
  critical: false,
  label: "Hourly quiet alert",
  subjectType: "thing",
  data: titled,
  render: data => ({ title: data.title }),
  quietRepeat: () => true,
  channels: { inApp: true, email: true, emailTiming: "hourly" },
});

/** An activity summed up once a day, in the site's zone. */
const DAILY = defineNoticeKind<Titled>({
  key: "test-timing.daily",
  intent: "activity",
  label: "Daily",
  subjectType: "thing",
  data: titled,
  render: data => ({ title: data.title }),
  channels: { inApp: true, email: true, emailTiming: "daily" },
});

const TEST_KINDS: NoticeKind<Titled>[] = [
  CRITICAL_NOW,
  IF_UNREAD,
  IF_UNREAD_ALERT,
  IF_UNREAD_FIXABLE_ALERT,
  HOURLY,
  HOURLY_ALERT,
  HOURLY_FIXABLE_ALERT,
  HOURLY_QUIET_ALERT,
  DAILY,
];

/** One notice's email for the kinds above: its subject is the notice's title. */
const TEST_EMAIL: NoticeEmail = {
  slug: "test-timing:notice-email",
  name: "test-timing",
  message: notice => {
    const parsed = titled.safeParse(notice.data);
    if (!parsed.success) return null;
    return {
      subject: parsed.data.title,
      html: `<p>${parsed.data.title}</p>`,
      plainText: parsed.data.title,
    };
  },
};

// ---------------------------------------------------------------------------
// The site: a capturing mail provider, people, and the jobs of this file.
// ---------------------------------------------------------------------------

type ProviderMessage = Parameters<EmailProviderAdapter["send"]>[0];

/** Every message the provider was handed and accepted, in order. */
const handed: ProviderMessage[] = [];

/**
 * How many of the provider's next sends fail, as a provider that is down
 * answers: a server error, which a retry can help. Each refused message is
 * kept in `refused`, so a case can see the attempt reached the provider.
 */
const outage = { next: 0 };
const refused: ProviderMessage[] = [];

const capturing = defineEmailProvider<Record<string, never>>({
  type: "capturing-notice-timing",
  label: "Capturing",
  configFields: [],
  parseConfig: () => ({}),
  createAdapter: () => ({
    send: async options => {
      if (outage.next > 0) {
        outage.next -= 1;
        refused.push(options);
        throw withEmailFailure(
          new Error("provider unavailable"),
          httpFailure(503)
        );
      }
      handed.push(options);
      return { success: true, messageId: `captured-${handed.length}` };
    },
  }),
});

const mailer: PluginDefinition = definePlugin({
  name: "notice-timing-mailer",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: { emailProviders: [capturing] },
} as never);

/** Whether the jobs are given a send service at all. */
const sending = { none: false };

interface Person {
  id: string;
  email: string;
}

interface Site {
  t: TestNextly;
  service: NoticesService;
  settings: GeneralSettingsService;
  registry: JobRegistry;
  /** The first account, so the site's super admin. */
  ada: Person;
  bea: Person;
}

/** The booted instance, kept apart so a boot that fails half-way is still torn down. */
let booted: TestNextly | undefined;
let current: Site | undefined;

afterEach(async () => {
  vi.useRealTimers();
  await booted?.destroy();
  booted = undefined;
  current = undefined;
  handed.length = 0;
  outage.next = 0;
  refused.length = 0;
  hidden.clear();
  fixedSubjects.clear();
  sending.none = false;
  clearNoticeKindsForTests();
});

function site(): Site {
  if (current === undefined) throw new Error("not booted");
  return current;
}

/** What the jobs read and send through, resolved as each runs. */
function deps(): NoticeEmailDeps {
  return {
    db: site().t.adapter as unknown as NoticesDb,
    email: sending.none
      ? null
      : container.get<Pick<EmailService, "isConfigured" | "send">>(
          "emailService"
        ),
  };
}

/** An active account, and the address its email goes to. */
async function person(t: TestNextly): Promise<Person> {
  const id = await seedLiveAuthor(t);
  const [row] = await t.adapter.select<{ email: unknown }>("users", {
    columns: ["email"],
    where: { and: [{ column: "id", op: "=", value: id }] },
  });
  return { id, email: String(row?.email) };
}

async function boot(
  dialect: TestDialect,
  options: { provider?: boolean; plugins?: PluginDefinition[] } = {}
): Promise<Site> {
  const t = await createTestNextly({
    dialect,
    plugins: [mailer, ...(options.plugins ?? [])],
  });
  booted = t;
  if (options.provider !== false) {
    await t.nextly.emailProviders.create({
      data: {
        name: "Capturing",
        type: "capturing-notice-timing",
        fromEmail: "provider@example.com",
        configuration: {},
        isDefault: true,
      },
    });
  }
  const ada = await person(t);
  const bea = await person(t);
  for (const kind of TEST_KINDS) registerNoticeKind(kind);
  const service = t.getService("noticesService") as NoticesService;
  // A record inside a caller's transaction needs the table seen first.
  expect(await service.ready()).toBe(true);
  // The jobs of this file and nothing else, so a run under a moved clock
  // sends only what these cases queued.
  const registry = new JobRegistry();
  registry.register(createNoticeEmailJob(TEST_EMAIL, deps));
  registry.register(createNoticeSummaryEmailJob(deps));
  current = {
    t,
    service,
    settings: t.getService("generalSettingsService") as GeneralSettingsService,
    registry,
    ada,
    bea,
  };
  // Only the clock is faked: the drivers and the runner's timers stay real.
  vi.useFakeTimers({ toFake: ["Date"] });
  return current;
}

/** Move the clock to an instant, and answer it. */
function at(iso: string): Date {
  const instant = new Date(iso);
  vi.setSystemTime(instant);
  return instant;
}

/** One jobs run at an instant, as the scheduled trigger runs it. */
function runAt(iso: string): Promise<RunJobsResult> {
  const now = at(iso);
  return runJobsPass(site().t.adapter, site().registry, {
    now: () => now,
    retentionMs: null,
  });
}

/** One job run at an instant, as running it now does. */
function runOneAt(id: string, iso: string): Promise<RunJobsResult> {
  const now = at(iso);
  return runJobNow(site().t.adapter, site().registry, id, {
    now: () => now,
  });
}

/**
 * Record a notice as a feature whose email waits or goes at once does: in one
 * transaction, the notice and its email job, queued at the notice's time.
 */
async function recordQueued(
  kind: NoticeKind<Titled>,
  userId: string,
  title: string
): Promise<string> {
  const { t, service } = site();
  return t.adapter.transaction(async tx => {
    const result = await service.record(
      { kind, userId, subjectId: title, occurrence: "1", data: { title } },
      tx
    );
    if (!result.created || result.id === null) {
      throw new Error(`"${title}" was not recorded`);
    }
    await enqueueNoticeEmail(tx, TEST_EMAIL.slug, result.id, new Date(), kind);
    return result.id;
  });
}

/** Record a notice of a summed-up kind: the service queues its summary itself. */
async function recordSummed(
  kind: NoticeKind<Titled>,
  userId: string,
  title: string
): Promise<string> {
  const result = await site().service.record({
    kind,
    userId,
    subjectId: title,
    occurrence: "1",
    data: { title },
  });
  if (!result.created || result.id === null) {
    throw new Error(`"${title}" was not recorded`);
  }
  return result.id;
}

/**
 * Report an occurrence a person may already have, as an area reporting the
 * same problem again does: one subject and occurrence, saying `title`. The
 * service queues the summary itself when this reports it anew.
 */
function report(
  kind: NoticeKind<Titled>,
  userId: string,
  subjectId: string,
  title: string
): ReturnType<NoticesService["record"]> {
  return site().service.record({
    kind,
    userId,
    subjectId,
    occurrence: "1",
    data: { title },
  });
}

/** A stored instant as each dialect answers it: a Date, epoch ms, or text. */
function asDate(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value;
  return new Date(typeof value === "number" ? value : String(value));
}

/**
 * A notice's stored last-report time, as an ISO string, and whether it is
 * read, Done and fixed. Only `updatedAt` is compared as an instant: SQLite
 * keeps the other three in whole seconds, which a read through the adapter
 * may hand back as a bare number.
 */
async function storedTimes(id: string): Promise<{
  updatedAt: string | null;
  read: boolean;
  done: boolean;
  fixed: boolean;
}> {
  const [row] = await site().t.adapter.select<Record<string, unknown>>(
    NOTICES_TABLE,
    {
      columns: ["updatedAt", "readAt", "doneAt", "resolvedAt"],
      where: { and: [{ column: "id", op: "=", value: id }] },
      limit: 1,
    }
  );
  if (row === undefined) throw new Error(`notice ${id} is not stored`);
  const set = (value: unknown) => value !== null && value !== undefined;
  return {
    updatedAt: asDate(row.updatedAt)?.toISOString() ?? null,
    read: set(row.readAt),
    done: set(row.doneAt),
    fixed: set(row.resolvedAt),
  };
}

interface StoredJob {
  id: string;
  slug: string;
  state: string;
  runAt: Date | null;
  input: Record<string, unknown>;
  lastError: unknown;
}

/** The jobs of this file's slugs, oldest first, as stored. */
async function jobsOf(slug: string): Promise<StoredJob[]> {
  const rows = await site().t.adapter.select<Record<string, unknown>>(
    JOBS_TABLE,
    { where: { and: [{ column: "slug", op: "=", value: slug }] } }
  );
  return rows
    .map(row => ({
      id: String(row.id),
      slug: String(row.slug),
      state: String(row.state),
      runAt: asDate(row.runAt ?? row.run_at),
      input: (typeof row.input === "string"
        ? JSON.parse(row.input)
        : row.input) as Record<string, unknown>,
      lastError: row.lastError ?? row.last_error ?? null,
      createdAt: asDate(row.createdAt ?? row.created_at)?.getTime() ?? 0,
    }))
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
    .map(({ createdAt: _createdAt, ...job }) => job);
}

/** Every job of this file ended done: none failed, none waiting to retry. */
async function expectAllDone(): Promise<void> {
  const all = [
    ...(await jobsOf(TEST_EMAIL.slug)),
    ...(await jobsOf(NOTICE_SUMMARY_EMAIL_JOB)),
  ];
  expect(all.length).toBeGreaterThan(0);
  for (const job of all) {
    expect({ state: job.state, lastError: job.lastError }, job.id).toEqual({
      state: "done",
      lastError: null,
    });
  }
}

interface Mail {
  to: string;
  subject: string;
  /** The notices a summary lists, by title, in its order; none for one notice's email. */
  items: string[];
}

/**
 * Emails in one fixed order, by recipient then subject, compared by code unit
 * so the order is the same whatever the locale: the order they were sent in
 * is the runner's, which no case asserts.
 */
function sorted(list: readonly Mail[]): Mail[] {
  const key = (mail: Mail) => `${mail.to}\u0000${mail.subject}`;
  return [...list].sort((a, b) =>
    key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0
  );
}

/** What the provider was handed, each email read as its person would. */
function mails(): Mail[] {
  return sorted(
    handed.map(message => ({
      to: message.to,
      subject: message.subject,
      items: [...message.html.matchAll(/<li[^>]*>([^<]*)<\/li>/g)].map(
        match => match[1] ?? ""
      ),
    }))
  );
}

/** How many times each title is listed across every email sent. */
function listedCounts(): Map<string, number> {
  const counts = new Map<string, number>();
  for (const mail of mails()) {
    for (const item of mail.items) {
      counts.set(item, (counts.get(item) ?? 0) + 1);
    }
  }
  return counts;
}

// ---------------------------------------------------------------------------
// The cases.
// ---------------------------------------------------------------------------

describe.each(getConfiguredTestDialects())(
  "when a notice's email goes (%s)",
  dialect => {
    describe("at once", () => {
      // Proves an immediate email's job is due as it is queued and sends one
      // email when run then, and a later run sends no second one.
      it("queues the job due now and sends once when run now", async () => {
        const { ada } = await boot(dialect);
        at("2030-03-04T10:05:00.000Z");
        const id = await recordQueued(CRITICAL_NOW, ada.id, "Disk full");

        const [job, ...others] = await jobsOf(TEST_EMAIL.slug);
        expect(others).toEqual([]);
        expect(job?.input).toEqual({ noticeId: id });
        expect(job?.runAt).toBeNull();

        await runAt("2030-03-04T10:05:00.000Z");
        expect(mails()).toEqual([
          { to: ada.email, subject: "Disk full", items: [] },
        ]);
        await runAt("2030-03-04T12:00:00.000Z");
        expect(mails()).toHaveLength(1);
        await expectAllDone();
      });
    });

    describe("if unread after an hour", () => {
      // Proves the job may run only an hour after the notice: a run at 59
      // minutes sends nothing and leaves it waiting, a run at 61 sends one.
      it("waits the hour, then sends one email", async () => {
        const { ada } = await boot(dialect);
        const recorded = at("2030-03-04T10:05:00.000Z");
        const id = await recordQueued(IF_UNREAD, ada.id, "Draft assigned");

        expect(NOTICE_EMAIL_UNREAD_DELAY_MS).toBe(HOUR);
        const [job] = await jobsOf(TEST_EMAIL.slug);
        expect(job?.input).toEqual({ noticeId: id });
        expect(job?.runAt?.getTime()).toBe(recorded.getTime() + HOUR);

        await runAt("2030-03-04T11:04:00.000Z");
        expect(mails()).toEqual([]);
        expect((await jobsOf(TEST_EMAIL.slug))[0]?.state).toBe("pending");

        await runAt("2030-03-04T11:06:00.000Z");
        expect(mails()).toEqual([
          { to: ada.email, subject: "Draft assigned", items: [] },
        ]);
        await expectAllDone();
      });

      type DealtWith = (input: {
        site: Site;
        userId: string;
        id: string;
        kind: NoticeKind<Titled>;
      }) => Promise<void>;

      const dealtWith: Array<[string, NoticeKind<Titled>, DealtWith]> = [
        [
          "read",
          IF_UNREAD,
          async ({ site: s, userId, id }) => {
            await s.service.markRead({ userId, ids: [id] });
          },
        ],
        [
          "marked Done",
          IF_UNREAD,
          async ({ site: s, userId, id }) => {
            await s.service.markDone({ userId, ids: [id] });
          },
        ],
        [
          "the person turned its Email off",
          IF_UNREAD,
          async ({ site: s, userId, kind }) => {
            await s.service.updateSetting(userId, kind.key, { email: false });
          },
        ],
        [
          "the alert was fixed",
          IF_UNREAD_ALERT,
          async ({ site: s }) => {
            await s.service.resolve({
              kind: IF_UNREAD_ALERT,
              subjectId: "Ada item",
            });
          },
        ],
        [
          "the kind's visible says the person may no longer see it",
          IF_UNREAD,
          async ({ userId }) => {
            hidden.add(userId);
          },
        ],
        [
          "the person was deactivated",
          IF_UNREAD,
          async ({ site: s, userId }) => {
            await deactivate(s.t, userId);
          },
        ],
      ];

      // Proves each way a notice is dealt with, or its person loses access,
      // before the hour stops its email, and the job still ends done. A second
      // person's untouched notice of the same kind, run in the same pass, is
      // sent: the run did send, and only the dealt-with one was held back.
      it.each(dealtWith)(
        "sends nothing when, before the hour, %s",
        async (_what, kind, dealt) => {
          const s = await boot(dialect);
          at("2030-03-04T10:05:00.000Z");
          const id = await recordQueued(kind, s.ada.id, "Ada item");
          await recordQueued(kind, s.bea.id, "Bea item");

          at("2030-03-04T10:35:00.000Z");
          await dealt({ site: s, userId: s.ada.id, id, kind });

          const result = await runAt("2030-03-04T11:06:00.000Z");
          expect(result.failed).toBe(0);
          expect(mails()).toEqual([
            { to: s.bea.email, subject: "Bea item", items: [] },
          ]);
          await expectAllDone();
        }
      );

      // Proves an alert whose problem is over by a path that never told the
      // notices service is not emailed: before the "still unread and not
      // fixed" check, the email settles its person's open alerts as a read of
      // their Inbox does, asking the kind's `resolve`. Nothing reads the Inbox
      // here, so the alert is still open in storage when the job runs, and
      // only the job's settling can fix it; that it ends fixed shows the
      // settling ran. Bea's alert, whose problem stands, is sent in the same
      // pass: the run did send, and only the fixed one was held back.
      it("sends nothing for an alert whose kind finds its problem over, and fixes it", async () => {
        const s = await boot(dialect);
        at("2030-03-04T10:05:00.000Z");
        const fixed = await recordQueued(
          IF_UNREAD_FIXABLE_ALERT,
          s.ada.id,
          "s1"
        );
        await recordQueued(IF_UNREAD_FIXABLE_ALERT, s.bea.id, "s2");

        at("2030-03-04T10:35:00.000Z");
        fixedSubjects.add("s1");
        expect((await storedTimes(fixed)).fixed).toBe(false);

        const result = await runAt("2030-03-04T11:06:00.000Z");
        expect(result.failed).toBe(0);
        expect(mails()).toEqual([
          { to: s.bea.email, subject: "s2", items: [] },
        ]);
        expect((await storedTimes(fixed)).fixed).toBe(true);
        await expectAllDone();
      });
    });

    describe("summed up hourly", () => {
      // Proves one person's notices in one UTC clock hour make one job and,
      // once the hour and the send delay are over, one email listing each
      // once; another person's make their own; nothing goes before the delay.
      it("sends each person one email for the hour, listing each notice once", async () => {
        const { ada, bea } = await boot(dialect);
        at("2030-03-04T10:05:00.000Z");
        await recordSummed(HOURLY, ada.id, "First");
        at("2030-03-04T10:10:00.000Z");
        await recordSummed(HOURLY, bea.id, "Bea one");
        at("2030-03-04T10:20:00.000Z");
        await recordSummed(HOURLY, ada.id, "Second");
        at("2030-03-04T10:40:00.000Z");
        await recordSummed(HOURLY, bea.id, "Bea two");
        at("2030-03-04T10:50:00.000Z");
        await recordSummed(HOURLY, ada.id, "Third");

        expect(NOTICE_SUMMARY_SEND_DELAY_MS).toBe(MINUTE);
        const queued = await jobsOf(NOTICE_SUMMARY_EMAIL_JOB);
        expect(queued.map(job => job.input.userId).sort()).toEqual(
          [ada.id, bea.id].sort()
        );
        for (const job of queued) {
          expect(job.input).toMatchObject({
            kind: HOURLY.key,
            windowStart: "2030-03-04T10:00:00.000Z",
            windowEnd: "2030-03-04T11:00:00.000Z",
            zone: null,
          });
          expect(job.runAt?.toISOString()).toBe("2030-03-04T11:01:00.000Z");
        }

        // The hour is over, the delay is not.
        await runAt("2030-03-04T11:00:30.000Z");
        expect(mails()).toEqual([]);

        await runAt("2030-03-04T11:01:30.000Z");
        expect(mails()).toEqual(
          sorted([
            {
              to: ada.email,
              subject: "Hourly: 3 new between 10:00 and 11:00 UTC",
              items: ["First", "Second", "Third"],
            },
            {
              to: bea.email,
              subject: "Hourly: 2 new between 10:00 and 11:00 UTC",
              items: ["Bea one", "Bea two"],
            },
          ])
        );
        await runAt("2030-03-04T13:00:00.000Z");
        expect(mails()).toHaveLength(2);
        await expectAllDone();
      });

      // Proves a summary lists only what is still to deal with when it goes:
      // not what was read, marked Done or (an alert) fixed, and nothing for a
      // person who turned the kind's Email off.
      it("leaves out what was read, marked Done, fixed, or turned off", async () => {
        const { service, ada, bea } = await boot(dialect);
        at("2030-03-04T10:05:00.000Z");
        const read = await recordSummed(HOURLY, ada.id, "Read one");
        const done = await recordSummed(HOURLY, ada.id, "Done one");
        await recordSummed(HOURLY, ada.id, "Open one");
        await recordSummed(HOURLY_ALERT, ada.id, "Fixed alert");
        await recordSummed(HOURLY_ALERT, ada.id, "Open alert");
        await recordSummed(HOURLY, bea.id, "Bea off");

        at("2030-03-04T10:30:00.000Z");
        await service.markRead({ userId: ada.id, ids: [read] });
        await service.markDone({ userId: ada.id, ids: [done] });
        await service.resolve({
          kind: HOURLY_ALERT,
          subjectId: "Fixed alert",
        });
        await service.updateSetting(bea.id, HOURLY.key, { email: false });
        await recordSummed(HOURLY, ada.id, "Later one");

        const result = await runAt("2030-03-04T11:01:30.000Z");
        expect(result.failed).toBe(0);
        expect(mails()).toEqual(
          sorted([
            {
              to: ada.email,
              subject: "Hourly: 2 new between 10:00 and 11:00 UTC",
              items: ["Open one", "Later one"],
            },
            {
              to: ada.email,
              subject: "Hourly alert: 1 new between 10:00 and 11:00 UTC",
              items: ["Open alert"],
            },
          ])
        );
        await expectAllDone();
      });

      // Proves a window whose every notice was dealt with sends nothing and
      // its job ends done; another person's window in the same run is sent.
      it("sends nothing for a window whose notices were all dealt with", async () => {
        const { service, ada, bea } = await boot(dialect);
        at("2030-03-04T10:05:00.000Z");
        const read = await recordSummed(HOURLY, ada.id, "Read one");
        const done = await recordSummed(HOURLY, ada.id, "Done one");
        await recordSummed(HOURLY, bea.id, "Bea one");

        at("2030-03-04T10:30:00.000Z");
        await service.markRead({ userId: ada.id, ids: [read] });
        await service.markDone({ userId: ada.id, ids: [done] });

        const result = await runAt("2030-03-04T11:01:30.000Z");
        expect(result.failed).toBe(0);
        expect(mails()).toEqual([
          {
            to: bea.email,
            subject: "Hourly: 1 new between 10:00 and 11:00 UTC",
            items: ["Bea one"],
          },
        ]);
        await expectAllDone();
      });

      // Proves an alert summary leaves out an alert whose problem is over by
      // a path that never told the notices service: before the window is
      // read, the summary settles its person's open alerts as a read of their
      // Inbox does, asking the kind's `resolve`. Nothing reads the Inbox here,
      // so s1 is still open in storage when the job runs, and only the job's
      // settling can fix it; that it ends fixed shows the settling ran. s2,
      // whose problem stands, is still listed, so the summary did go.
      it("leaves out an alert whose kind finds its problem over, and fixes it", async () => {
        const { ada } = await boot(dialect);
        at("2030-03-04T10:05:00.000Z");
        const s1 = await recordSummed(HOURLY_FIXABLE_ALERT, ada.id, "s1");
        at("2030-03-04T10:20:00.000Z");
        const s2 = await recordSummed(HOURLY_FIXABLE_ALERT, ada.id, "s2");

        at("2030-03-04T10:40:00.000Z");
        fixedSubjects.add("s1");
        expect((await storedTimes(s1)).fixed).toBe(false);

        const result = await runAt("2030-03-04T11:01:30.000Z");
        expect(result.failed).toBe(0);
        expect(mails()).toEqual([
          {
            to: ada.email,
            subject: "Hourly fixable alert: 1 new between 10:00 and 11:00 UTC",
            items: ["s2"],
          },
        ]);
        expect((await storedTimes(s1)).fixed).toBe(true);
        expect((await storedTimes(s2)).fixed).toBe(false);
        await expectAllDone();
      });
    });

    describe("the window a notice is summed up in", () => {
      // Proves a notice is in the window it was last reported anew in: an
      // alert told in the 10:00 summary, then read and fixed, is reported
      // again with changed data at 15:00, which makes it unread and open, and
      // so it is sent once more, in exactly one summary of the 15:00 hour.
      // A changed repeat its kind finds the same problem (`quietRepeat`) at
      // 15:00 moves nothing and queues nothing, and no second summary of it
      // goes. Without the repeat's own queue, the 15:00 hour would have no
      // job at all and send nothing.
      it("sends one more summary for the hour an alert is reported anew in, and none for a quiet repeat", async () => {
        const { service, ada } = await boot(dialect);
        at("2030-03-04T10:05:00.000Z");
        const loud = await recordSummed(HOURLY_ALERT, ada.id, "Queue stuck");
        const quiet = await recordSummed(
          HOURLY_QUIET_ALERT,
          ada.id,
          "Disk nearly full"
        );

        await runAt("2030-03-04T11:01:30.000Z");
        expect(mails()).toEqual(
          sorted([
            {
              to: ada.email,
              subject: "Hourly alert: 1 new between 10:00 and 11:00 UTC",
              items: ["Queue stuck"],
            },
            {
              to: ada.email,
              subject: "Hourly quiet alert: 1 new between 10:00 and 11:00 UTC",
              items: ["Disk nearly full"],
            },
          ])
        );

        // Read, then fixed: the repeat below must clear both.
        at("2030-03-04T12:00:00.000Z");
        expect(await service.markRead({ userId: ada.id, ids: [loud] })).toBe(1);
        at("2030-03-04T12:30:00.000Z");
        expect(
          await service.resolve({
            kind: HOURLY_ALERT,
            subjectId: "Queue stuck",
          })
        ).toBe(1);
        expect(await storedTimes(loud)).toMatchObject({
          updatedAt: "2030-03-04T10:05:00.000Z",
          read: true,
          fixed: true,
        });

        at("2030-03-04T15:00:00.000Z");
        expect(
          await report(HOURLY_ALERT, ada.id, "Queue stuck", "Queue stuck again")
        ).toEqual({ created: false, id: loud, replaced: true });
        expect(await storedTimes(loud)).toEqual({
          updatedAt: "2030-03-04T15:00:00.000Z",
          read: false,
          done: false,
          fixed: false,
        });
        // The quiet one: still open, so its changed repeat only rewrites it.
        expect(
          await report(
            HOURLY_QUIET_ALERT,
            ada.id,
            "Disk nearly full",
            "Disk still nearly full"
          )
        ).toEqual({ created: false, id: quiet });
        expect(await storedTimes(quiet)).toEqual({
          updatedAt: "2030-03-04T10:05:00.000Z",
          read: false,
          done: false,
          fixed: false,
        });

        // One job more, for the loud alert's 15:00 hour, and none for the
        // quiet one.
        const later = (await jobsOf(NOTICE_SUMMARY_EMAIL_JOB)).filter(
          job => job.input.windowStart !== "2030-03-04T10:00:00.000Z"
        );
        expect(later.map(job => job.input)).toEqual([
          {
            userId: ada.id,
            kind: HOURLY_ALERT.key,
            windowStart: "2030-03-04T15:00:00.000Z",
            windowEnd: "2030-03-04T16:00:00.000Z",
            zone: null,
            utcFallback: false,
          },
        ]);
        expect(later[0]?.runAt?.toISOString()).toBe("2030-03-04T16:01:00.000Z");

        await runAt("2030-03-04T16:01:30.000Z");
        await runAt("2030-03-04T18:00:00.000Z");
        expect(mails()).toEqual(
          sorted([
            {
              to: ada.email,
              subject: "Hourly alert: 1 new between 10:00 and 11:00 UTC",
              items: ["Queue stuck"],
            },
            {
              to: ada.email,
              subject: "Hourly alert: 1 new between 15:00 and 16:00 UTC",
              items: ["Queue stuck again"],
            },
            {
              to: ada.email,
              subject: "Hourly quiet alert: 1 new between 10:00 and 11:00 UTC",
              items: ["Disk nearly full"],
            },
          ])
        );
        await expectAllDone();
      });

      // Proves which marks move a notice's `updatedAt`, and so its window:
      // reading it, making it unread and marking it Done leave it where it
      // was recorded; bringing it back from Done sets it to that moment.
      it("keeps updatedAt on read, unread and Done, and moves it to now on Undone", async () => {
        const { service, ada } = await boot(dialect);
        at("2030-03-04T10:05:00.000Z");
        const id = await recordSummed(HOURLY, ada.id, "Marked one");
        const recorded = "2030-03-04T10:05:00.000Z";
        expect((await storedTimes(id)).updatedAt).toBe(recorded);

        at("2030-03-04T10:20:00.000Z");
        expect(await service.markRead({ userId: ada.id, ids: [id] })).toBe(1);
        expect(await storedTimes(id)).toMatchObject({
          updatedAt: recorded,
          read: true,
        });

        at("2030-03-04T10:25:00.000Z");
        expect(await service.markUnread({ userId: ada.id, ids: [id] })).toBe(1);
        expect(await storedTimes(id)).toMatchObject({
          updatedAt: recorded,
          read: false,
        });

        at("2030-03-04T10:30:00.000Z");
        expect(await service.markDone({ userId: ada.id, ids: [id] })).toBe(1);
        expect(await storedTimes(id)).toMatchObject({
          updatedAt: recorded,
          done: true,
        });

        at("2030-03-04T13:20:00.000Z");
        expect(await service.markUndone({ userId: ada.id, ids: [id] })).toBe(1);
        expect(await storedTimes(id)).toMatchObject({
          updatedAt: "2030-03-04T13:20:00.000Z",
          done: false,
        });
      });

      // Proves the consequence: an unread notice marked Done in its own hour
      // is left out of that hour's summary, and brought back in a later hour
      // it is in that later hour's window. Ada's later hour has a summary
      // going, queued by another notice recorded in it before hers is brought
      // back, and lists it; Bea's has none, and bringing a notice back queues
      // no summary of its own, so nothing is sent for hers.
      it("lists a notice brought back from Done in a later hour's summary only when that hour has one going", async () => {
        const { service, ada, bea } = await boot(dialect);
        at("2030-03-04T10:05:00.000Z");
        const adaFiled = await recordSummed(HOURLY, ada.id, "Ada filed away");
        const beaFiled = await recordSummed(HOURLY, bea.id, "Bea filed away");
        at("2030-03-04T10:30:00.000Z");
        expect(
          await service.markDone({ userId: ada.id, ids: [adaFiled] })
        ).toBe(1);
        expect(
          await service.markDone({ userId: bea.id, ids: [beaFiled] })
        ).toBe(1);

        // Both were Done when their hour's summary went.
        await runAt("2030-03-04T11:01:30.000Z");
        expect(mails()).toEqual([]);

        at("2030-03-04T13:10:00.000Z");
        await recordSummed(HOURLY, ada.id, "Ada later");
        at("2030-03-04T13:20:00.000Z");
        expect(
          await service.markUndone({ userId: ada.id, ids: [adaFiled] })
        ).toBe(1);
        expect(
          await service.markUndone({ userId: bea.id, ids: [beaFiled] })
        ).toBe(1);

        // The 13:00 hour has Ada's job only.
        const hour = (await jobsOf(NOTICE_SUMMARY_EMAIL_JOB)).filter(
          job => job.input.windowStart === "2030-03-04T13:00:00.000Z"
        );
        expect(hour.map(job => job.input.userId)).toEqual([ada.id]);

        await runAt("2030-03-04T14:01:30.000Z");
        await runAt("2030-03-04T18:00:00.000Z");
        expect(mails()).toEqual([
          {
            to: ada.email,
            subject: "Hourly: 2 new between 13:00 and 14:00 UTC",
            items: ["Ada later", "Ada filed away"],
          },
        ]);
        await expectAllDone();
      });

      // Proves a notice brought back from Done does not stand for the hour's
      // first notice: it queued nothing, so a notice recorded after it in the
      // same hour still queues the hour's summary, which lists both.
      it("still sums up an hour whose first notice in it was brought back from Done", async () => {
        const { service, ada } = await boot(dialect);
        at("2030-03-04T10:05:00.000Z");
        const filed = await recordSummed(HOURLY, ada.id, "Ada filed away");
        at("2030-03-04T10:30:00.000Z");
        expect(await service.markDone({ userId: ada.id, ids: [filed] })).toBe(
          1
        );
        await runAt("2030-03-04T11:01:30.000Z");
        expect(mails()).toEqual([]);

        at("2030-03-04T13:20:00.000Z");
        expect(await service.markUndone({ userId: ada.id, ids: [filed] })).toBe(
          1
        );
        at("2030-03-04T13:40:00.000Z");
        await recordSummed(HOURLY, ada.id, "Ada later");

        const hour = (await jobsOf(NOTICE_SUMMARY_EMAIL_JOB)).filter(
          job => job.input.windowStart === "2030-03-04T13:00:00.000Z"
        );
        expect(hour.map(job => job.input.userId)).toEqual([ada.id]);

        await runAt("2030-03-04T14:01:30.000Z");
        expect(mails()).toEqual([
          {
            to: ada.email,
            subject: "Hourly: 2 new between 13:00 and 14:00 UTC",
            items: ["Ada filed away", "Ada later"],
          },
        ]);
        await expectAllDone();
      });
    });

    describe("summed up daily", () => {
      // Proves a site with no zone set sums up by the UTC day: one email per
      // day, each only once its day is over, each listing only its own day's
      // notices and saying its day is UTC's.
      it("sends one email per UTC day, each after its day ends", async () => {
        const { ada } = await boot(dialect);
        expect(await configuredTimezone()).toBeNull();
        at("2030-03-04T10:00:00.000Z");
        await recordSummed(DAILY, ada.id, "Monday morning");
        at("2030-03-04T23:30:00.000Z");
        await recordSummed(DAILY, ada.id, "Monday night");

        // A daily notice always queues its day's job: two jobs, one window.
        const monday = await jobsOf(NOTICE_SUMMARY_EMAIL_JOB);
        expect(monday).toHaveLength(2);
        for (const job of monday) {
          expect(job.input).toMatchObject({
            windowStart: "2030-03-04T00:00:00.000Z",
            windowEnd: "2030-03-05T00:00:00.000Z",
            zone: "UTC",
            utcFallback: true,
          });
          expect(job.runAt?.toISOString()).toBe("2030-03-05T00:01:00.000Z");
        }

        await runAt("2030-03-05T00:00:30.000Z");
        expect(mails()).toEqual([]);
        await runAt("2030-03-05T00:01:30.000Z");
        expect(mails()).toEqual([
          {
            to: ada.email,
            subject: "Daily: 2 new on March 4 (UTC)",
            items: ["Monday morning", "Monday night"],
          },
        ]);

        at("2030-03-05T09:00:00.000Z");
        await recordSummed(DAILY, ada.id, "Tuesday");
        const jobs = await jobsOf(NOTICE_SUMMARY_EMAIL_JOB);
        expect(jobs).toHaveLength(3);
        expect(
          jobs
            .filter(job => job.input.windowStart === "2030-03-05T00:00:00.000Z")
            .map(job => job.runAt?.toISOString())
        ).toEqual(["2030-03-06T00:01:00.000Z"]);

        await runAt("2030-03-05T23:59:00.000Z");
        expect(mails()).toHaveLength(1);
        await runAt("2030-03-06T00:01:30.000Z");
        expect(mails()).toEqual(
          sorted([
            {
              to: ada.email,
              subject: "Daily: 2 new on March 4 (UTC)",
              items: ["Monday morning", "Monday night"],
            },
            {
              to: ada.email,
              subject: "Daily: 1 new on March 5 (UTC)",
              items: ["Tuesday"],
            },
          ])
        );
        await expectAllDone();
      });

      // Proves a day in the site's zone is its local day even when its clocks
      // go back: America/New_York's 3 November 2030 runs 25 hours, from 04:00
      // to 05:00 the next day in UTC, so notices at 00:30 and 23:30 local time
      // are one summary, sent after the 25th hour, naming no UTC. A 24-hour day
      // from midnight, or the UTC day, splits them into two.
      it("sums up the site zone's day, across a clock change, in one email", async () => {
        const { settings, ada } = await boot(dialect);
        await settings.updateSettings({ timezone: "America/New_York" });
        expect(await configuredTimezone()).toBe("America/New_York");

        // 00:30 EDT on 3 November.
        at("2030-11-03T04:30:00.000Z");
        await recordSummed(DAILY, ada.id, "Early that day");
        // 23:30 EST the same day, after the clocks went back.
        at("2030-11-04T04:30:00.000Z");
        await recordSummed(DAILY, ada.id, "Late that day");

        // Each notice queued the same 25-hour day's job.
        const jobs = await jobsOf(NOTICE_SUMMARY_EMAIL_JOB);
        expect(jobs).toHaveLength(2);
        for (const job of jobs) {
          expect(job.input).toMatchObject({
            windowStart: "2030-11-03T04:00:00.000Z",
            windowEnd: "2030-11-04T05:00:00.000Z",
            zone: "America/New_York",
            utcFallback: false,
          });
          expect(job.runAt?.toISOString()).toBe("2030-11-04T05:01:00.000Z");
        }

        await runAt("2030-11-04T05:00:30.000Z");
        expect(mails()).toEqual([]);
        await runAt("2030-11-04T05:01:30.000Z");
        expect(mails()).toEqual([
          {
            to: ada.email,
            subject: "Daily: 2 new on November 3",
            items: ["Early that day", "Late that day"],
          },
        ]);
        expect(mails()[0]?.subject).not.toContain("UTC");
        await expectAllDone();
      });

      // Proves a notice recorded after the site's zone changed queues the new
      // zone's day and is told there, each day's summary going once. Its
      // instant lies inside the old zone's day as well, and a summary reads
      // its day's time span, so on the day the zone changes it is listed in
      // both days' summaries: told twice at most, never lost.
      it("tells a notice recorded after a zone change in the new zone's day, at most twice on that day", async () => {
        const { settings, ada } = await boot(dialect);
        await settings.updateSettings({ timezone: "Asia/Tokyo" });
        // 11:00 on 15 January in Tokyo: that day is 14 Jan 15:00 to 15 Jan
        // 15:00 UTC.
        at("2030-01-15T02:00:00.000Z");
        await recordSummed(DAILY, ada.id, "Before the change");

        await settings.updateSettings({ timezone: "America/Los_Angeles" });
        // 01:00 on 15 January in Los Angeles: that day is 15 Jan 08:00 to 16
        // Jan 08:00 UTC.
        at("2030-01-15T09:00:00.000Z");
        await recordSummed(DAILY, ada.id, "After the change");

        const jobs = await jobsOf(NOTICE_SUMMARY_EMAIL_JOB);
        expect(
          jobs.map(job => [job.input.zone, job.input.windowStart])
        ).toEqual([
          ["Asia/Tokyo", "2030-01-14T15:00:00.000Z"],
          ["America/Los_Angeles", "2030-01-15T08:00:00.000Z"],
        ]);

        await runAt("2030-01-15T15:02:00.000Z");
        expect(mails()).toEqual([
          {
            to: ada.email,
            subject: "Daily: 2 new on January 15",
            items: ["Before the change", "After the change"],
          },
        ]);
        await runAt("2030-01-16T08:02:00.000Z");
        // Tokyo's day, then Los Angeles's, which lists the later notice alone.
        expect(mails().map(mail => mail.items)).toEqual(
          expect.arrayContaining([
            ["Before the change", "After the change"],
            ["After the change"],
          ])
        );
        expect(mails()).toHaveLength(2);
        expect([...listedCounts()].sort()).toEqual([
          ["After the change", 2],
          ["Before the change", 1],
        ]);
        await expectAllDone();
      });

      // Proves a notice recorded after a zone change is told even when its
      // new-zone day already holds a notice recorded under the old zone: that
      // earlier notice queued the old zone's day, which ends before this one
      // was recorded, so the new day has a job of its own. None is lost; the
      // old-zone notice, inside both days, is listed in both.
      it("tells a notice whose new-zone day began under the old zone", async () => {
        const { settings, ada } = await boot(dialect);
        await settings.updateSettings({ timezone: "Asia/Tokyo" });
        // 19:00 on 15 January in Tokyo: that day ends 15 Jan 15:00 UTC.
        at("2030-01-15T10:00:00.000Z");
        await recordSummed(DAILY, ada.id, "Under Tokyo");

        await settings.updateSettings({ timezone: "America/Los_Angeles" });
        // 08:00 on 15 January in Los Angeles: that day is 15 Jan 08:00 to 16
        // Jan 08:00 UTC, and holds the Tokyo notice's instant too.
        at("2030-01-15T16:00:00.000Z");
        await recordSummed(DAILY, ada.id, "Under Los Angeles");

        await runAt("2030-01-16T08:02:00.000Z");
        expect([...listedCounts()].sort()).toEqual([
          ["Under Los Angeles", 1],
          ["Under Tokyo", 2],
        ]);
        await expectAllDone();
      });
    });

    describe("a summary window's jobs", () => {
      // Proves the summary reads its window, not the notice that queued it:
      // with that first notice erased before the window ends, the later one
      // is still sent, in exactly one email, from the one job.
      it("still sends the window once its first notice is erased", async () => {
        const { t, ada } = await boot(dialect);
        at("2030-03-04T10:05:00.000Z");
        const first = await recordSummed(HOURLY, ada.id, "Erased one");
        at("2030-03-04T10:20:00.000Z");
        await recordSummed(HOURLY, ada.id, "Kept one");
        // The later notice found the first and queued nothing.
        expect(await jobsOf(NOTICE_SUMMARY_EMAIL_JOB)).toHaveLength(1);

        at("2030-03-04T10:40:00.000Z");
        expect(
          await t.adapter.delete(NOTICES_TABLE, {
            and: [{ column: "id", op: "=", value: first }],
          })
        ).toBe(1);

        await runAt("2030-03-04T11:01:30.000Z");
        expect(mails()).toEqual([
          {
            to: ada.email,
            subject: "Hourly: 1 new between 10:00 and 11:00 UTC",
            items: ["Kept one"],
          },
        ]);
        await expectAllDone();
      });

      // Proves a notice recorded after the window's first one was erased
      // queues a job of its own, so the window still has one, and the two
      // jobs of the window send one email between them.
      it("queues again when the first notice is erased before the next records, and sends once", async () => {
        const { t, ada } = await boot(dialect);
        at("2030-03-04T10:05:00.000Z");
        const first = await recordSummed(HOURLY, ada.id, "Erased one");
        at("2030-03-04T10:10:00.000Z");
        expect(
          await t.adapter.delete(NOTICES_TABLE, {
            and: [{ column: "id", op: "=", value: first }],
          })
        ).toBe(1);
        at("2030-03-04T10:20:00.000Z");
        await recordSummed(HOURLY, ada.id, "Kept one");

        const jobs = await jobsOf(NOTICE_SUMMARY_EMAIL_JOB);
        expect(jobs).toHaveLength(2);
        expect(jobs[0]?.input).toEqual(jobs[1]?.input);

        const result = await runAt("2030-03-04T11:01:30.000Z");
        expect(result.failed).toBe(0);
        expect(mails()).toEqual([
          {
            to: ada.email,
            subject: "Hourly: 1 new between 10:00 and 11:00 UTC",
            items: ["Kept one"],
          },
        ]);
        await expectAllDone();
      });

      // Proves two jobs queued for one window, as two notices recorded at
      // once can, send one email: the second finds the window's key already
      // sent with the same message.
      it("sends one email for two jobs of one window", async () => {
        const { t, ada } = await boot(dialect);
        const recordedAt = at("2030-03-04T10:05:00.000Z");
        const id = await recordSummed(HOURLY, ada.id, "Raced one");
        // The race's second queue: no earlier notice in the window to defer to.
        await queueNoticeSummary(t.adapter as unknown as NoticesDb, {
          kind: HOURLY,
          userId: ada.id,
          id,
          recordedAt,
        });
        const [one, two, ...more] = await jobsOf(NOTICE_SUMMARY_EMAIL_JOB);
        expect(more).toEqual([]);
        expect(one?.input).toEqual(two?.input);

        await runOneAt(one!.id, "2030-03-04T11:01:30.000Z");
        await runOneAt(two!.id, "2030-03-04T11:02:00.000Z");
        expect(mails()).toEqual([
          {
            to: ada.email,
            subject: "Hourly: 1 new between 10:00 and 11:00 UTC",
            items: ["Raced one"],
          },
        ]);
        await expectAllDone();
      });

      // Proves the second job of a window, run after a notice the first one
      // sent was read, sends what is still unread and does not fail: its
      // message differs, so it goes under a key of its own. The person gets
      // two summaries, never more, and the second names only the unread one.
      it("sends a second job's summary of what is still unread when the window changed after the first sent", async () => {
        const { t, service, ada } = await boot(dialect);
        const recordedAt = at("2030-03-04T10:05:00.000Z");
        const id = await recordSummed(HOURLY, ada.id, "Raced one");
        at("2030-03-04T10:06:00.000Z");
        await recordSummed(HOURLY, ada.id, "Raced two");
        await queueNoticeSummary(t.adapter as unknown as NoticesDb, {
          kind: HOURLY,
          userId: ada.id,
          id,
          recordedAt,
        });
        const [one, two] = await jobsOf(NOTICE_SUMMARY_EMAIL_JOB);

        await runOneAt(one!.id, "2030-03-04T11:01:30.000Z");
        expect(mails()).toHaveLength(1);
        expect(await service.markRead({ userId: ada.id, ids: [id] })).toBe(1);
        const second = await runOneAt(two!.id, "2030-03-04T11:02:00.000Z");
        expect(second).toMatchObject({ claimed: 1, done: 1, failed: 0 });
        expect(mails()).toEqual(
          sorted([
            {
              to: ada.email,
              subject: "Hourly: 2 new between 10:00 and 11:00 UTC",
              items: ["Raced one", "Raced two"],
            },
            {
              to: ada.email,
              subject: "Hourly: 1 new between 10:00 and 11:00 UTC",
              items: ["Raced two"],
            },
          ])
        );
        await expectAllDone();
      });

      // Proves an attempt that failed at the provider never keeps the
      // window's summary from going, even when what the window holds changed
      // before the retry: the retry's message, without the notice read in
      // between, goes under its own key and is sent once, listing only what
      // is still unread, and the job ends done. Were the retry sent under
      // the failed attempt's key, the claim, holding the first message,
      // would refuse a different one, and the window would send nothing.
      it("sends the window's summary on a retry after a failed attempt, when a notice was read in between", async () => {
        const { service, ada } = await boot(dialect);
        at("2030-03-04T10:05:00.000Z");
        const first = await recordSummed(HOURLY, ada.id, "Item A");
        at("2030-03-04T10:20:00.000Z");
        await recordSummed(HOURLY, ada.id, "Item B");
        at("2030-03-04T10:40:00.000Z");
        await recordSummed(HOURLY, ada.id, "Item C");
        const [job, ...others] = await jobsOf(NOTICE_SUMMARY_EMAIL_JOB);
        expect(others).toEqual([]);

        // The provider is down for the first attempt.
        outage.next = 1;
        const failed = await runAt("2030-03-04T11:01:30.000Z");
        expect(failed).toMatchObject({
          claimed: 1,
          retried: 1,
          done: 0,
          failed: 0,
        });
        // The attempt reached the provider, with all three, and nothing went.
        expect(
          refused.map(message =>
            [...message.html.matchAll(/<li[^>]*>([^<]*)<\/li>/g)].map(
              match => match[1]
            )
          )
        ).toEqual([["Item A", "Item B", "Item C"]]);
        expect(mails()).toEqual([]);
        const waiting = (await jobsOf(NOTICE_SUMMARY_EMAIL_JOB))[0];
        expect(waiting?.id).toBe(job?.id);
        expect(waiting?.state).toBe("pending");
        expect(waiting?.lastError).not.toBeNull();

        at("2030-03-04T11:02:00.000Z");
        expect(await service.markRead({ userId: ada.id, ids: [first] })).toBe(
          1
        );

        // Past the first retry's backoff, which is at most a second.
        const retried = await runAt("2030-03-04T11:05:00.000Z");
        expect(retried).toMatchObject({ claimed: 1, done: 1, failed: 0 });
        expect(mails()).toEqual([
          {
            to: ada.email,
            subject: "Hourly: 2 new between 10:00 and 11:00 UTC",
            items: ["Item B", "Item C"],
          },
        ]);
        await runAt("2030-03-04T13:00:00.000Z");
        expect(mails()).toHaveLength(1);
        expect(refused).toHaveLength(1);
        await expectAllDone();
      });
    });

    describe("a site that sends no email", () => {
      /** One notice of each queued timing for one person, then a run past them all. */
      async function everyTiming(s: Site): Promise<RunJobsResult> {
        at("2030-03-04T10:05:00.000Z");
        await recordQueued(CRITICAL_NOW, s.ada.id, "At once");
        await recordQueued(IF_UNREAD, s.ada.id, "If unread");
        await recordSummed(HOURLY, s.ada.id, "Hourly one");
        expect(await jobsOf(TEST_EMAIL.slug)).toHaveLength(2);
        expect(await jobsOf(NOTICE_SUMMARY_EMAIL_JOB)).toHaveLength(1);
        return runAt("2030-03-04T12:00:00.000Z");
      }

      // Proves that with no send service at all, an immediate, an if-unread
      // and an hourly email each send nothing and their jobs end done.
      it("sends nothing, and fails no job, without a send service", async () => {
        const s = await boot(dialect);
        sending.none = true;
        const result = await everyTiming(s);
        expect(result.failed).toBe(0);
        expect(mails()).toEqual([]);
        await expectAllDone();
      });

      // Proves the same with the send service registered and no provider set
      // up: it says it is not configured, and nothing is attempted.
      it("sends nothing, and fails no job, with no provider set up", async () => {
        const s = await boot(dialect, { provider: false });
        expect(
          await container.get<EmailService>("emailService").isConfigured()
        ).toBe(false);
        const result = await everyTiming(s);
        expect(result.failed).toBe(0);
        expect(mails()).toEqual([]);
        await expectAllDone();
      });
    });

    describe("core's abandoned plugin event alert", () => {
      /** The site, with a booted plugin whose deliveries can be given up on. */
      async function withPlugin(): Promise<Site> {
        const s = await boot(dialect, { plugins: [billingPlugin().plugin] });
        await seedPermissionsAndRolePresets();
        // The alert goes to super admins; the first account is one, and the
        // second is not, so exactly one person is told.
        expect(await isSuperAdmin(s.ada.id)).toBe(true);
        expect(await isSuperAdmin(s.bea.id)).toBe(false);
        return s;
      }

      /**
       * Three of the plugin's deliveries given up on within one clock hour:
       * each stored as failed, as core leaves a delivery it gave up on, so
       * the kind's own check finds the problem still standing when the
       * summary settles the person's alerts before it goes.
       */
      async function threeGivenUp(): Promise<void> {
        const alerts = abandonedDeliveryAlerts();
        for (const [id, iso] of [
          ["delivery-1", "2030-03-04T10:05:00.000Z"],
          ["delivery-2", "2030-03-04T10:20:00.000Z"],
          ["delivery-3", "2030-03-04T10:40:00.000Z"],
        ] as const) {
          await site().t.adapter.insert("nextly_plugin_event_deliveries", {
            id,
            event_id: `event-${id}`,
            subscriber: `${BILLING_PLUGIN}:invoice-settled`,
            subscriber_key: `${BILLING_PLUGIN}:invoice-settled`,
            status: "failed",
            attempt_count: 5,
            next_attempt_at: new Date(iso),
            created_at: new Date(iso),
            finished_at: new Date(iso),
          });
          await alerts.failed({
            id,
            subscriber: `${BILLING_PLUGIN}:invoice-settled`,
            failedAt: at(iso),
          });
        }
        // Positive control: each give-up was recorded, for the super admin.
        const rows = await site().t.adapter.select<{ userId: unknown }>(
          NOTICES_TABLE,
          {
            columns: ["userId"],
            where: {
              and: [
                {
                  column: "kind",
                  op: "=",
                  value: PLUGIN_EVENT_ABANDONED_NOTICE.key,
                },
              ],
            },
          }
        );
        expect(rows.map(row => String(row.userId))).toEqual([
          site().ada.id,
          site().ada.id,
          site().ada.id,
        ]);
      }

      // Proves the real kind is summed up hourly: with the person's Email on,
      // the hour's give-ups make one job and one email listing all three.
      it("sends one summary of the hour's give-ups to a person who turned its Email on", async () => {
        const s = await withPlugin();
        await s.service.updateSetting(
          s.ada.id,
          PLUGIN_EVENT_ABANDONED_NOTICE.key,
          { email: true }
        );
        await threeGivenUp();
        const jobs = await jobsOf(NOTICE_SUMMARY_EMAIL_JOB);
        expect(jobs).toHaveLength(1);
        expect(jobs[0]?.runAt?.toISOString()).toBe("2030-03-04T11:01:00.000Z");

        const result = await runAt("2030-03-04T11:01:30.000Z");
        expect(result.failed).toBe(0);
        expect(mails()).toEqual([
          {
            to: s.ada.email,
            subject:
              "Plugin event abandoned: 3 new between 10:00 and 11:00 UTC",
            items: [
              "An event to the Billing plugin was abandoned",
              "An event to the Billing plugin was abandoned",
              "An event to the Billing plugin was abandoned",
            ],
          },
        ]);
        await expectAllDone();
      });

      // Proves its email is off by default: the same hour sends nothing, and
      // its summary job ends done.
      it("sends nothing by default", async () => {
        await withPlugin();
        await threeGivenUp();
        const result = await runAt("2030-03-04T11:01:30.000Z");
        expect(result.failed).toBe(0);
        expect(mails()).toEqual([]);
        await expectAllDone();
      });
    });
  }
);
