/**
 * The scheduled-work rule at each edge: late, not running, the new-site grace
 * and development mode, and that it answers from its inputs alone.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { LATE_QUEUED_EMAIL_MS } from "../../email/queued-email-warning";
import {
  NEW_SITE_GRACE_MS,
  SCHEDULED_WORK_LATE_AFTER_MS,
  scheduledWorkState,
  type ScheduledWorkInputs,
} from "../scheduled-work-state";

const NOW = new Date("2026-06-01T12:00:00.000Z");
/** `n` minutes, in milliseconds. */
const minutes = (n: number): number => n * 60_000;
const minutesAgo = (minutes: number): Date =>
  new Date(NOW.getTime() - minutes * 60_000);

/** A site well past its grace, with nothing due and no pass ever. */
function inputs(
  overrides: Partial<ScheduledWorkInputs> = {}
): ScheduledWorkInputs {
  return {
    lastPassStartedAt: null,
    firstStartedAt: minutesAgo(24 * 60),
    now: NOW,
    runMode: "production",
    jobsDueOverLateWindow: 0,
    overdueReleases: 0,
    ...overrides,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("scheduledWorkState", () => {
  it("uses the same 15 minutes as queued email's warning", () => {
    expect(SCHEDULED_WORK_LATE_AFTER_MS).toBe(LATE_QUEUED_EMAIL_MS);
    expect(SCHEDULED_WORK_LATE_AFTER_MS).toBe(15 * 60_000);
    expect(NEW_SITE_GRACE_MS).toBe(60 * 60_000);
  });

  describe("late", () => {
    it("is late when no pass has ever run and a job has been due for over 15 minutes, saying never", () => {
      expect(scheduledWorkState(inputs({ jobsDueOverLateWindow: 1 }))).toEqual({
        level: "late",
        lastPassStartedAt: null,
        overdueReleases: 0,
      });
    });

    it("is late when the last pass was 20 minutes ago and a job has been due for 20 minutes, saying when it ran", () => {
      const lastPass = minutesAgo(20);
      expect(
        scheduledWorkState(
          inputs({ lastPassStartedAt: lastPass, jobsDueOverLateWindow: 1 })
        )
      ).toEqual({
        level: "late",
        lastPassStartedAt: lastPass,
        overdueReleases: 0,
      });
    });

    it("is nothing when the last pass was 20 minutes ago and nothing is due", () => {
      expect(
        scheduledWorkState(inputs({ lastPassStartedAt: minutesAgo(20) })).level
      ).toBe("none");
    });

    it("is nothing when a pass started 2 minutes ago, whatever is due", () => {
      expect(
        scheduledWorkState(
          inputs({
            lastPassStartedAt: minutesAgo(2),
            jobsDueOverLateWindow: 3,
            overdueReleases: 2,
          })
        ).level
      ).toBe("none");
    });

    it("counts a pass exactly 15 minutes ago as recent, and one a second older as not", () => {
      const due = { jobsDueOverLateWindow: 1 };
      expect(
        scheduledWorkState(
          inputs({ ...due, lastPassStartedAt: minutesAgo(15) })
        ).level
      ).toBe("none");
      expect(
        scheduledWorkState(
          inputs({
            ...due,
            lastPassStartedAt: new Date(minutesAgo(15).getTime() - 1000),
          })
        ).level
      ).toBe("late");
    });
  });

  describe("a stored pass time ahead of now", () => {
    const due = { jobsDueOverLateWindow: 1 };
    const ahead = (ms: number): Date => new Date(NOW.getTime() + ms);

    it("counts as recent up to 15 minutes ahead, another server's clock", () => {
      expect(
        scheduledWorkState(
          inputs({ ...due, lastPassStartedAt: ahead(minutes(15)) })
        ).level
      ).toBe("none");
    });

    it("does not count a second further ahead: that clock is wrong", () => {
      expect(
        scheduledWorkState(
          inputs({ ...due, lastPassStartedAt: ahead(minutes(15) + 1000) })
        ).level
      ).toBe("late");
    });
  });

  describe("not running", () => {
    it("steps from warning to critical when a release is missed, naming how many, and back when it is not", () => {
      const lastPass = minutesAgo(20);
      const base = { lastPassStartedAt: lastPass, jobsDueOverLateWindow: 1 };

      expect(scheduledWorkState(inputs(base)).level).toBe("late");
      expect(
        scheduledWorkState(inputs({ ...base, overdueReleases: 2 }))
      ).toEqual({
        level: "not-running",
        lastPassStartedAt: lastPass,
        overdueReleases: 2,
      });
      expect(
        scheduledWorkState(inputs({ ...base, overdueReleases: 0 })).level
      ).toBe("late");
    });

    it("is critical for an overdue release with an empty jobs queue and no pass ever, once the grace is over", () => {
      expect(
        scheduledWorkState(
          inputs({ firstStartedAt: minutesAgo(61), overdueReleases: 1 })
        )
      ).toEqual({
        level: "not-running",
        lastPassStartedAt: null,
        overdueReleases: 1,
      });
    });

    it("clears once a pass starts again, even with work still due", () => {
      const missed = { jobsDueOverLateWindow: 1, overdueReleases: 1 };
      expect(
        scheduledWorkState(
          inputs({ ...missed, lastPassStartedAt: minutesAgo(30) })
        ).level
      ).toBe("not-running");
      expect(
        scheduledWorkState(inputs({ ...missed, lastPassStartedAt: NOW })).level
      ).toBe("none");
    });
  });

  describe("the new-site grace", () => {
    const due = { jobsDueOverLateWindow: 1, overdueReleases: 1 };

    it("reports nothing 59 minutes after the first start while no pass has run", () => {
      expect(
        scheduledWorkState(inputs({ ...due, firstStartedAt: minutesAgo(59) }))
          .level
      ).toBe("none");
    });

    it("reports 61 minutes after the first start", () => {
      expect(
        scheduledWorkState(inputs({ ...due, firstStartedAt: minutesAgo(61) }))
          .level
      ).toBe("not-running");
    });

    it("ends the moment the hour is up", () => {
      expect(
        scheduledWorkState(inputs({ ...due, firstStartedAt: minutesAgo(60) }))
          .level
      ).toBe("not-running");
    });

    it("gives no grace once a pass has run, however new the site", () => {
      expect(
        scheduledWorkState(
          inputs({
            jobsDueOverLateWindow: 1,
            firstStartedAt: minutesAgo(30),
            lastPassStartedAt: minutesAgo(20),
          })
        ).level
      ).toBe("late");
    });

    it("gives no grace when the first start was never recorded", () => {
      expect(
        scheduledWorkState(inputs({ ...due, firstStartedAt: null })).level
      ).toBe("not-running");
    });
  });

  it("reports nothing in development mode, whatever is due", () => {
    expect(
      scheduledWorkState(
        inputs({
          runMode: "development",
          jobsDueOverLateWindow: 5,
          overdueReleases: 5,
        })
      )
    ).toEqual({ level: "none", lastPassStartedAt: null, overdueReleases: 5 });
  });

  describe("answers from its inputs alone", () => {
    it("reads nothing of its input but the stored times, the counts, the time now and the run mode", () => {
      const read = new Set<string>();
      const watched = new Proxy(
        inputs({ jobsDueOverLateWindow: 1, overdueReleases: 1 }),
        {
          get(target, key, receiver) {
            read.add(String(key));
            return Reflect.get(target, key, receiver);
          },
        }
      );
      scheduledWorkState(watched);
      expect([...read].sort()).toEqual(
        [
          "firstStartedAt",
          "jobsDueOverLateWindow",
          "lastPassStartedAt",
          "now",
          "overdueReleases",
          "runMode",
        ].sort()
      );
    });

    it("takes the time and the run mode from its inputs, not the clock or the environment", () => {
      const given = inputs({
        lastPassStartedAt: minutesAgo(20),
        jobsDueOverLateWindow: 1,
      });
      // A clock at the pass's own moment and `next dev`'s environment: a rule
      // that read either would answer "none".
      vi.useFakeTimers({ now: minutesAgo(20) });
      vi.stubEnv("NODE_ENV", "development");
      expect(scheduledWorkState(given).level).toBe("late");
    });
  });
});
