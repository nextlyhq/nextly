/**
 * "The same error", and whether a Stuck job's failure is reported.
 *
 * @module domains/jobs/__tests__/job-stuck.test
 */
import { describe, expect, it } from "vitest";

import {
  STUCK_REPORT_INTERVAL_MS,
  jobErrorFingerprint,
  normalisedErrorLine,
  shouldReportStuck,
} from "../job-stuck";

const NOW = new Date("2026-03-01T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;

describe("jobErrorFingerprint", () => {
  const SLUG = "page-builder:bindings-report";

  it("is the same when only ids, numbers, dates and quoted values change", () => {
    const one = jobErrorFingerprint(
      SLUG,
      "NOT_FOUND",
      'Entry 3f2b8c1e-9a4d-4e1f-8b2a-7c6d5e4f3a21 of "posts" not found after 3 tries at 2026-03-01T10:00:00.000Z (hash 9fa3c2d1e0b7)'
    );
    const two = jobErrorFingerprint(
      SLUG,
      "NOT_FOUND",
      'Entry 0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d of "pages" not found after 41 tries at 2026-03-02T23:59:59Z (hash 1b2c3d4e5f60)'
    );
    expect(one).toBe(two);
    expect(one).toMatch(/^[0-9a-f]{16}$/);
  });

  it("changes with the code, the wording or the job type", () => {
    const base = jobErrorFingerprint(SLUG, "NOT_FOUND", "Not found.");
    // The control for the case above: a fingerprint that ignored its input
    // would pass it too.
    expect(jobErrorFingerprint(SLUG, "ECONNREFUSED", "Not found.")).not.toBe(
      base
    );
    expect(jobErrorFingerprint(SLUG, "NOT_FOUND", "Access denied.")).not.toBe(
      base
    );
    expect(
      jobErrorFingerprint("other:job", "NOT_FOUND", "Not found.")
    ).not.toBe(base);
  });

  it("reads only the first line, so a stack trace does not make every failure new", () => {
    expect(
      jobErrorFingerprint(SLUG, "Error", "boom\n    at handler (job.ts:10:3)")
    ).toBe(
      jobErrorFingerprint(SLUG, "Error", "boom\n    at other (x.ts:99:1)")
    );
  });

  it("is the same for two long quoted values, past the length an alert shows", () => {
    // An alert shows at most 200 characters of the line. Cut there first, the
    // closing quote is lost, the value is no longer a quoted value, and each
    // different value would read as a new error.
    const long = (fill: string) => `Failed to sync "${fill.repeat(220)}"`;
    expect(jobErrorFingerprint(SLUG, "Error", long("a"))).toBe(
      jobErrorFingerprint(SLUG, "Error", long("b"))
    );
  });

  it("takes credentials out before hashing, so two passwords read as one error", () => {
    expect(
      jobErrorFingerprint(
        SLUG,
        "ECONNREFUSED",
        "connect to postgres://app:hunter2@db.internal/site refused"
      )
    ).toBe(
      jobErrorFingerprint(
        SLUG,
        "ECONNREFUSED",
        "connect to postgres://app:swordfish@db.internal/site refused"
      )
    );
  });
});

describe("normalisedErrorLine", () => {
  it("replaces quoted values, dates, UUIDs, long hex and numbers, in that order", () => {
    expect(
      normalisedErrorLine(
        `Row 'abc' at 2026-01-02 12:30:00 id 3f2b8c1e-9a4d-4e1f-8b2a-7c6d5e4f3a21 hash deadbeef42 took 1.5s`
      )
    ).toBe("row <q> at <date> id <id> hash <hex> took <n>s");
  });

  it("keeps an ordinary word made only of the letters a to f", () => {
    expect(normalisedErrorLine("Feedface decade")).toBe("feedface decade");
  });
});

describe("shouldReportStuck", () => {
  const FP = "aaaaaaaaaaaaaaaa";
  const OTHER = "bbbbbbbbbbbbbbbb";

  it("reports a job becoming Stuck", () => {
    expect(
      shouldReportStuck({
        wasStuck: false,
        fingerprint: FP,
        alertedFingerprint: null,
        alertedAt: null,
        now: NOW,
      })
    ).toBe(true);
  });

  it("does not report the same error again while it stays Stuck", () => {
    expect(
      shouldReportStuck({
        wasStuck: true,
        fingerprint: FP,
        alertedFingerprint: FP,
        alertedAt: new Date(NOW.getTime() - 30 * 24 * HOUR),
        now: NOW,
      })
    ).toBe(false);
  });

  it("reports a changed error once a day has passed since the last report, and not before", () => {
    const at = (ago: number) =>
      shouldReportStuck({
        wasStuck: true,
        fingerprint: OTHER,
        alertedFingerprint: FP,
        alertedAt: new Date(NOW.getTime() - ago),
        now: NOW,
      });
    expect(at(STUCK_REPORT_INTERVAL_MS - 1)).toBe(false);
    expect(at(STUCK_REPORT_INTERVAL_MS)).toBe(true);
    expect(at(25 * HOUR)).toBe(true);
  });

  it("reports a failure after a person's Retry now, which clears the record", () => {
    expect(
      shouldReportStuck({
        wasStuck: true,
        fingerprint: FP,
        alertedFingerprint: null,
        alertedAt: new Date(NOW.getTime() - HOUR),
        now: NOW,
      })
    ).toBe(true);
  });
});
