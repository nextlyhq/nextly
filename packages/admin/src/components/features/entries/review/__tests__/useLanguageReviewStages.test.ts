/**
 * Each language's stage for the Languages panel, read from the review state: its words and the
 * shape of its kind, and for a language left in a stage the workflow no longer has, that stage
 * named with what it is treated as, by the dashed square.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { renderHook } from "@admin/__tests__/utils";
import type { PartReview } from "@admin/types/workflows";

import { useLanguageReviewStages } from "../useLanguageReviewStages";

const { reviewState } = vi.hoisted(() => ({ reviewState: vi.fn() }));
vi.mock("@admin/hooks/queries/useReviewState", () => ({
  useReviewState: () => reviewState(),
}));

const page = {
  scopeKind: "collection" as const,
  scopeSlug: "pages",
  entryId: "p1",
};

function part(over: Partial<PartReview>): PartReview {
  return {
    part: null,
    stage: "drafting",
    stageLabel: "Drafting",
    stageColour: null,
    publishable: false,
    reviewStage: false,
    enteredAt: null,
    enteredBy: null,
    assignee: null,
    dueAt: null,
    approval: null,
    revision: 1,
    version: "v1",
    reviewedVersionNo: null,
    steps: [],
    waitingFor: null,
    lastMove: null,
    removedStage: null,
    ...over,
  };
}

describe("useLanguageReviewStages", () => {
  beforeEach(() => reviewState.mockReset());

  it("names a language left in a removed stage, and what it is treated as, by the dashed square", () => {
    reviewState.mockReturnValue({
      data: {
        attached: true,
        review: {
          workflow: { slug: "review", label: "Review" },
          mayPublishWithoutReview: false,
          parts: [
            part({
              part: "de",
              stage: "inReview",
              stageLabel: "In review",
              reviewStage: true,
            }),
            part({
              part: "fr",
              removedStage: { name: "factCheck", label: "Fact check" },
            }),
            part({ part: null }),
          ],
        },
      },
    });
    const { result } = renderHook(() => useLanguageReviewStages(page));
    expect(result.current).toEqual({
      de: { label: "In review", shape: "in-review" },
      fr: {
        label: "Fact check (removed) · treated as Drafting",
        shape: "removed",
      },
    });
  });
});
