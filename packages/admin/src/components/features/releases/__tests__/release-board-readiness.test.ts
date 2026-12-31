/**
 * A board tile's one readiness line, in the list row's words.
 *
 * The tile says whether its release is ready the way the row does ("All 3
 * ready", "1 needs a fix", "Open to check"), and a stopped release says why it
 * stopped, where one problem explains it. A release with nothing to check, and
 * one in Done, say nothing.
 */
import { describe, expect, it } from "vitest";

import type {
  Release,
  ReleaseListTab,
  ReleaseReadinessEntry,
  ReleaseReadinessFinding,
} from "@admin/types/releases";

import { releaseBoardReadiness } from "../release-board";
import { describeStopReason } from "../release-problems";
import type { ReleaseRowReadiness } from "../ReleaseListCells";

function finding(
  over: Partial<ReleaseReadinessFinding> & { memberId: string; code: string }
): ReleaseReadinessFinding {
  return {
    source: "core",
    action: "publish",
    scopeKind: "collection",
    scopeSlug: "posts",
    entryId: `e-${over.memberId}`,
    ...over,
  };
}

function checked(
  hard: ReleaseReadinessFinding[],
  extra: Partial<Extract<ReleaseReadinessEntry, { checked: true }>> = {}
): ReleaseRowReadiness {
  return {
    status: "known",
    entry: { releaseId: "r", checked: true, hard, soft: [], ...extra },
  };
}

function releaseOf(
  state: Release["state"],
  total = 3
): Pick<Release, "state" | "memberCounts"> {
  return { state, memberCounts: { total, goLive: total, comeDown: 0 } };
}

const line = (
  state: Release["state"],
  tab: ReleaseListTab,
  readiness: ReleaseRowReadiness,
  total = 3
) => releaseBoardReadiness(releaseOf(state, total), tab, readiness);

describe("a board tile's readiness line", () => {
  it("says a draft with nothing to fix is ready, quietly", () => {
    expect(line("draft", "drafts", checked([]))).toEqual({
      kind: "words",
      text: "All 3 ready",
      needsAction: false,
    });
  });

  it("says a release of one document is ready in the row's word for one", () => {
    expect(line("scheduled", "upcoming", checked([]), 1)).toMatchObject({
      text: "Ready",
    });
  });

  it("counts the documents that need a fix, by document, not by problem", () => {
    // One document missing two fields is ONE document to fix.
    const readiness = checked([
      finding({ memberId: "m1", code: "REQUIRED_FIELD_MISSING" }),
      finding({ memberId: "m1", code: "FIELD_INVALID" }),
    ]);
    expect(line("scheduled", "upcoming", readiness)).toEqual({
      kind: "words",
      text: "1 needs a fix",
      needsAction: true,
    });
  });

  it("counts a problem in a document the reader can't view as one to fix", () => {
    const readiness = checked([], {
      hidden: [
        {
          scopeKind: "collection",
          scopeSlug: "pages",
          count: 2,
          hard: 2,
          soft: 0,
        },
      ],
    });
    expect(line("scheduled", "upcoming", readiness)).toMatchObject({
      text: "2 need a fix",
      needsAction: true,
    });
  });

  it("says an overdue release's readiness as any scheduled one's", () => {
    const readiness = checked([
      finding({ memberId: "m1", code: "REQUIRED_FIELD_MISSING" }),
    ]);
    expect(line("scheduled", "attention", readiness)).toMatchObject({
      text: "1 needs a fix",
    });
  });

  it("leaves a release too large for the page's check to its own page", () => {
    expect(
      line("scheduled", "upcoming", {
        status: "known",
        entry: { releaseId: "r", checked: false, reason: "over-member-limit" },
      })
    ).toEqual({ kind: "words", text: "Open to check", needsAction: false });
  });

  it("says when the check could not be made, rather than nothing", () => {
    expect(line("scheduled", "upcoming", { status: "failed" })).toMatchObject({
      text: "Could not check",
    });
    // The read answered, but not for this release.
    expect(
      line("scheduled", "upcoming", { status: "known", entry: undefined })
    ).toMatchObject({ text: "Could not check" });
  });

  it("holds the line's place while the check is on its way", () => {
    expect(line("scheduled", "upcoming", { status: "pending" })).toEqual({
      kind: "pending",
    });
  });

  it("says why a stopped release stopped, where one problem explains it", () => {
    const readiness = checked([
      finding({ memberId: "m1", code: "AUTHOR_MAY_NOT_ACT" }),
    ]);
    expect(line("blocked", "attention", readiness)).toEqual({
      kind: "words",
      text: "Author can no longer publish 1 document",
      needsAction: true,
    });
  });

  it("says how many need a fix where a stopped release has several kinds of problem", () => {
    const readiness = checked([
      finding({ memberId: "m1", code: "AUTHOR_MAY_NOT_ACT" }),
      finding({ memberId: "m2", code: "REQUIRED_FIELD_MISSING" }),
    ]);
    expect(line("blocked", "attention", readiness)).toMatchObject({
      text: "2 need a fix",
      needsAction: true,
    });
  });

  it("says a stopped release whose problems were fixed is ready, as its row does", () => {
    expect(line("blocked", "attention", checked([]))).toMatchObject({
      text: "All 3 ready",
      needsAction: false,
    });
  });

  it("says nothing for a release in Done, which has nothing left to get ready", () => {
    expect(line("published", "done", checked([]))).toEqual({ kind: "none" });
    expect(line("cancelled", "done", checked([]))).toEqual({ kind: "none" });
  });

  it("says nothing for a release with no documents, which has nothing to check", () => {
    expect(line("draft", "drafts", { status: "pending" }, 0)).toEqual({
      kind: "none",
    });
    expect(
      releaseBoardReadiness({ state: "draft" }, "drafts", { status: "failed" })
    ).toEqual({ kind: "none" });
  });
});

describe("why a stopped release stopped", () => {
  it("counts documents, not problems", () => {
    expect(
      describeStopReason({
        hard: [
          finding({ memberId: "m1", code: "NOT_APPROVED" }),
          finding({ memberId: "m1", code: "NOT_APPROVED" }),
        ],
      })
    ).toBe("1 document isn't approved");
    expect(
      describeStopReason({
        hard: [
          finding({ memberId: "m1", code: "NOT_APPROVED" }),
          finding({ memberId: "m2", code: "NOT_APPROVED" }),
        ],
      })
    ).toBe("2 documents aren't approved");
  });

  it("names the act the author may no longer perform", () => {
    expect(
      describeStopReason({
        hard: [
          finding({
            memberId: "m1",
            code: "AUTHOR_MAY_NOT_ACT",
            action: "unpublish",
          }),
        ],
      })
    ).toBe("Author can no longer unpublish 1 document");
    expect(
      describeStopReason({
        hard: [
          finding({ memberId: "m1", code: "AUTHOR_MAY_NOT_ACT" }),
          finding({
            memberId: "m2",
            code: "AUTHOR_MAY_NOT_ACT",
            action: "unpublish",
          }),
        ],
      })
    ).toBe("Author can no longer publish or unpublish 2 documents");
  });

  it.each([
    ["REQUIRED_FIELD_MISSING", "1 document is missing a required field"],
    ["FIELD_INVALID", "1 document has a field that isn't valid"],
    ["FIELD_NOT_PERMITTED", "Author can no longer change 1 document"],
    ["DOCUMENT_GONE", "1 document no longer exists"],
    ["ENTITY_REMOVED_FROM_CODE", "A release can't move 1 document"],
    ["NO_LIFECYCLE", "A release can't move 1 document"],
    ["COMPANION_WITHOUT_LIFECYCLE", "A release can't move 1 document"],
    [
      "DRAFT_HELD_IN_LOCALE",
      "1 document has changes waiting in another language",
    ],
    ["AUTHOR_GONE", "The author of 1 document was deleted or deactivated"],
    ["NO_AUTHOR", "No author was recorded for 1 document"],
    ["LOCALE_SCOPED", "1 document names a single language"],
  ])("says %s in words", (code, words) => {
    expect(
      describeStopReason({ hard: [finding({ memberId: "m1", code })] })
    ).toBe(words);
  });

  it("has no one reason for several kinds of problem, a hidden one, an unknown code, or none", () => {
    expect(
      describeStopReason({
        hard: [
          finding({ memberId: "m1", code: "NOT_APPROVED" }),
          finding({ memberId: "m2", code: "DOCUMENT_GONE" }),
        ],
      })
    ).toBeNull();
    expect(
      describeStopReason({
        hard: [finding({ memberId: "m1", code: "NOT_APPROVED" })],
        hidden: [
          {
            scopeKind: "collection",
            scopeSlug: "pages",
            count: 1,
            hard: 1,
            soft: 0,
          },
        ],
      })
    ).toBeNull();
    expect(
      describeStopReason({
        hard: [finding({ memberId: "m1", code: "A_CHECK_FROM_A_PLUGIN" })],
      })
    ).toBeNull();
    expect(describeStopReason({ hard: [] })).toBeNull();
  });
});
