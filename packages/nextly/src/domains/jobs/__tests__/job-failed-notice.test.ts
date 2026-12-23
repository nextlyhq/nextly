/**
 * The failed job alert as declared, the words it says, what it keeps of a
 * job's error, the work it is about, and what the runner's calls record.
 *
 * The recording calls are driven against a fake notices service in the
 * container; the alert's reads and closes against a real database are in
 * `job-failed-alerts.integration.test.ts`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { container } from "../../../di/container";
import {
  clearNoticeKindsForTests,
  registerNoticeKind,
} from "../../notices/notice-kinds";
import {
  JOB_FAILED_NOTICE,
  failedJobErrorLine,
  failedJobWords,
  failedJobsPath,
  failedWorkSubject,
  jobFailureAlerts,
} from "../job-failed-notice";

afterEach(() => {
  clearNoticeKindsForTests();
  container.clear();
  vi.restoreAllMocks();
});

describe("the failed job alert as declared", () => {
  it("is an alert that is not critical, in the app and by email at most hourly", () => {
    expect(JOB_FAILED_NOTICE.key).toBe("jobs.failed");
    expect(JOB_FAILED_NOTICE.intent).toBe("operational");
    expect(JOB_FAILED_NOTICE.critical).toBe(false);
    expect(JOB_FAILED_NOTICE.channels).toEqual({
      inApp: true,
      email: true,
      emailTiming: "hourly",
    });
  });

  it("is a system alert: addressed to Receive system alerts, shown only to those who may open the jobs screen, under the site's email switch", () => {
    expect(JOB_FAILED_NOTICE.audience).toEqual({
      action: "receive",
      resource: "system-alerts",
    });
    expect(JOB_FAILED_NOTICE.alsoHolding).toEqual({
      action: "manage",
      resource: "background-jobs",
    });
    expect(typeof JOB_FAILED_NOTICE.siteEmail).toBe("function");
    // Who each of these reaches, with the screen check answered: the
    // recording tests in `notices/__tests__/system-alerts.test.ts`.
  });

  it("is about a job, closes by its own rule, and links each subject", () => {
    expect(JOB_FAILED_NOTICE.subjectType).toBe("job");
    expect(typeof JOB_FAILED_NOTICE.resolve).toBe("function");
    expect(typeof JOB_FAILED_NOTICE.link).toBe("function");
  });

  it("groups the failures of one kind of job into one row", () => {
    const group = JOB_FAILED_NOTICE.group;
    expect(group?.({ slug: "email:send", error: "a" })).toBe(
      group?.({ slug: "email:send", error: "b" })
    );
    expect(group?.({ slug: "email:send", error: "a" })).not.toBe(
      group?.({ slug: "media:resize", error: "a" })
    );
  });

  it("registers", () => {
    expect(() => registerNoticeKind(JOB_FAILED_NOTICE)).not.toThrow();
  });

  it("closes nothing without a database to ask", async () => {
    // An alert is never closed on a guess.
    expect(await JOB_FAILED_NOTICE.resolve?.(["job:j1"])).toEqual(new Set());
  });
});

describe("the alert's words", () => {
  it("names the job and its error for one failure", () => {
    expect(
      failedJobWords({ slug: "email:send", error: "SMTP refused" }, 1)
    ).toEqual({ title: "Job 'email:send' failed: SMTP refused" });
  });

  it("says a Stuck job keeps failing, since it is still tried", () => {
    expect(
      failedJobWords(
        { slug: "releases:drain", error: "connect ECONNREFUSED", stuck: true },
        1
      )
    ).toEqual({
      title: "'releases:drain' keeps failing: connect ECONNREFUSED",
    });
  });

  it("counts the failures of one kind for a group", () => {
    expect(
      failedJobWords({ slug: "email:send", error: "SMTP refused" }, 5)
    ).toEqual({ title: "5 'email:send' jobs failed" });
  });
});

describe("what the alert keeps of a job's error", () => {
  it("keeps its first line only", () => {
    expect(failedJobErrorLine("Upload failed\n    at upload (s3.ts:10)")).toBe(
      "Upload failed"
    );
  });

  it("takes a credential out of the error", () => {
    const line = failedJobErrorLine(
      "Request to https://user:hunter2@api.example.com/send?token=s3cret failed"
    );
    expect(line).not.toContain("hunter2");
    expect(line).not.toContain("s3cret");
    expect(line).toContain("api.example.com");
  });

  it("takes a bearer token out of the error", () => {
    expect(
      failedJobErrorLine("Refused: Authorization: Bearer abc.def.ghi")
    ).not.toContain("abc.def.ghi");
  });

  it("keeps at most 200 characters, ending in an ellipsis", () => {
    const line = failedJobErrorLine("x".repeat(500));
    expect(line).toHaveLength(200);
    expect(line.endsWith("…")).toBe(true);
  });

  it("keeps a line of exactly 200 characters whole", () => {
    expect(failedJobErrorLine("y".repeat(200))).toBe("y".repeat(200));
  });

  it("says no error was recorded for an empty one", () => {
    expect(failedJobErrorLine("")).toBe("No error was recorded.");
    expect(failedJobErrorLine("   \nat stack")).toBe("No error was recorded.");
  });
});

describe("where the alert leads", () => {
  it("is the jobs screen filtered to the kind's failed jobs", () => {
    expect(failedJobsPath("email:send")).toBe(
      "/admin/settings/background-jobs?slug=email%3Asend&status=failed"
    );
  });

  it("leads a Stuck job's alert to the kind's Stuck jobs, which the Failed filter does not show", () => {
    expect(failedJobsPath("releases:drain", true)).toBe(
      "/admin/settings/background-jobs?slug=releases%3Adrain&status=stuck"
    );
  });

  it("leads to where the subject's newest alert is, whatever order they are read in", async () => {
    // An older failure for good, then the work became Stuck: the link is the
    // Stuck filter, which is where the live alert's job is.
    const older = {
      subjectId: "work:s",
      occurrence: "j1@2026-03-01T00:00:00.000Z",
      data: { slug: "releases:drain", error: "boom" },
    };
    const newer = {
      subjectId: "work:s",
      occurrence: "j2@2026-03-02T00:00:00.000Z",
      data: { slug: "releases:drain", error: "boom", stuck: true },
    };
    for (const rows of [
      [older, newer],
      [newer, older],
    ]) {
      container.register("adapter", () => ({
        select: vi.fn(async () => rows),
      }));
      const links = await JOB_FAILED_NOTICE.link?.(["work:s"]);
      expect(links?.get("work:s")).toBe(failedJobsPath("releases:drain", true));
    }
  });

  it("encodes a slug that would break the query", () => {
    expect(failedJobsPath("a&status=done#x")).toBe(
      "/admin/settings/background-jobs?slug=a%26status%3Ddone%23x&status=failed"
    );
  });
});

describe("the work a failure is about", () => {
  it("is the job itself when it has no dedupe key", () => {
    expect(
      failedWorkSubject({ id: "j1", slug: "email:send", dedupeKey: null })
    ).toBe("job:j1");
  });

  it("is the same work for every job queued under one key", () => {
    expect(
      failedWorkSubject({ id: "j1", slug: "email:send", dedupeKey: "k" })
    ).toBe(failedWorkSubject({ id: "j2", slug: "email:send", dedupeKey: "k" }));
  });

  it("is other work for the same key under another kind", () => {
    expect(
      failedWorkSubject({ id: "j1", slug: "email:send", dedupeKey: "k" })
    ).not.toBe(
      failedWorkSubject({ id: "j1", slug: "media:resize", dedupeKey: "k" })
    );
  });

  it("does not run a slug and key together into another pair's", () => {
    // Joined without a separator, "a"+"bc" and "ab"+"c" would be one work.
    expect(
      failedWorkSubject({ id: "j1", slug: "a", dedupeKey: "bc" })
    ).not.toBe(failedWorkSubject({ id: "j1", slug: "ab", dedupeKey: "c" }));
  });

  it("fits the subject column whatever the key's length", () => {
    const subject = failedWorkSubject({
      id: "j1",
      slug: "s".repeat(191),
      dedupeKey: "k".repeat(191),
    });
    expect(subject.length).toBeLessThanOrEqual(191);
  });
});

/** A notices service in the container that records what it is asked. */
function fakeNotices(over: Record<string, unknown> = {}) {
  const service = {
    recordForAudience: vi.fn(async () => undefined),
    resolve: vi.fn(async () => undefined),
    ...over,
  };
  container.register("noticesService", () => service);
  return service;
}

/** When the failures these tests record were written. */
const FAILED_AT = new Date("2026-01-01T00:00:00.000Z");

describe("what the runner's calls record", () => {
  it("records a failed job for its kind's audience, by its work and its job", async () => {
    const service = fakeNotices();
    // Recorded: told as such, so a caller keeps its record of the report.
    expect(
      await jobFailureAlerts(undefined).failed(
        { id: "j7", slug: "email:send", dedupeKey: null },
        "SMTP refused\n  at send",
        FAILED_AT
      )
    ).toBe(true);
    expect(service.recordForAudience).toHaveBeenCalledWith({
      kind: JOB_FAILED_NOTICE,
      subjectId: "job:j7",
      // This failure, by the job and when it was written.
      occurrence: `j7@${FAILED_AT.toISOString()}`,
      data: { slug: "email:send", error: "SMTP refused" },
      actor: null,
    });
  });

  it("closes the earlier failures it was handed when a job under its key finishes, and no other", async () => {
    const service = fakeNotices();
    const job = { id: "j8", slug: "email:send", dedupeKey: "order-1" };
    await jobFailureAlerts(undefined).finished(job, [
      { subjectId: failedWorkSubject(job), occurrence: "j1" },
      { subjectId: failedWorkSubject(job), occurrence: "j2" },
    ]);
    // Each by its job, never the whole work: a failure recorded after the
    // finish was written is the work's newer problem and stays open.
    expect(service.resolve.mock.calls).toEqual([
      [
        {
          kind: JOB_FAILED_NOTICE,
          subjectId: failedWorkSubject(job),
          occurrence: "j1",
        },
      ],
      [
        {
          kind: JOB_FAILED_NOTICE,
          subjectId: failedWorkSubject(job),
          occurrence: "j2",
        },
      ],
    ]);
  });

  it("finds the work's open failures, to be closed once the finish lands", async () => {
    const select = vi.fn(async () => [
      { subjectId: "s", occurrence: "j1", data: null },
    ]);
    container.register("adapter", () => ({ select }));
    const job = { id: "j8", slug: "email:send", dedupeKey: "order-1" };
    expect(await jobFailureAlerts(undefined).earlierFailures(job)).toEqual([
      { subjectId: "s", occurrence: "j1" },
    ]);
    expect(JSON.stringify(select.mock.calls)).toContain(failedWorkSubject(job));
  });

  it("finds nothing for a job without a key, and does not read", async () => {
    const select = vi.fn(async () => []);
    container.register("adapter", () => ({ select }));
    expect(
      await jobFailureAlerts(undefined).earlierFailures({
        id: "j9",
        slug: "email:send",
        dedupeKey: null,
      })
    ).toEqual([]);
    expect(select).not.toHaveBeenCalled();
  });

  it("logs a read of the earlier failures that fails, and finds none", async () => {
    container.register("adapter", () => ({
      select: vi.fn(async () => {
        throw new Error("connect to postgres://app:pw@db/x refused");
      }),
    }));
    const warn = vi.fn();
    const job = { id: "j8", slug: "email:send", dedupeKey: "order-1" };
    await expect(
      jobFailureAlerts({ warn }).earlierFailures(job)
    ).resolves.toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("pw@");
  });

  it("finds a retried job's own open failure by its id, whatever its subject", async () => {
    // A retried job released the key it failed under, so its alert is found
    // by the job's id (the alert's occurrence), not by a subject.
    const select = vi.fn(async () => [
      { subjectId: "work:abc", occurrence: "j9" },
    ]);
    container.register("adapter", () => ({ select }));
    expect(
      await jobFailureAlerts(undefined).earlierFailures({
        id: "j9",
        slug: "email:send",
        dedupeKey: null,
        retried: true,
      })
    ).toEqual([{ subjectId: "work:abc", occurrence: "j9" }]);
    expect(JSON.stringify(select.mock.calls)).toContain('"occurrence"');
  });

  it("fixes a cancelled job's own open failures, each under its own subject", async () => {
    const service = fakeNotices();
    container.register("adapter", () => ({
      select: vi.fn(async () => [{ subjectId: "work:abc", occurrence: "j3" }]),
    }));
    await jobFailureAlerts(undefined).cancelled({
      id: "j3",
      slug: "email:send",
    });
    expect(service.resolve.mock.calls).toEqual([
      [{ kind: JOB_FAILED_NOTICE, subjectId: "work:abc", occurrence: "j3" }],
    ]);
  });

  it("records nothing, and does not throw, on an install without notices", async () => {
    const alerts = jobFailureAlerts(undefined);
    const job = { id: "j1", slug: "email:send", dedupeKey: "k" };
    // Nothing to record is not a failure to record: never told as one.
    await expect(alerts.failed(job, "boom", FAILED_AT)).resolves.toBe(true);
    await expect(
      alerts.finished(job, [{ subjectId: "work:k", occurrence: "j0" }])
    ).resolves.toBeUndefined();
  });

  it("logs a write that fails instead of throwing it into the runner", async () => {
    fakeNotices({
      recordForAudience: vi.fn(async () => {
        throw new Error("connect to postgres://app:pw@db/x refused");
      }),
      resolve: vi.fn(async () => {
        throw new Error("db gone");
      }),
    });
    const warn = vi.fn();
    const alerts = jobFailureAlerts({ warn });
    const job = { id: "j1", slug: "email:send", dedupeKey: "k" };
    // Logged, and told as not recorded, so a caller holding a record of the
    // report can take it back and report again later.
    await expect(alerts.failed(job, "boom", FAILED_AT)).resolves.toBe(false);
    await expect(
      alerts.finished(job, [{ subjectId: "work:k", occurrence: "j0" }])
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("pw@");
  });
});

describe("a notices service the container cannot build", () => {
  it("is logged, never thrown into the runner", async () => {
    container.register("noticesService", () => {
      throw new Error("noticesService needs the adapter");
    });
    const warn = vi.fn();
    const alerts = jobFailureAlerts({ warn });
    const job = { id: "j1", slug: "email:send", dedupeKey: "k" };
    await expect(alerts.failed(job, "boom", FAILED_AT)).resolves.toBe(false);
    await expect(
      alerts.finished(job, [{ subjectId: "work:k", occurrence: "j0" }])
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2);
  });
});
