/**
 * The step taker every surface sends a step through (the header, the Review
 * section, "Ready to publish?") sends nothing while the review state is read
 * again, whichever control asked: a shortcut, or the comment dialog, whose
 * field keeps its focus and words meanwhile while its Send waits, busy. The
 * controls are drawn busy too, but this is the one place a step is sent, so
 * the hold is kept here as well. A read that fails ends the wait.
 */
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import {
  act,
  createTestQueryClient,
  render,
  screen,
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
    reviewStage: true,
    removedStage: null,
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

describe("a comment being written while the review state is read again", () => {
  const REQUEST: PartReview["steps"][number] = {
    ...APPROVE,
    name: "requestChanges",
    label: "Request changes",
    kind: "request-changes",
    to: "drafting",
    primary: false,
  };

  it("keeps the comment field, its focus and its words; Send waits, busy, and sends nothing", async () => {
    const user = userEvent.setup();
    stepSpy.mockClear();
    stepSpy.mockResolvedValue({ message: "Step taken.", item: {} });
    fetchSpy.mockResolvedValueOnce(answer(part(2, "v7")));
    const queryClient = createTestQueryClient();
    const taker: { current?: StepTaker } = {};
    function Probe(): ReactElement | null {
      taker.current = useStepTaker(post);
      return <>{taker.current.dialog}</>;
    }
    render(<Probe />, { queryClient });
    await waitFor(() => expect(taker.current?.rereading).toBe(false));
    act(() => {
      void taker.current!.take(REQUEST, [part(2, "v7")]);
    });
    const field = await screen.findByLabelText("Comment");
    await user.click(field);
    await user.type(field, "Shorten");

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
    // Still the place being typed in, and typing goes on.
    expect(field).toBeEnabled();
    expect(field).toHaveFocus();
    await user.type(field, " the intro.");
    expect(field).toHaveValue("Shorten the intro.");
    const send = screen.getByRole("button", { name: "Request changes" });
    expect(send).toHaveAttribute("aria-busy", "true");
    expect(send).toHaveAttribute("aria-disabled", "true");
    await user.click(send);
    expect(stepSpy).not.toHaveBeenCalled();

    act(() => land(answer(part(3, "v8"))));
    await waitFor(() => expect(send).not.toHaveAttribute("aria-busy"));
    await user.click(send);
    // Sent with the parts as they were when the step was asked: an approval or a request is of
    // the version the person looked at.
    await waitFor(() =>
      expect(stepSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          comment: "Shorten the intro.",
          seen: [{ part: null, revision: 2, version: "v7" }],
        })
      )
    );
  });

  it("stops being busy when the read fails, so the step can be taken again", async () => {
    stepSpy.mockClear();
    fetchSpy.mockResolvedValueOnce(answer(part(2, "v7")));
    const queryClient = createTestQueryClient();
    const taker: { current?: StepTaker } = {};
    function Probe(): ReactElement | null {
      taker.current = useStepTaker(post);
      return null;
    }
    render(<Probe />, { queryClient });
    await waitFor(() => expect(taker.current?.rereading).toBe(false));
    let fail: (reason: unknown) => void = () => undefined;
    fetchSpy.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        fail = reject;
      })
    );
    act(() => {
      void queryClient.invalidateQueries({
        queryKey: reviewKeys.document(post),
      });
    });
    await waitFor(() => expect(taker.current?.rereading).toBe(true));
    act(() => fail(new Error("Service unavailable")));
    await waitFor(() => expect(taker.current?.rereading).toBe(false));
  });
});
