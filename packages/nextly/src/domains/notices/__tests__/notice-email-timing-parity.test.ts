/**
 * The words beside a kind's Email switch and when its email actually goes
 * agree, for every core kind: the settings read answers from the kind's
 * declaration, and each area's own recording is run as it runs in the app,
 * with the jobs it queues observed rather than rebuilt here.
 *
 * Each kind is recorded the way its area records it, on a fake database that
 * keeps what is written: a workflow's notice through the workflow's telling
 * (`tellNamedPeople`, which records the notice and queues its email), a
 * release's through the releases repository itself, both ways it tells
 * anyone (its creator, by the stop or the overdue pass, and its publishers, by
 * the job the first queues), and every other kind through the notices service
 * alone, which is where a summed-up kind's summary is queued. A plugin's kind
 * goes through the plugins' enqueue.
 */
import { z } from "zod";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { NOTICES_TABLE } from "../../../schemas/notices/table-name";
import { API_KEY_EXPIRY_NOTICE } from "../../auth/api-key-expiry-notice";
import { INVITE_ACCEPTED_NOTICE } from "../../auth/invite-accepted-notice";
import { DOCUMENT_TAKEOVER_NOTICE } from "../../document-lock/takeover-notice";
import { EMAIL_NOT_SENDING_NOTICE } from "../../email/email-not-sending";
import { TRANSLATION_OUT_OF_DATE_NOTICE } from "../../i18n/translation-out-of-date-notice";
import { JOB_FAILED_NOTICE } from "../../jobs/job-failed-notice";
import type { JobContext } from "../../jobs/job-registry";
import { JOBS_TABLE } from "../../jobs/jobs-table";
import { PLUGIN_EVENT_ABANDONED_NOTICE } from "../../plugin-events/delivery-abandoned-notice";
import {
  enqueueReleaseNoticeEmail,
  RELEASE_NOTICE_EMAIL_JOB,
} from "../../releases/release-notice-email";
import { RELEASE_OVERDUE_NOTICE } from "../../releases/release-overdue-notice";
import {
  createReleasePublisherAlertsJob,
  RELEASE_PUBLISHER_ALERTS_JOB,
  type ReleasePublisherAlertsInput,
} from "../../releases/release-publisher-alerts";
import { RELEASE_STOPPED_NOTICE } from "../../releases/release-stopped-notice";
import { RELEASES_TABLE } from "../../releases/release-tables";
import {
  ReleasesRepository,
  type ReleasesDbApi,
} from "../../releases/releases-repository";
import { WEBHOOK_DELIVERY_FAILED_NOTICE } from "../../webhooks/delivery-failed-notice";
import {
  tellNamedPeople,
  type NamedNotice,
  type NoticeTelling,
} from "../../workflows/workflow-notice-recording";
import {
  WORKFLOW_APPROVED_NOTICE,
  WORKFLOW_ASSIGNED_NOTICE,
  WORKFLOW_CHANGES_REQUESTED_NOTICE,
  WORKFLOW_NOTICE_EMAIL_JOB,
  WORKFLOW_NOTICE_KINDS,
} from "../../workflows/workflow-notices";
import { NOTICE_EMAIL_UNREAD_DELAY_MS } from "../notice-email";
import {
  clearNoticeKindsForTests,
  definePluginNoticeKind,
  registerNoticeKind,
  type NoticeKind,
} from "../notice-kinds";
import { NoticeSettings, type NoticeSettingsDb } from "../notice-settings";
import {
  NOTICE_SUMMARY_EMAIL_JOB,
  NOTICE_SUMMARY_SEND_DELAY_MS,
  noticeSummaryWindow,
} from "../notice-summary-queue";
import { NoticesService, type NoticesWriter } from "../notices-service";
import {
  enqueuePluginNoticeEmail,
  PLUGIN_NOTICE_EMAIL_JOB,
} from "../plugin-notice-email";
import { SCHEDULED_WORK_NOTICE } from "../scheduled-work-notice";
import { WEBHOOK_DISABLED_NOTICE } from "../webhook-disabled-notice";

/** Every kind core declares, as its areas register them. */
const CORE_KINDS: NoticeKind<unknown>[] = [
  RELEASE_STOPPED_NOTICE,
  RELEASE_OVERDUE_NOTICE,
  WEBHOOK_DISABLED_NOTICE,
  SCHEDULED_WORK_NOTICE,
  JOB_FAILED_NOTICE,
  WEBHOOK_DELIVERY_FAILED_NOTICE,
  PLUGIN_EVENT_ABANDONED_NOTICE,
  API_KEY_EXPIRY_NOTICE,
  INVITE_ACCEPTED_NOTICE,
  DOCUMENT_TAKEOVER_NOTICE,
  EMAIL_NOT_SENDING_NOTICE,
  TRANSLATION_OUT_OF_DATE_NOTICE,
  ...WORKFLOW_NOTICE_KINDS,
] as NoticeKind<unknown>[];

const NOW = new Date("2026-12-10T10:17:00.000Z");

/** The one person every notice here is for. */
const PERSON = "019b0000-0000-7000-8000-0000000000a1";

/** The one release the releases' kinds are about. */
const RELEASE = "019b0000-0000-7000-8000-0000000000b1";

/**
 * The release as every read of it answers: scheduled, made by {@link PERSON}.
 * Every read of it is given the whole row, whatever columns it asked for.
 */
const RELEASE_ROW = {
  id: RELEASE,
  revision: 3,
  kind: "release",
  state: "scheduled",
  title: "Spring launch",
  createdBy: PERSON,
  timezone: null,
  scheduledAt: NOW,
};

/** A snapshot each kind's schema accepts, for the kinds recorded through the notices service. */
const RECORDED_DATA: Record<string, unknown> = {
  [WEBHOOK_DISABLED_NOTICE.key]: {
    state: "failing",
    name: "Orders",
    host: "hooks.example.com",
    since: NOW.toISOString(),
    failures: 3,
  },
  [SCHEDULED_WORK_NOTICE.key]: {
    level: "late",
    lastPassStartedAt: null,
    missedReleases: 0,
    waitingEmails: 0,
  },
  [JOB_FAILED_NOTICE.key]: { slug: "reports:build", error: "Timed out" },
  [WEBHOOK_DELIVERY_FAILED_NOTICE.key]: {
    host: "hooks.example.com",
    problem: "exhausted",
  },
  [PLUGIN_EVENT_ABANDONED_NOTICE.key]: {
    plugin: "@acme/billing",
    label: "Billing",
  },
  [API_KEY_EXPIRY_NOTICE.key]: {
    name: "CI",
    expiresAt: NOW.toISOString(),
    stage: "3-days",
  },
  [INVITE_ACCEPTED_NOTICE.key]: {},
  [DOCUMENT_TAKEOVER_NOTICE.key]: { actor: null },
  [EMAIL_NOT_SENDING_NOTICE.key]: { band: "some", since: NOW.toISOString() },
  [TRANSLATION_OUT_OF_DATE_NOTICE.key]: {
    locale: "ur",
    source: "en",
    behind: "d1",
  },
};

/** The workflow trigger that tells a person each workflow kind. */
const WORKFLOW_TRIGGER: Record<string, NamedNotice["trigger"]> = {
  [WORKFLOW_ASSIGNED_NOTICE.key]: "assigned",
  [WORKFLOW_APPROVED_NOTICE.key]: "approved",
  [WORKFLOW_CHANGES_REQUESTED_NOTICE.key]: "changesRequested",
};

/** The releases' kinds, told through the releases repository and emailed under its slug. */
const RELEASE_KEYS = new Set([
  RELEASE_STOPPED_NOTICE.key,
  RELEASE_OVERDUE_NOTICE.key,
]);

/**
 * Kinds whose email goes at once through their area's own send, straight to
 * the provider and never through the job queue: a disabled webhook's is the
 * switch-off's email, and scheduled work's is sent as its alert is made
 * (`email/scheduled-work-email`), since the queue it reports may be stopped.
 * Their sends are not run here; what is held is that their settings say "at
 * once", which is what those sends do, and that recording them queues nothing.
 */
const SENT_DIRECTLY = new Set([
  WEBHOOK_DISABLED_NOTICE.key,
  SCHEDULED_WORK_NOTICE.key,
]);

/** A settings table with nobody's choices in it: every kind at its defaults. */
const emptySettings: NoticeSettingsDb = {
  tableExists: async () => true,
  select: async <T>() => [] as T[],
  upsert: async <T>() => undefined as T,
  updateCount: async () => 0,
  delete: async () => 0,
};

/**
 * A database that keeps the notices and jobs written to it, and holds nothing
 * else but the person told and {@link RELEASE_ROW}: there is no earlier
 * notice, review state or site setting. A release's move matches its one row,
 * and its row locks are held by nobody else. Its transaction runs on itself.
 */
function recordingDb() {
  const jobs: Record<string, unknown>[] = [];
  const notices: Record<string, unknown>[] = [];
  const writer = {
    dialect: "postgresql" as const,
    tableExists: async () => true,
    select: async <T>(table: string): Promise<T[]> =>
      (table === "users"
        ? [{ id: PERSON }]
        : table === RELEASES_TABLE
          ? [RELEASE_ROW]
          : []) as unknown as T[],
    upsert: async <T>(table: string, row: Record<string, unknown>) => {
      if (table === NOTICES_TABLE) notices.push(row);
      // The row just made is the one that stands: a first write.
      return row as unknown as T;
    },
    insert: async (table: string, row: Record<string, unknown>) => {
      if (table === JOBS_TABLE) jobs.push(row);
      return [];
    },
    lockRow: async () => {},
    updateCount: async (table: string) => (table === RELEASES_TABLE ? 1 : 0),
    count: async () => 0,
    delete: async () => 0,
    getDrizzle: <T>(): T => {
      throw new Error("The recording database has no Drizzle database.");
    },
  };
  const db = {
    ...writer,
    transaction: async <T>(
      work: (tx: NoticesWriter) => Promise<T>
    ): Promise<T> => work(writer as never),
  };
  return { db, jobs, notices };
}

/** A notices service on `db`, past its table probe, as an area holds one. */
async function readyService(db: ReturnType<typeof recordingDb>["db"]) {
  const service = new NoticesService({ db: db as never });
  expect(await service.ready()).toBe(true);
  return service;
}

/** One way an area tells a person, on a recording of its own. */
type Telling = ReturnType<typeof recordingDb> & { way: string };

/** A releases repository on `db`, as the install wires it: {@link PERSON} may publish. */
function releasesOn(db: ReturnType<typeof recordingDb>["db"]) {
  return new ReleasesRepository(
    db as unknown as ReleasesDbApi,
    undefined,
    undefined,
    async () => [PERSON]
  );
}

/**
 * How the releases repository tells a release's creator of each kind: a stop
 * (`blockReleases`) for a stopped release, the drain's overdue pass
 * (`recordOverdueReleases`) for one that missed its time.
 */
const TELL_CREATOR: Record<
  string,
  (repository: ReleasesRepository) => Promise<unknown>
> = {
  [RELEASE_STOPPED_NOTICE.key]: async repository =>
    expect(
      await repository.blockReleases([{ id: RELEASE, scheduledAt: NOW }])
    ).toEqual([RELEASE]),
  [RELEASE_OVERDUE_NOTICE.key]: async repository =>
    expect(await repository.recordOverdueReleases(NOW)).toBe(1),
};

/**
 * A release's kind, both ways the releases repository tells anyone of it: its
 * creator, in the change's own transaction, then its publishers, by running
 * the publishers' job that change queued with the input it queued. Each on a
 * recording of its own, so each way's notice and email are its own.
 */
async function tellOfRelease(kind: NoticeKind<unknown>): Promise<Telling[]> {
  const creator = recordingDb();
  await TELL_CREATOR[kind.key](releasesOn(creator.db));
  // The change queued the publishers' job once; it is not an email, and is
  // run below as the jobs pass would run it.
  const fanOut = creator.jobs.filter(
    job => job.slug === RELEASE_PUBLISHER_ALERTS_JOB
  );
  expect(fanOut).toHaveLength(1);
  creator.jobs.splice(creator.jobs.indexOf(fanOut[0]), 1);

  const publishers = recordingDb();
  await createReleasePublisherAlertsJob(() =>
    releasesOn(publishers.db)
  ).handler(
    // The job's own guard reads the stored input before it tells anyone.
    fanOut[0].input as ReleasePublisherAlertsInput,
    {} as JobContext
  );
  return [
    { way: "the creator's", ...creator },
    { way: "the publishers'", ...publishers },
  ];
}

/**
 * Record one notice of `kind` as its area does: each way it tells a person,
 * with the notices and jobs that way wrote.
 */
async function recordAsItsAreaDoes(
  kind: NoticeKind<unknown>
): Promise<Telling[]> {
  if (RELEASE_KEYS.has(kind.key)) return tellOfRelease(kind);
  const recording = recordingDb();
  const service = await readyService(recording.db);
  const trigger = WORKFLOW_TRIGGER[kind.key];
  if (trigger !== undefined) {
    // The workflow's telling: records the notice and queues its email as the
    // trigger's kind says, on the move's transaction.
    const telling: NoticeTelling = {
      service,
      accountable: null,
      actor: null,
      actorUserId: undefined,
      sendsEmail: true,
      emails: new Map(),
      collections: new Map(),
    };
    await tellNamedPeople(recording.db as never, telling, [
      {
        trigger,
        userId: PERSON,
        document: { scopeKind: "collection", scopeSlug: "posts", entryId: "1" },
        workflow: "editorial",
        part: null,
        revision: 1,
        step: "Review",
        snapshot: { title: "Hello" },
        // A request for changes says what to change; the others keep none.
        ...(trigger === "changesRequested"
          ? { comment: "Shorten the intro." }
          : {}),
      },
    ]);
  } else {
    await service.record(
      {
        kind,
        userId: PERSON,
        subjectId: "subject-1",
        occurrence: "1",
        data: RECORDED_DATA[kind.key],
      },
      recording.db as never
    );
  }
  return [{ way: "its area's", ...recording }];
}

/** The kind's timing as a person's settings say it, at their defaults. */
async function settingTiming(kind: NoticeKind<unknown>) {
  const [setting] = await new NoticeSettings(emptySettings).list("alice", [
    // Its site switch reads other areas' state, which timing does not need.
    { ...kind, siteEmail: undefined } as NoticeKind<unknown>,
  ]);
  return setting.emailTiming;
}

/** The slug each area's per-item email is queued under. */
function itemJobSlug(kind: NoticeKind<unknown>): string | undefined {
  const workflow = WORKFLOW_TRIGGER[kind.key] !== undefined;
  if (workflow) return WORKFLOW_NOTICE_EMAIL_JOB;
  return RELEASE_KEYS.has(kind.key) ? RELEASE_NOTICE_EMAIL_JOB : undefined;
}

/** What the per-item enqueuers queue for `kind`, each on a fresh recording. */
async function perItemEnqueuersQueue(
  kind: NoticeKind<unknown>
): Promise<Record<string, unknown>[]> {
  const queued: Record<string, unknown>[] = [];
  const id = "019b0000-0000-7000-8000-000000000001";
  for (const enqueue of [enqueueReleaseNoticeEmail, enqueuePluginNoticeEmail]) {
    const recording = recordingDb();
    await enqueue(recording.db as never, kind, id, NOW);
    queued.push(...recording.jobs);
  }
  return queued;
}

describe("a kind's email timing, as the settings say it and as the email goes", () => {
  beforeAll(() => {
    // Records stamp the clock's time; the notice's window is read from it.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    for (const kind of CORE_KINDS) registerNoticeKind(kind);
  });

  afterAll(() => {
    clearNoticeKindsForTests();
    vi.useRealTimers();
  });

  it.each(CORE_KINDS.map(kind => [kind.key, kind] as const))(
    "agree for %s",
    async (_key, kind) => {
      // The words a person reads beside the switch, from the settings read.
      const timing = await settingTiming(kind);
      for (const { way, jobs, notices } of await recordAsItsAreaDoes(kind)) {
        // The recording reached the write: a kind that queues nothing does so
        // with its notice stored, not because nothing ran.
        expect(
          notices.map(row => row.kind),
          way
        ).toEqual([kind.key]);
        const summaries = jobs.filter(
          job => job.slug === NOTICE_SUMMARY_EMAIL_JOB
        );
        const items = jobs.filter(job => job.slug !== NOTICE_SUMMARY_EMAIL_JOB);
        switch (timing) {
          case null:
            expect(jobs, way).toEqual([]);
            // Nor does any area's own enqueue queue it.
            expect(await perItemEnqueuersQueue(kind)).toEqual([]);
            break;
          case "immediate":
            if (SENT_DIRECTLY.has(kind.key)) {
              expect(jobs, way).toEqual([]);
              break;
            }
            expect(
              items.map(job => [job.slug, job.run_at]),
              way
            ).toEqual([[itemJobSlug(kind), null]]);
            expect(summaries, way).toEqual([]);
            break;
          case "ifUnread":
            expect(
              items.map(job => [job.slug, job.run_at]),
              way
            ).toEqual([
              [
                itemJobSlug(kind),
                new Date(NOW.getTime() + NOTICE_EMAIL_UNREAD_DELAY_MS),
              ],
            ]);
            expect(summaries, way).toEqual([]);
            break;
          case "hourly":
          case "daily": {
            expect(items, way).toEqual([]);
            const window = noticeSummaryWindow(timing, NOW, null);
            expect(
              summaries.map(job => job.run_at),
              way
            ).toEqual([
              new Date(window.end.getTime() + NOTICE_SUMMARY_SEND_DELAY_MS),
            ]);
            break;
          }
        }
      }
    }
  );

  it("agree for a plugin's kind, through the plugins' enqueue", async () => {
    const plain = definePluginNoticeKind({
      key: "acme-billing.invoice-paid",
      intent: "activity",
      label: "Invoice paid",
      subjectType: "invoice",
      data: z.object({ number: z.string() }),
      render: data => ({ title: `Invoice ${data.number} was paid` }),
      audience: { action: "read", resource: "invoices" },
    }) as NoticeKind<unknown>;
    const never = definePluginNoticeKind({
      key: "acme-billing.invoice-synced",
      intent: "activity",
      label: "Invoice synced",
      subjectType: "invoice",
      data: z.object({ number: z.string() }),
      render: data => ({ title: `Invoice ${data.number} was synced` }),
      audience: { action: "read", resource: "invoices" },
      channels: { inApp: true, email: "never" },
    }) as NoticeKind<unknown>;
    const queued = async (kind: NoticeKind<unknown>) => {
      const recording = recordingDb();
      await enqueuePluginNoticeEmail(
        recording.db as never,
        kind,
        "019b0000-0000-7000-8000-000000000002",
        NOW
      );
      return recording.jobs.map(job => [job.slug, job.run_at]);
    };

    expect(await settingTiming(plain)).toBe("ifUnread");
    expect(await queued(plain)).toEqual([
      [
        PLUGIN_NOTICE_EMAIL_JOB,
        new Date(NOW.getTime() + NOTICE_EMAIL_UNREAD_DELAY_MS),
      ],
    ]);
    expect(await settingTiming(never)).toBeNull();
    expect(await queued(never)).toEqual([]);
  });

  it("covers every timing among core's kinds", async () => {
    const timings = new Set(
      (
        await new NoticeSettings(emptySettings).list(
          "alice",
          CORE_KINDS.map(
            kind => ({ ...kind, siteEmail: undefined }) as NoticeKind<unknown>
          )
        )
      ).map(setting => setting.emailTiming)
    );
    expect(timings).toEqual(
      new Set([null, "immediate", "ifUnread", "hourly", "daily"])
    );
  });
});
