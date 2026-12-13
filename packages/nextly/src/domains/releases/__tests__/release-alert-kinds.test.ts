/**
 * The two release alerts as declared: site problems, critical, fixed by the
 * Releases page's rule, and seen by whoever may read releases.
 *
 * Critical is what sends their email at once and keeps a person from turning
 * off both channels. No `audience`: it would hide the alert from a creator
 * who may not publish releases, and the creator is told too. Who receives one
 * is decided where it is recorded (`ReleasesRepository`).
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  clearNoticeKindsForTests,
  registerNoticeKind,
} from "../../notices/notice-kinds";
import { mayReadReleaseNotices } from "../release-notice-links";
import { RELEASE_OVERDUE_NOTICE } from "../release-overdue-notice";
import { RELEASE_STOPPED_NOTICE } from "../release-stopped-notice";

afterEach(() => clearNoticeKindsForTests());

describe.each([
  ["stopped", RELEASE_STOPPED_NOTICE],
  ["overdue", RELEASE_OVERDUE_NOTICE],
] as const)("the release %s alert", (_name, kind) => {
  it("is a critical alert, fixed by the releases area's rule", () => {
    expect(kind.intent).toBe("operational");
    expect(kind.critical).toBe(true);
    expect(typeof kind.resolve).toBe("function");
  });

  it("names no audience, so a creator who may not publish still sees it", () => {
    expect(kind.audience).toBeUndefined();
    expect(kind.visible).toBe(mayReadReleaseNotices);
  });
});

// Each on its own: the two kinds carry different snapshots, so they are
// registered by their own types rather than as one union.
it("registers both release alerts", () => {
  expect(() => registerNoticeKind(RELEASE_STOPPED_NOTICE)).not.toThrow();
  expect(() => registerNoticeKind(RELEASE_OVERDUE_NOTICE)).not.toThrow();
});
