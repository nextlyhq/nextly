/**
 * The time line a board tile, and the strip above the Releases page, draw
 * for a release: "Was due" for one whose time has passed, and "Due" for one
 * stopped before its time, which is still to come.
 *
 * @module components/features/releases/__tests__/release-board-when.test
 */
import { describe, expect, it } from "vitest";

import type { Release } from "@admin/types/releases";

import { releaseBoardWhen } from "../release-board";

const NOW = Date.parse("2026-10-14T04:00:00.000Z");
const LONDON = {
  zone: "Europe/London",
  reader: "Europe/London",
  onChange: () => undefined,
};

function stopped(scheduledAt: string): Release {
  return {
    id: "r1",
    title: "Spring launch",
    description: null,
    state: "blocked",
    scheduledAt,
    timezone: "Europe/London",
    publishedAt: null,
    createdAt: "2026-10-01T09:00:00.000Z",
    updatedAt: "2026-10-01T09:00:00.000Z",
  } as Release;
}

describe("releaseBoardWhen for a stopped release", () => {
  it("says Due while its time is still ahead", () => {
    expect(
      releaseBoardWhen(
        stopped("2026-10-17T09:00:00.000Z"),
        "attention",
        LONDON,
        NOW
      )
    ).toMatch(/^Due Sat, Oct 17, 2026 10:00\sAM$/);
  });

  it("says Was due once its time has passed", () => {
    expect(
      releaseBoardWhen(
        stopped("2026-10-13T09:00:00.000Z"),
        "attention",
        LONDON,
        NOW
      )
    ).toMatch(/^Was due Tue, Oct 13, 2026 10:00\sAM$/);
  });
});
