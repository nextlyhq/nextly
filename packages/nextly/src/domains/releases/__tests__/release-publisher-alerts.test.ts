/**
 * The publishers' job as stored and as run: the snapshot it carries is the
 * creator's alert's, as JSON, and a row it did not write tells nobody.
 */
import { describe, expect, it, vi } from "vitest";

import type { JobContext } from "../../jobs/job-registry";
import {
  asJson,
  createReleasePublisherAlertsJob,
  type ReleasePublisherAlertsInput,
} from "../release-publisher-alerts";
import type { ReleasesRepository } from "../releases-repository";

describe("a release alert's snapshot as the job stores it", () => {
  it("keeps what JSON holds, leaving out fields that are not set", () => {
    expect(
      asJson({
        title: "Launch",
        scheduledAt: "2020-01-01T00:00:00.000Z",
        timezone: null,
        ranAt: undefined,
        counts: [1, 2],
      })
    ).toEqual({
      title: "Launch",
      scheduledAt: "2020-01-01T00:00:00.000Z",
      timezone: null,
      counts: [1, 2],
    });
  });

  it("refuses what JSON would change: a date, a function, a number it cannot write", () => {
    expect(asJson({ at: new Date(0) })).toBeUndefined();
    expect(asJson({ run: () => 1 })).toBeUndefined();
    expect(asJson([Number.NaN])).toBeUndefined();
  });
});

describe("the publishers' job", () => {
  const context = {} as JobContext;
  const input: ReleasePublisherAlertsInput = {
    kind: "releases.overdue",
    releaseId: "r1",
    occurrence: "2020-01-01T09:00:00.000Z",
    data: { title: "Launch" },
    onRepeat: "keep",
  };

  function job() {
    const tellPublishers = vi.fn(async () => 0);
    const definition = createReleasePublisherAlertsJob(
      () => ({ tellPublishers }) as unknown as ReleasesRepository
    );
    return { definition, tellPublishers };
  }

  it("tells the publishers of the release it names", async () => {
    const { definition, tellPublishers } = job();

    await definition.handler(input, context);

    expect(tellPublishers).toHaveBeenCalledWith(input);
  });

  it.each([
    ["no input", null],
    ["another kind", { ...input, kind: "workflows.assigned" }],
    ["no release", { ...input, releaseId: 1 }],
    ["no repeat rule", { ...input, onRepeat: "merge" }],
  ])("tells nobody for a row with %s", async (_name, stored) => {
    const { definition, tellPublishers } = job();

    await definition.handler(stored as ReleasePublisherAlertsInput, context);

    expect(tellPublishers).not.toHaveBeenCalled();
  });
});
