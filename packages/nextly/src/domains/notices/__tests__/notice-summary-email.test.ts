/**
 * What a summary's job does when its send fails: an attempt a retry can still
 * follow throws, so the queue tries again; the last attempt logs the failure,
 * naming the person, the kind and the window, and ends without failing, so a
 * failed summary raises no "Background job failed" alert whose own summary
 * would fail the same way while the provider is down.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import * as loggerModule from "../../../observability/logger";
import { QUEUED_EMAIL_MAX_ATTEMPTS } from "../../email/queued-email-job";
import type { JobContext } from "../../jobs/job-registry";
import type { NoticeEmailDeps } from "../notice-email";
import { createNoticeSummaryEmailJob } from "../notice-summary-email";
import type { NoticeSummaryJobInput } from "../notice-summary-queue";

/** A window's summary, as a notice's record queues it. */
const input: NoticeSummaryJobInput = {
  userId: "user-1",
  kind: "test-summary.hourly",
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

  it("logs the person, kind and window on the last attempt, and ends without failing", async () => {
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
