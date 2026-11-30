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
    const failed = { intent: "save" as const, reason: "offline." };
    expect(
      regionStanding(true, { ...QUIET, failure: failed }, opened(true, false))
        .saveState
    ).toEqual({ kind: "failed", message: "offline." });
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

  it("reads the lifecycle from the opened version: live or not, with changes beside it or not", () => {
    const of = (published: boolean, unpublishedChanges: boolean) => {
      const { status, everPublished, hasWorkingDraft } = regionStanding(
        false,
        QUIET,
        opened(published, unpublishedChanges)
      ).lifecycle;
      return { status, everPublished, hasWorkingDraft };
    };
    expect(of(true, false)).toEqual({
      status: "published",
      everPublished: true,
      hasWorkingDraft: false,
    });
    expect(of(true, true)).toEqual({
      status: "published",
      everPublished: true,
      hasWorkingDraft: true,
    });
    expect(of(false, false)).toEqual({
      status: "draft",
      everPublished: false,
      hasWorkingDraft: false,
    });
  });

  it("follows the last store: a publish puts it live with nothing beside it, a draft leaves changes beside it", () => {
    const at = new Date();
    const published = regionStanding(
      false,
      { ...QUIET, lastStored: { intent: "publish", at } },
      opened(false, true)
    ).lifecycle;
    expect(published).toMatchObject({
      status: "published",
      everPublished: true,
      hasWorkingDraft: false,
    });
    const drafted = regionStanding(
      false,
      { ...QUIET, lastStored: { intent: "save", at } },
      opened(true, false)
    ).lifecycle;
    expect(drafted).toMatchObject({
      status: "published",
      hasWorkingDraft: true,
    });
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
