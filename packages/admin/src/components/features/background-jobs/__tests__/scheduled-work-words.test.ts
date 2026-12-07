/**
 * Who is told what, and in which words, from the read's answer alone.
 *
 * `scheduledWorkWarning` is where the reader's answer becomes what is drawn,
 * so it is where a release reader could be handed the last-run time, or a
 * warning drawn on a document nothing scheduled: each case below has the
 * plausible wrong answer beside it. The answer's parser is held to the same
 * standard: a shape this build cannot read draws nothing, never a guess.
 *
 * @module components/features/background-jobs/__tests__/scheduled-work-words.test
 */
import { describe, expect, it } from "vitest";

import { readScheduledWorkAnswer } from "@admin/hooks/queries/useScheduledWork";

import {
  lastRanSentence,
  missedSentence,
  runOutcomeWords,
  scheduledWorkWarning,
} from "../scheduled-work-words";

const NOW = Date.parse("2026-12-07T11:40:00.000Z");

describe("scheduledWorkWarning", () => {
  const manage = (level: "none" | "late" | "not-running") =>
    ({
      access: "manage",
      level,
      lastPassStartedAt: null,
      missedReleases: 3,
    }) as const;

  it("gives someone who can fix it the level, the last pass and the missed count", () => {
    expect(scheduledWorkWarning(manage("not-running"))).toEqual({
      canFix: true,
      level: "not-running",
      lastPassStartedAt: null,
      missedReleases: 3,
    });
  });

  it("gives a release reader only that it is happening", () => {
    expect(scheduledWorkWarning({ access: "releases", level: "late" })).toEqual(
      { canFix: false }
    );
  });

  it("gives a reader of one document its own verdict, whatever the screen thinks is scheduled", () => {
    const document = {
      scopeKind: "single",
      scopeSlug: "home",
      entryId: "1",
    } as const;
    expect(
      scheduledWorkWarning(
        { access: "document", document, delayed: true } as const,
        false
      )
    ).toEqual({ canFix: false });
    expect(
      scheduledWorkWarning(
        { access: "document", document, delayed: false } as const,
        true
      )
    ).toBeNull();
  });

  it("warns of nothing while the level is none, or where nothing is scheduled", () => {
    expect(scheduledWorkWarning(manage("none"))).toBeNull();
    expect(
      scheduledWorkWarning({ access: "releases", level: "none" })
    ).toBeNull();
    expect(scheduledWorkWarning(manage("late"), false)).toBeNull();
    expect(scheduledWorkWarning(undefined)).toBeNull();
    expect(scheduledWorkWarning(null)).toBeNull();
  });
});

describe("lastRanSentence", () => {
  it("says never for no pass", () => {
    expect(lastRanSentence(null, NOW)).toBe("Never ran.");
  });

  it("says how long ago, with the time of day within the last day", () => {
    expect(lastRanSentence("2026-12-07T10:58:00.000Z", NOW)).toMatch(
      /^Last ran 42 minutes ago, at \d\d:\d\d( [AP]M)?\.$/
    );
    expect(lastRanSentence("2026-12-07T10:58:00.000Z", NOW, false)).toBe(
      "Last ran 42 minutes ago."
    );
  });

  it("names the day for a pass longer ago than a day", () => {
    expect(lastRanSentence("2026-12-04T10:58:00.000Z", NOW)).toMatch(
      /^Last ran 3 days ago, on .*2026.*\.$/
    );
  });
});

describe("missedSentence and runOutcomeWords", () => {
  it("counts what was missed", () => {
    expect(missedSentence(0)).toBe("");
    expect(missedSentence(1)).toBe("1 scheduled release hasn’t gone out.");
    expect(missedSentence(2)).toBe("2 scheduled releases haven’t gone out.");
  });

  it("says what a pass did, and whether the warning stayed", () => {
    expect(
      runOutcomeWords({
        result: { claimed: 0, done: 0, failed: 0, retried: 0, unrecorded: 0 },
        stillWarns: false,
      }).description
    ).toBe("Nothing was waiting to run. The warning is gone.");
    expect(
      runOutcomeWords({
        result: { claimed: 5, done: 3, failed: 1, retried: 1, unrecorded: 0 },
        stillWarns: true,
      }).description
    ).toBe(
      "3 jobs ran. 1 failed. 1 will be tried again. Some work is still waiting, so the warning stays."
    );
  });
});

describe("readScheduledWorkAnswer", () => {
  it("reads each answer the server gives", () => {
    expect(
      readScheduledWorkAnswer({
        access: "manage",
        level: "late",
        lastPassStartedAt: "2026-12-07T10:58:00.000Z",
        missedReleases: 0,
      })
    ).toEqual({
      access: "manage",
      level: "late",
      lastPassStartedAt: "2026-12-07T10:58:00.000Z",
      missedReleases: 0,
    });
    expect(
      readScheduledWorkAnswer({ access: "releases", level: "not-running" })
    ).toEqual({ access: "releases", level: "not-running" });
    const document = {
      scopeKind: "collection",
      scopeSlug: "posts",
      entryId: "e1",
    };
    expect(
      readScheduledWorkAnswer({ access: "document", document, delayed: true })
    ).toEqual({ access: "document", document, delayed: true });
  });

  it("reads nothing from a shape it does not know", () => {
    expect(readScheduledWorkAnswer(undefined)).toBeNull();
    expect(
      readScheduledWorkAnswer({ access: "manage", level: "stalled" })
    ).toBeNull();
    expect(
      readScheduledWorkAnswer({ access: "everyone", level: "late" })
    ).toBeNull();
    expect(
      readScheduledWorkAnswer({ access: "document", delayed: "yes" })
    ).toBeNull();
  });
});
