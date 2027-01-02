import { describe, expect, it } from "vitest";

import { toJobListRow } from "../job-list-row";
import type { JobSummaryRow } from "../jobs-repository";

const NOW = new Date("2026-01-01T00:00:00.000Z");
const listed = (lastError: string | null) =>
  toJobListRow(
    {
      id: "j1",
      slug: "test:noop",
      state: "failed",
      attemptCount: 1,
      lastError,
      runAt: null,
      nextAttemptAt: null,
      cancelRequestedAt: null,
      personActions: null,
      stuckSince: null,
      lockedUntil: null,
      createdAt: NOW,
      updatedAt: NOW,
    } as unknown as JobSummaryRow,
    NOW,
    { get: () => undefined }
  ).lastError;

describe("a job's last error, as the jobs list answers it", () => {
  it("names a failed statement without its values", () => {
    expect(
      listed("Failed query: insert into notes values (?)\nparams: one\ntwo")
    ).toBe("Failed query: insert into notes values (?)");
  });

  it("is any other text as stored, and none where none was stored", () => {
    const own = "Two lines of its own\nwith params: size, colour";
    expect(listed(own)).toBe(own);
    expect(listed(null)).toBeNull();
  });
});
