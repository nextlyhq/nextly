/**
 * The Save and Publish pair where a workflow holds publishing, drawn from the
 * real document actions host: the review's leading step takes Publish's
 * place and runs that step, "Request changes…" sits on its arrow, the stage
 * the page stands in is shown beside it, and a Publish the workflow holds
 * opens "Ready to publish?" instead of running.
 */
import { ShortcutProvider } from "@nextlyhq/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTestQueryClient } from "@admin/__tests__/utils";
import type { PartReview } from "@admin/types/workflows";

import type { ReviewStepState } from "../document-actions";
import { DocumentActionsHost } from "../DocumentActionsContext";
import { DocumentSaveAndPublish } from "../DocumentSavePublish";
import type {
  DocumentActionBindingsInput,
  DocumentReviewBinding,
} from "../useDocumentActionBindings";

const { can } = vi.hoisted(() => ({
  can: vi.fn((_permission: string) => true),
}));
vi.mock("@admin/hooks/useCan", () => ({
  useCan: (permission: string) => can(permission),
}));

const ok = { ok: true as const, item: { id: "p1" } };
const draftPage = { id: "p1", title: "Pricing", status: "draft" };

function Providers({ children }: { children: ReactNode }): ReactElement {
  return (
    <QueryClientProvider client={createTestQueryClient()}>
      <ShortcutProvider isApple={false}>{children}</ShortcutProvider>
    </QueryClientProvider>
  );
}

const SUBMIT: ReviewStepState = {
  name: "submit",
  label: "Submit for review",
  kind: "submit",
  held: true,
  primary: true,
};
const APPROVE: ReviewStepState = {
  name: "approve",
  label: "Approve",
  kind: "approve",
  held: true,
  primary: true,
};
const REQUEST: ReviewStepState = {
  name: "request-changes",
  label: "Request changes…",
  kind: "request-changes",
  held: true,
  primary: false,
};

/** The part on screen, standing in `In review`. */
const inReview: PartReview = {
  part: null,
  stage: "review",
  stageLabel: "In review",
  stageColour: null,
  publishable: false,
  reviewStage: true,
  enteredAt: null,
  enteredBy: null,
  assignee: null,
  dueAt: null,
  approval: null,
  revision: 1,
  version: null,
  reviewedVersionNo: null,
  steps: [],
  waitingFor: { kind: "roles", roles: [{ id: "r1", name: "Editors" }] },
  lastMove: null,
  removedStage: null,
};

function review(
  steps: readonly ReviewStepState[],
  takeStep = vi.fn(async (_step: string) => ({ ok: true as const }))
): DocumentReviewBinding {
  return {
    state: {
      stageLabel: "In review",
      publishable: false,
      steps,
      waitingFor: "Editors",
    },
    takeStep,
    part: inReview,
  };
}

function drawn(over: Partial<DocumentActionBindingsInput> = {}) {
  return render(drawnTree(over));
}

/** The pair over a draft page of a workflow collection, with `over`. */
function drawnTree(
  over: Partial<DocumentActionBindingsInput> = {}
): ReactElement {
  const input: DocumentActionBindingsInput = {
    mode: "edit",
    hasStatus: true,
    draftsEnabled: true,
    entry: draftPage,
    collectionSlug: "pages",
    onSaveDraft: vi.fn(async () => ok),
    onSaveWorkingDraft: vi.fn(async () => ok),
    onSaveChanges: vi.fn(async () => ok),
    onPublish: vi.fn(async () => ok),
    onUnpublish: vi.fn(async () => ok),
    workflowAttached: true,
    ...over,
  };
  return tree(input);
}

/** What `drawn` renders, for drawing it again with other input. */
function tree(input: DocumentActionBindingsInput): ReactElement {
  return (
    <Providers>
      <DocumentActionsHost input={input}>
        <DocumentSaveAndPublish />
      </DocumentActionsHost>
    </Providers>
  );
}

const pair = () => screen.getByTestId("document-save-publish");
/**
 * Waits until the leading step has stood still long enough for a pointer
 * press to count: it takes none just after it appears.
 */
const settled = () =>
  waitFor(() => expect(document.querySelector("[data-settling]")).toBeNull(), {
    timeout: 2_000,
  });

beforeEach(() => {
  can.mockImplementation(() => true);
});

describe("the review's leading step takes Publish's place", () => {
  it("an author who may not publish: Submit for review leads, and runs the step", async () => {
    can.mockImplementation(permission => !permission.startsWith("publish-"));
    const takeStep = vi.fn(async (_step: string) => ({ ok: true as const }));
    drawn({ review: review([SUBMIT], takeStep) });

    const step = within(pair()).getByRole("button", {
      name: "Submit for review",
    });
    expect(step.getAttribute("data-action")).toBe("review-step:submit");
    expect(step.getAttribute("data-primary")).toBe("true");
    // Nothing reads Publish beside it.
    expect(pair().querySelector('[data-action="publish"]')).toBeNull();

    await settled();
    await userEvent.click(step);
    expect(takeStep).toHaveBeenCalledWith("submit");
  });

  it("a reviewer: Approve leads, with Request changes… on its arrow", async () => {
    can.mockImplementation(permission => !permission.startsWith("publish-"));
    const takeStep = vi.fn(async (_step: string) => ({ ok: true as const }));
    drawn({ review: review([APPROVE, REQUEST], takeStep) });

    expect(
      within(pair()).getByRole("button", { name: "Approve" })
    ).toBeTruthy();
    // Request changes is not a second button beside it.
    expect(
      within(pair()).queryByRole("button", { name: "Request changes…" })
    ).toBeNull();

    await settled();
    await userEvent.click(
      within(pair()).getByRole("button", { name: "More ways to publish" })
    );
    const row = await screen.findByRole("menuitem", {
      name: "Request changes…",
    });
    await settled();
    await userEvent.click(row);
    expect(takeStep).toHaveBeenCalledWith("request-changes");
  });

  it("shows the stage the page stands in beside the pair", () => {
    can.mockImplementation(permission => !permission.startsWith("publish-"));
    drawn({ review: review([APPROVE, REQUEST]) });

    const stage = screen.getByTestId("document-review-stage");
    expect(stage.textContent).toContain("In review");
    expect(stage.getAttribute("title")).toBe(
      "Review stage: In review, waiting for Editors"
    );
  });

  it("shows no stage where no workflow holds the page", () => {
    drawn({ workflowAttached: false });
    expect(screen.queryByTestId("document-review-stage")).toBeNull();
  });

  it("shows no stage for a part that stands in none, a live page with nothing waiting", () => {
    drawn({
      review: { ...review([]), part: { ...inReview, stage: null } },
    });
    expect(screen.queryByTestId("document-review-stage")).toBeNull();
  });
});

describe("a Publish the workflow holds", () => {
  it("is drawn held and opens Ready to publish?, running nothing", async () => {
    const onPublish = vi.fn(async () => ok);
    // A publisher with no step of their own to take here.
    drawn({ onPublish, review: review([]) });

    const publish = within(pair()).getByRole("button", { name: /Publish/ });
    expect(publish.getAttribute("data-held")).toBe("");

    await settled();
    await userEvent.click(publish);
    expect(
      await screen.findByRole("dialog", { name: "Ready to publish?" })
    ).toBeTruthy();
    expect(onPublish).not.toHaveBeenCalled();
  });
});

describe("a leading step that just appeared", () => {
  it("refuses a pointer press, as it may stand where Save stood, and takes one once it has stood still", async () => {
    can.mockImplementation(permission => !permission.startsWith("publish-"));
    const takeStep = vi.fn(async (_step: string) => ({ ok: true as const }));
    drawn({ review: review([SUBMIT], takeStep) });
    const step = () =>
      within(pair()).getByRole("button", { name: "Submit for review" });

    await userEvent.click(step());
    expect(takeStep).not.toHaveBeenCalled();

    await settled();
    await userEvent.click(step());
    expect(takeStep).toHaveBeenCalledWith("submit");
  });

  it("takes a keyboard press at once, and keeps the step in the focus order", async () => {
    can.mockImplementation(permission => !permission.startsWith("publish-"));
    const takeStep = vi.fn(async (_step: string) => ({ ok: true as const }));
    drawn({ review: review([SUBMIT], takeStep) });
    const step = within(pair()).getByRole("button", {
      name: "Submit for review",
    });

    // Nothing makes it unreachable while it settles.
    expect(pair().querySelector("[inert]")).toBeNull();
    step.focus();
    expect(document.activeElement).toBe(step);
    await userEvent.keyboard("{Enter}");
    expect(takeStep).toHaveBeenCalledWith("submit");
  });

  it("leaves Save settled when only the hidden Publish's words change behind the step", async () => {
    can.mockImplementation(permission => !permission.startsWith("publish-"));
    const live = { ...draftPage, status: "published" };
    const view = drawn({ entry: live, review: review([SUBMIT]) });
    await settled();

    // An edit: Publish, not drawn, would now read "Publish changes".
    view.rerender(
      drawnTree({ entry: live, review: review([SUBMIT]), isDirty: true })
    );

    expect(
      pair()
        .querySelector('[data-action="save"]')
        ?.hasAttribute("data-settling")
    ).toBe(false);
  });
});

describe("a leading step that becomes another step", () => {
  type TakeStep = (step: string) => Promise<{ ok: true }>;
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** The pair with `lead` leading, in `stage`, over the settled step before it. */
  async function movedTo(
    before: { lead: ReviewStepState; stage: string },
    after: { lead: ReviewStepState; stage: string; beside?: ReviewStepState[] }
  ) {
    can.mockImplementation(permission => !permission.startsWith("publish-"));
    const takeStep = vi.fn<TakeStep>(async () => ({ ok: true }));
    const at = (
      { lead, stage }: { lead: ReviewStepState; stage: string },
      beside: ReviewStepState[] = []
    ) =>
      drawnTree({
        review: {
          ...review([lead, ...beside], takeStep),
          part: { ...inReview, stage },
        },
      });
    const view = render(at(before));
    await settled();
    // The clock stands still from the move on, so the press comes just after it
    // however busy the machine is.
    const moved = performance.now();
    const clock = vi.spyOn(performance, "now").mockReturnValue(moved);
    view.rerender(at(after, after.beside));
    return { takeStep, label: after.lead.label, clock };
  }

  /** The second press of a double click, refused, then one after it stood still. */
  async function expectGuarded({
    takeStep,
    label,
    clock,
    runs,
  }: {
    takeStep: ReturnType<typeof vi.fn<TakeStep>>;
    label: string;
    clock: { mockRestore: () => void };
    runs: string;
  }) {
    const step = () => within(pair()).getByRole("button", { name: label });
    await userEvent.click(step());
    expect(takeStep).not.toHaveBeenCalled();

    clock.mockRestore();
    await settled();
    await userEvent.click(step());
    expect(takeStep).toHaveBeenCalledExactlyOnceWith(runs);
  }

  it("refuses a pointer press just after Submit for review becomes Approve, then takes one", async () => {
    const moved = await movedTo(
      { lead: SUBMIT, stage: "drafting" },
      { lead: APPROVE, stage: "review" }
    );
    await expectGuarded({ ...moved, runs: "approve" });
  });

  it("refuses it where the next step has the same label", async () => {
    const moved = await movedTo(
      { lead: { ...APPROVE, name: "editor-approve" }, stage: "review" },
      { lead: { ...APPROVE, name: "legal-approve" }, stage: "legal" }
    );
    await expectGuarded({ ...moved, runs: "legal-approve" });
  });

  it("refuses it where the same step leads from the next stage", async () => {
    const moved = await movedTo(
      { lead: APPROVE, stage: "review" },
      { lead: APPROVE, stage: "legal" }
    );
    await expectGuarded({ ...moved, runs: "approve" });
  });

  it("refuses it where an arrow joins the step, which moves it along", async () => {
    const moved = await movedTo(
      { lead: APPROVE, stage: "review" },
      { lead: APPROVE, stage: "review", beside: [REQUEST] }
    );
    await expectGuarded({ ...moved, runs: "approve" });
  });

  it("takes a keyboard press at once", async () => {
    const { takeStep } = await movedTo(
      { lead: SUBMIT, stage: "drafting" },
      { lead: APPROVE, stage: "review" }
    );
    within(pair()).getByRole("button", { name: "Approve" }).focus();
    await userEvent.keyboard("{Enter}");
    expect(takeStep).toHaveBeenCalledExactlyOnceWith("approve");
  });

  it("stays settled when the same step is drawn again, as an edit does", async () => {
    can.mockImplementation(permission => !permission.startsWith("publish-"));
    const view = drawn({ review: review([SUBMIT]) });
    await settled();

    // New objects each time, as every render and re-read hands over.
    const again: Partial<DocumentActionBindingsInput>[] = [
      { review: review([{ ...SUBMIT }]) },
      { review: review([{ ...SUBMIT }]), isDirty: true },
      {
        review: {
          ...review([{ ...SUBMIT }]),
          part: { ...inReview, revision: 2 },
        },
        isDirty: true,
      },
    ];
    for (const input of again) {
      view.rerender(drawnTree(input));
      expect(document.querySelector("[data-settling]")).toBeNull();
    }
  });
});
