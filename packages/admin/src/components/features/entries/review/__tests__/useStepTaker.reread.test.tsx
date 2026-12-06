/**
 * The step taker every surface sends a step through (the header, the Review
 * section, "Ready to publish?") sends nothing while the review state is read
 * again, whichever control asked: a comment dialog opened before a save and
 * answered after it, or a shortcut. The controls are drawn busy too, but this
 * is the one place a step is sent, so the hold is kept here as well.
 */
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import {
  act,
  createTestQueryClient,
  render,
  waitFor,
} from "@admin/__tests__/utils";
import { reviewKeys } from "@admin/hooks/queries/useReviewState";
import type { PartReview } from "@admin/types/workflows";

import { useStepTaker, type StepTaker } from "../useStepTaker";

const { fetchSpy, stepSpy } = vi.hoisted(() => ({
  fetchSpy: vi.fn(),
  stepSpy: vi.fn(),
}));

vi.mock("@admin/services/workflowApi", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/services/workflowApi")>()),
  fetchReviewState: fetchSpy,
  takeWorkflowStep: stepSpy,
}));

const post = {
  scopeKind: "collection" as const,
  scopeSlug: "posts",
  entryId: "e1",
};

const APPROVE: PartReview["steps"][number] = {
  name: "approve",
  label: "Approve",
  kind: "approve",
  to: "approved",
  mayTake: true,
  primary: true,
  commentRequired: false,
};

function part(revision: number, version: string): PartReview {
  return {
    part: null,
    stage: "inReview",
    stageLabel: "In review",
    stageColour: null,
    publishable: false,
    enteredAt: null,
    enteredBy: null,
    assignee: null,
    dueAt: null,
    approval: null,
    revision,
    version,
    reviewedVersionNo: null,
    steps: [APPROVE],
    waitingFor: null,
    lastMove: null,
  };
}

const answer = (each: PartReview) => ({
  attached: true,
  review: {
    workflow: { slug: "review", label: "Review" },
    parts: [each],
    mayPublishWithoutReview: false,
  },
});

describe("a step taken while the review state is read again", () => {
  it("is not sent, and is sent once the read has landed", async () => {
    stepSpy.mockResolvedValue({ message: "Step taken.", item: {} });
    fetchSpy.mockResolvedValueOnce(answer(part(2, "v7")));
    const queryClient = createTestQueryClient();
    const taker: { current?: StepTaker } = {};
    function Probe(): ReactElement | null {
      taker.current = useStepTaker(post);
      return null;
    }
    render(<Probe />, { queryClient });
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(taker.current?.rereading).toBe(false));

    let land: (value: unknown) => void = () => undefined;
    fetchSpy.mockReturnValueOnce(
      new Promise(resolve => {
        land = resolve;
      })
    );
    act(() => {
      void queryClient.invalidateQueries({
        queryKey: reviewKeys.document(post),
      });
    });
    await waitFor(() => expect(taker.current?.rereading).toBe(true));

    const meanwhile = await taker.current!.take(APPROVE, [part(2, "v7")]);
    expect(meanwhile).toMatchObject({ ok: false, reason: "busy" });
    expect(stepSpy).not.toHaveBeenCalled();

    act(() => land(answer(part(3, "v8"))));
    await waitFor(() => expect(taker.current?.rereading).toBe(false));
    const after = await taker.current!.take(APPROVE, [part(3, "v8")]);
    expect(after).toEqual({ ok: true });
    expect(stepSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        seen: [{ part: null, revision: 3, version: "v8" }],
      })
    );
  });
});
