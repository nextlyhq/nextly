/**
 * What a summary's job does when its send fails: an attempt a retry can still
 * follow throws, so the queue tries again. The failed-job alert's own summary
 * logs its last failure, naming the person, the kind and the window, and ends
 * without failing, so it raises no "Background job failed" alert whose own
 * summary would fail the same way while the provider is down. Every other
 * summary fails its last attempt as any job does, and is alerted.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import * as loggerModule from "../../../observability/logger";
import * as baseUrlModule from "../../../shared/lib/get-base-url";
import { QUEUED_EMAIL_MAX_ATTEMPTS } from "../../email/queued-email-job";
import { JOB_FAILED_NOTICE } from "../../jobs/job-failed-notice";
import type { JobContext } from "../../jobs/job-registry";
import type { NoticeEmailDeps } from "../notice-email";
import {
  clearNoticeKindsForTests,
  defineNoticeKind,
  registerNoticeKind,
} from "../notice-kinds";
import {
  createNoticeSummaryEmailJob,
  JOB_FAILED_KIND,
} from "../notice-summary-email";
import type { NoticeSummaryJobInput } from "../notice-summary-queue";

/** A window's summary of the failed-job alert, as a notice's record queues it. */
const input: NoticeSummaryJobInput = {
  userId: "user-1",
  kind: JOB_FAILED_KIND,
  windowStart: "2030-03-04T10:00:00.000Z",
  windowEnd: "2030-03-04T11:00:00.000Z",
  zone: null,
  utcFallback: false,
};

/** The job's context on one attempt. */
function attempt(n: number): JobContext {
  const now = new Date("2030-03-04T11:01:30.000Z");
  return {
    jobId: "job-1",
    attempt: n,
    user: null,
    now,
    content: {} as JobContext["content"],
    deadline: new Date(now.getTime() + 60 * 1000),
  };
}

/** Every attempt fails before a provider is asked: a retry could help. */
const providerDown = (): NoticeEmailDeps => {
  throw new Error("provider down");
};

function watchWarnings() {
  const warn = vi.fn();
  vi.spyOn(loggerModule, "getNextlyLogger").mockReturnValue({
    error: vi.fn(),
    warn,
    info: vi.fn(),
    debug: vi.fn(),
  } as unknown as ReturnType<typeof loggerModule.getNextlyLogger>);
  return warn;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  clearNoticeKindsForTests();
});

describe("a summary's job whose send fails", () => {
  it("throws for a retry on an attempt before the last, and logs nothing", async () => {
    const warn = watchWarnings();
    const job = createNoticeSummaryEmailJob(providerDown);
    expect(job.retry.maxAttempts).toBe(QUEUED_EMAIL_MAX_ATTEMPTS);

    await expect(job.handler(input, attempt(1))).rejects.toThrow();
    await expect(
      job.handler(input, attempt(QUEUED_EMAIL_MAX_ATTEMPTS - 1))
    ).rejects.toThrow();
    expect(warn).not.toHaveBeenCalled();
  });

  it("names the failed-job alert's kind as the jobs area declares it", () => {
    expect(JOB_FAILED_KIND).toBe(JOB_FAILED_NOTICE.key);
  });

  it("fails the last attempt of any other kind's summary, as any job does", async () => {
    const warn = watchWarnings();
    const job = createNoticeSummaryEmailJob(providerDown);
    await expect(
      job.handler(
        { ...input, kind: "webhooks.delivery-failed" },
        attempt(QUEUED_EMAIL_MAX_ATTEMPTS)
      )
    ).rejects.toThrow();
    expect(warn).not.toHaveBeenCalled();
  });

  it("logs the failed-job alert's summary on its last attempt, and ends without failing", async () => {
    const warn = watchWarnings();
    const job = createNoticeSummaryEmailJob(providerDown);

    await expect(
      job.handler(input, attempt(QUEUED_EMAIL_MAX_ATTEMPTS))
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    // The event's own name, then the person, the notice kind and the
    // window's start: what an operator needs to find the summary not sent.
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "summary-notice-email-failed",
        userId: input.userId,
        noticeKind: input.kind,
        window: input.windowStart,
      })
    );
  });
});

/** An hourly kind whose items say only what their snapshot says. */
const hourly = defineNoticeKind<{ title: string }>({
  key: "test-summary.hourly",
  intent: "activity",
  label: "Hourly",
  subjectType: "thing",
  data: z.object({ title: z.string() }),
  render: data => ({ title: data.title }),
  channels: { inApp: true, email: true, emailTiming: "hourly" },
});

/**
 * A database holding one window's two unread notices of `hourly` for one
 * active person, with no settings stored: what a summary job reads.
 */
function oneWindow(): NoticeEmailDeps["db"] {
  const rows: Record<string, unknown[]> = {
    nextly_notices: [
      {
        id: "n1",
        userId: "user-1",
        kind: hourly.key,
        subjectId: "a",
        data: { title: "First" },
      },
      {
        id: "n2",
        userId: "user-1",
        kind: hourly.key,
        subjectId: "b",
        data: { title: "Second" },
      },
    ],
    users: [{ email: "user-1@example.com" }],
  };
  return {
    dialect: "sqlite",
    tableExists: async () => true,
    select: async <T>(table: string) => (rows[table] ?? []) as T[],
  } as unknown as NoticeEmailDeps["db"];
}

describe("a window's summary sent at different times", () => {
  it("is the same message under the same key, so duplicate jobs send it once", async () => {
    registerNoticeKind(hourly);
    const keys: string[] = [];
    const bodies: string[] = [];
    const deps = (): NoticeEmailDeps => ({
      db: oneWindow(),
      email: {
        isConfigured: async () => true,
        send: async message => {
          keys.push(String(message.idempotencyKey));
          bodies.push(
            `${message.subject}\n${message.html}\n${message.plainText}`
          );
          return { success: true, messageId: "m" } as never;
        },
      },
    });
    const job = createNoticeSummaryEmailJob(deps);
    const window = { ...input, kind: hourly.key };
    vi.useFakeTimers({ toFake: ["Date"] });
    // One job runs a minute after the window, the other hours later.
    vi.setSystemTime(new Date("2030-03-04T11:01:00.000Z"));
    await job.handler(window, attempt(1));
    vi.setSystemTime(new Date("2030-03-04T17:43:12.345Z"));
    await job.handler(window, attempt(1));
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toBe(bodies[0]);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[0]).toMatch(
      /^notice-summary:user-1:test-summary\.hourly:2030-03-04T10:00:00\.000Z:[0-9a-f]{16}$/
    );
  });
});

/**
 * A database holding one window's unread notices of `kind`, subjects `a`,
 * `b` and `c` titled First, Second and Third, for one active person.
 */
function threeNotices(kind: string): NoticeEmailDeps["db"] {
  const notice = (id: string, subjectId: string, title: string) => ({
    id,
    userId: "user-1",
    kind,
    subjectId,
    data: { title },
  });
  const rows: Record<string, unknown[]> = {
    nextly_notices: [
      notice("n1", "a", "First"),
      notice("n2", "b", "Second"),
      notice("n3", "c", "Third"),
    ],
    users: [{ email: "user-1@example.com" }],
  };
  return {
    dialect: "sqlite",
    tableExists: async () => true,
    select: async <T>(table: string) => (rows[table] ?? []) as T[],
  } as unknown as NoticeEmailDeps["db"];
}

/** Subject `b` is gone: `link` finds pages for `a` and `c` only. */
const pagesOfAandC = async () =>
  new Map([
    ["a", "/admin/things/a"],
    ["c", "/admin/things/c"],
  ]);

/** The plain text of the one summary the job sends for `kind`'s window. */
async function summaryTextOf(kind: string): Promise<string> {
  vi.spyOn(baseUrlModule, "getPublicOrigin").mockReturnValue(
    "https://site.test"
  );
  const sent: string[] = [];
  const job = createNoticeSummaryEmailJob(() => ({
    db: threeNotices(kind),
    email: {
      isConfigured: async () => true,
      send: async message => {
        sent.push(String(message.plainText));
        return { success: true, messageId: "m" } as never;
      },
    },
  }));
  await job.handler({ ...input, kind }, attempt(1));
  expect(sent).toHaveLength(1);
  return sent[0];
}

describe("what a summary lists of its window", () => {
  it("for a kind that judges readers, lists only what the person may read, as they may read it", async () => {
    const judged = defineNoticeKind<{ title: string }>({
      key: "test-summary.judged",
      intent: "activity",
      label: "Judged",
      subjectType: "thing",
      data: z.object({ title: z.string() }),
      render: data => ({ title: data.title }),
      link: pagesOfAandC,
      // The person may read `a` (a field rule hides part of its title) and
      // `b`, whose subject is gone, but not `c`.
      readable: async () =>
        new Map([
          ["n1", { title: "First, as you see it" }],
          ["n2", { title: "Second" }],
        ]),
      channels: { inApp: true, email: true, emailTiming: "hourly" },
    });
    registerNoticeKind(judged);

    const text = await summaryTextOf(judged.key);
    expect(text).toContain("Judged: 1 new");
    expect(text).toContain(
      "- First, as you see it: https://site.test/admin/things/a"
    );
    // Gone where readers are judged, and not readable: both left out.
    expect(text).not.toContain("Second");
    expect(text).not.toContain("Third");
    expect(text).toContain("Open your Inbox: https://site.test/admin/inbox");
  });

  it("for a kind that doesn't judge readers, lists a gone subject's notice without a link", async () => {
    const linked = defineNoticeKind<{ title: string }>({
      key: "test-summary.linked",
      intent: "activity",
      label: "Linked",
      subjectType: "thing",
      data: z.object({ title: z.string() }),
      render: (data, { subjectGone }) => ({
        title: subjectGone ? `${data.title} (gone)` : data.title,
      }),
      link: pagesOfAandC,
      channels: { inApp: true, email: true, emailTiming: "hourly" },
    });
    registerNoticeKind(linked);

    const text = await summaryTextOf(linked.key);
    expect(text).toContain("Linked: 3 new");
    expect(text).toContain(
      [
        "- First: https://site.test/admin/things/a",
        "- Second (gone)",
        "- Third: https://site.test/admin/things/c",
      ].join("\n")
    );
  });
});

describe("a summary whose person's address changes between a failed attempt and its retry", () => {
  it("goes once, to the new address", async () => {
    registerNoticeKind(hourly);
    let address = "old@example.com";
    const db = threeNotices(hourly.key);
    const people = {
      ...db,
      select: async <T>(table: string, options?: unknown) =>
        table === "users"
          ? ([{ email: address }] as T[])
          : db.select<T>(table, options as never),
    } as NoticeEmailDeps["db"];
    // A sender that keeps each key's claim with its recipient, as core's
    // send claims do: the same key for another recipient is refused as a
    // different message. The first send fails as a retry can help.
    const claims = new Map<string, string>();
    let failedOnce = false;
    const delivered: string[] = [];
    const job = createNoticeSummaryEmailJob(() => ({
      db: people,
      email: {
        isConfigured: async () => true,
        send: async message => {
          const key = String(message.idempotencyKey);
          const to = String(message.to);
          const claimed = claims.get(key);
          if (claimed !== undefined && claimed !== to) {
            return {
              success: false,
              failure: { retryable: false, reason: "A different message." },
            };
          }
          claims.set(key, to);
          if (!failedOnce) {
            failedOnce = true;
            return {
              success: false,
              failure: { retryable: true, status: 503, reason: "Busy." },
            };
          }
          delivered.push(to);
          return { success: true, messageId: "m" };
        },
      },
    }));
    const window = { ...input, kind: hourly.key };

    await expect(job.handler(window, attempt(1))).rejects.toThrow();
    address = "new@example.com";
    await expect(job.handler(window, attempt(2))).resolves.toBeUndefined();
    expect(delivered).toEqual(["new@example.com"]);
  });
});
