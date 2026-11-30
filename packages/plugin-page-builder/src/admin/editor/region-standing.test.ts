/**
 * Where an edited header or footer stands, for its buttons to say: saving,
 * a failed save, saved with when; a publish under way; and whether the live
 * region matches, from the opened version and then from the last store.
 */
import { describe, expect, it } from "vitest";

import { ofOpening, regionStanding, type RegionStore } from "./region-editing";

const QUIET: RegionStore = {
  busy: false,
  storing: null,
  failure: null,
  lastStored: null,
  store: () => Promise.resolve(true),
};

/** A version opened: live or not, with changes a visitor doesn't see or not. */
function opened(published: boolean, unpublishedChanges: boolean) {
  return {
    status: "ready" as const,
    values: {},
    published,
    unpublishedChanges,
    changedAt: "2026-11-30T09:00:00.000Z",
    draftable: true,
  };
}

describe("the region's Save", () => {
  it("is saving while a save is under way, not while a publish is", () => {
    expect(
      regionStanding(
        true,
        { ...QUIET, busy: true, storing: "save" },
        opened(true, false)
      ).saveState
    ).toEqual({ kind: "saving" });
    expect(
      regionStanding(
        false,
        { ...QUIET, busy: true, storing: "publish" },
        opened(true, false)
      ).saveState.kind
    ).toBe("saved");
  });

  it("is failed after a refused save, with its reason, and not after a refused publish", () => {
    const failed = { intent: "save" as const, message: "Not saved: offline." };
    expect(
      regionStanding(true, { ...QUIET, failure: failed }, opened(true, false))
        .saveState
    ).toEqual({ kind: "failed", message: "Not saved: offline." });
    expect(
      regionStanding(
        true,
        { ...QUIET, failure: { ...failed, intent: "publish" } },
        opened(true, false)
      ).saveState
    ).toEqual({ kind: "unsaved" });
  });

  it("is saved with the last store's time, else the opened version's own", () => {
    const at = new Date("2026-11-30T10:00:00.000Z");
    expect(
      regionStanding(
        false,
        { ...QUIET, lastStored: { intent: "save", at } },
        opened(true, false)
      ).saveState
    ).toEqual({ kind: "saved", at });
    expect(regionStanding(false, QUIET, opened(true, false)).saveState).toEqual(
      {
        kind: "saved",
        at: new Date("2026-11-30T09:00:00.000Z"),
      }
    );
  });
});

describe("the region's Publish", () => {
  it("is publishing while a publish is under way", () => {
    expect(
      regionStanding(
        false,
        { ...QUIET, busy: true, storing: "publish" },
        opened(true, false)
      ).publishing
    ).toBe(true);
  });

  it("matches the live region when the opened version is live with nothing unseen", () => {
    expect(regionStanding(false, QUIET, opened(true, false)).liveMatches).toBe(
      true
    );
    expect(regionStanding(false, QUIET, opened(true, true)).liveMatches).toBe(
      false
    );
    expect(regionStanding(false, QUIET, opened(false, false)).liveMatches).toBe(
      false
    );
    // Unsaved work is never live.
    expect(regionStanding(true, QUIET, opened(true, false)).liveMatches).toBe(
      false
    );
  });

  it("follows the last store: a publish puts it live, a draft doesn't", () => {
    const at = new Date();
    expect(
      regionStanding(
        false,
        { ...QUIET, lastStored: { intent: "publish", at } },
        opened(true, true)
      ).liveMatches
    ).toBe(true);
    expect(
      regionStanding(
        false,
        { ...QUIET, lastStored: { intent: "save", at } },
        opened(true, false)
      ).liveMatches
    ).toBe(false);
  });
});

describe("what happened in an opening", () => {
  it("is said only while that opening is the one edited", () => {
    // Two openings, the header's and then the footer's: a publish or a
    // refusal in the first says nothing of the second.
    const header = { componentId: "header" } as never;
    const footer = { componentId: "footer" } as never;
    const published = {
      opening: header,
      value: { intent: "publish" as const, at: new Date() },
    };
    expect(ofOpening(published, header)).toBe(published.value);
    expect(ofOpening(published, footer)).toBeNull();
    expect(ofOpening(published, null)).toBeNull();
    expect(ofOpening(null, header)).toBeNull();
  });
});
