/**
 * The editor's header under a workflow, as an author sees it: the review state
 * is read, the next step leads, and each step is sent with what the person saw.
 * Where no workflow is attached the header is exactly today's.
 */
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { FormProvider, useForm } from "react-hook-form";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen, waitFor, within } from "@admin/__tests__/utils";
import type { DocumentReview, PartReview } from "@admin/types/workflows";

import { BarUnderTest } from "../../EntryForm/__tests__/bar-under-test";
import { useEditorReview } from "../useEditorReview";

const { fetchSpy, stepSpy, held } = vi.hoisted(() => ({
  fetchSpy: vi.fn(),
  stepSpy: vi.fn(),
  held: { slugs: new Set<string>() },
}));

vi.mock("@admin/services/workflowApi", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/services/workflowApi")>()),
  fetchReviewState: fetchSpy,
  takeWorkflowStep: stepSpy,
}));
vi.mock("@admin/hooks/useCan", () => ({
  useCan: (slug: string) => held.slugs.has(slug),
}));
vi.mock("@admin/hooks/useHasPermission", () => ({
  useHasPermission: () => (slug: string) => held.slugs.has(slug),
}));
vi.mock("@admin/hooks/useCurrentUserId", () => ({
  useCurrentUserId: () => "me",
}));

const post = {
  scopeKind: "collection" as const,
  scopeSlug: "posts",
  entryId: "e1",
};

function part(over: Partial<PartReview> = {}): PartReview {
  return {
    part: null,
    stage: "drafting",
    stageLabel: "Drafting",
    stageColour: null,
    publishable: false,
    reviewStage: false,
    removedStage: null,
    enteredAt: null,
    enteredBy: null,
    assignee: null,
    dueAt: null,
    approval: null,
    revision: 2,
    version: "v7",
    steps: [
      {
        name: "submit",
        label: "Submit for review",
        kind: "submit",
        to: "inReview",
        mayTake: true,
        primary: true,
        commentRequired: false,
      },
    ],
    waitingFor: null,
    lastMove: null,
    reviewedVersionNo: null,
    ...over,
  };
}

/** In review, with whether the server says this person may take its steps. */
function inReview(mayTake: boolean): Partial<PartReview> {
  return {
    stage: "inReview",
    stageLabel: "In review",
    steps: [
      {
        name: "approve",
        label: "Approve",
        kind: "approve",
        to: "approved",
        mayTake,
        primary: true,
        commentRequired: false,
      },
      {
        name: "requestChanges",
        label: "Request changes",
        kind: "request-changes",
        to: "drafting",
        mayTake,
        primary: false,
        commentRequired: false,
      },
    ],
    waitingFor: { kind: "roles", roles: [{ id: "r1", name: "Editors" }] },
  };
}

function attached(...parts: PartReview[]): {
  attached: true;
  review: DocumentReview;
} {
  return {
    attached: true,
    review: {
      workflow: { slug: "review", label: "Review" },
      parts,
      mayPublishWithoutReview: false,
    },
  };
}

function Editor({
  withReview = true,
  isDirty = false,
  canEdit = true,
  locale,
  workflowExpected,
  stamp,
}: {
  withReview?: boolean;
  isDirty?: boolean;
  canEdit?: boolean;
  locale?: string;
  workflowExpected?: boolean;
  /** The document's stored stamp, which a save moves. */
  stamp?: string;
}): ReactElement {
  const methods = useForm({ defaultValues: { title: "Hello" } });
  const review = useEditorReview({
    document: post,
    locale,
    isDirty,
    ...(stamp === undefined ? {} : { storedStamp: stamp }),
    ...(workflowExpected === undefined ? {} : { workflowExpected }),
  });
  return (
    <FormProvider {...methods}>
      <div data-testid="header">
        <BarUnderTest
          mode="edit"
          hasStatus
          draftsEnabled
          isDirty={isDirty}
          canEdit={canEdit}
          entry={{ id: "e1", title: "Hello", status: "draft" }}
          collectionSlug="posts"
          onSaveDraft={vi.fn()}
          onPublish={vi.fn()}
          onSaveWorkingDraft={vi.fn()}
          onUnpublish={vi.fn()}
          {...(withReview && review.binding !== undefined
            ? { review: review.binding }
            : {})}
        />
        {withReview ? review.dialog : null}
      </div>
    </FormProvider>
  );
}

/**
 * Markup with React's and Radix's generated ids taken out: they count up
 * from one mount to the next, so two renders of the same header differ only
 * there, and the property under test is everything else.
 */
function withoutIds(html: string): string {
  return html.replace(/(radix-)?_r_[a-z0-9]+_/g, "<id>");
}

/**
 * Whether the header's leading control is held by the model: drawn pressable,
 * with a lock, and described by why, never disabled (`HeldPress`).
 */
function expectHeld(control: HTMLElement, reason: string): void {
  expect(control).toBeEnabled();
  expect(control).toHaveAttribute("data-held");
  expect(control).toHaveAttribute("title", reason);
  expect(control).toHaveAccessibleDescription(reason);
}

beforeEach(() => {
  vi.clearAllMocks();
  held.slugs = new Set(["update-posts", "publish-posts"]);
  stepSpy.mockResolvedValue({ message: "Step taken.", item: {} });
});

describe("the editor's next step under a workflow", () => {
  it("draws today's header, byte for byte, where no workflow is attached", async () => {
    fetchSpy.mockResolvedValue({ attached: false });
    const today = render(<Editor withReview={false} />);
    const todayHtml = withoutIds(today.getByTestId("header").innerHTML);
    today.unmount();

    render(<Editor />);
    await waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    // Settled: the answer is in, and still nothing of the review is drawn.
    await waitFor(() =>
      expect(withoutIds(screen.getByTestId("header").innerHTML)).toBe(todayHtml)
    );
  });

  it("holds Publish while the review state is being read, rather than offering it as free", async () => {
    fetchSpy.mockReturnValue(new Promise(() => undefined));
    render(<Editor />);
    await waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    expectHeld(
      screen.getByRole("button", { name: /^publish$/i }),
      "Checking the review…"
    );
  });

  it("offers Publish while the review state is read where the page knows no workflow is attached", async () => {
    fetchSpy.mockReturnValue(new Promise(() => undefined));
    render(<Editor workflowExpected={false} />);
    await waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: /^publish$/i })).toBeEnabled();
  });

  it("keeps Publish held, saying so, where the review state cannot be read", async () => {
    fetchSpy.mockRejectedValue(new Error("Service unavailable"));
    render(<Editor />);
    await waitFor(() =>
      expectHeld(
        screen.getByRole("button", { name: /^publish$/i }),
        "The review state couldn't be read. Reload the page to try again."
      )
    );
  });

  it("leads a writer in drafting with Submit for review, sent with what they saw", async () => {
    held.slugs = new Set(["update-posts"]);
    fetchSpy.mockResolvedValue(attached(part()));
    render(<Editor />);
    const submit = await screen.findByRole("button", {
      name: "Submit for review",
    });
    await userEvent.click(submit);
    await waitFor(() =>
      expect(stepSpy).toHaveBeenCalledWith({
        document: { collection: "posts", id: "e1" },
        step: "submit",
        parts: [null],
        seen: [{ part: null, revision: 2, version: "v7" }],
      })
    );
  });

  it("says a step taken from the header to assistive technology, not only in a toast", async () => {
    held.slugs = new Set(["update-posts"]);
    fetchSpy.mockResolvedValue(attached(part()));
    render(<Editor />);
    await userEvent.click(
      await screen.findByRole("button", { name: "Submit for review" })
    );
    await waitFor(() =>
      expect(
        Array.from(
          document.querySelectorAll('[role="status"][aria-live="polite"]')
        ).map(region => region.textContent?.trim())
      ).toContain("Submit for review: done.")
    );
  });

  it("holds the step while the page has unsaved changes", async () => {
    fetchSpy.mockResolvedValue(attached(part()));
    render(<Editor isDirty />);
    const submit = await screen.findByRole("button", {
      name: "Submit for review",
    });
    expectHeld(submit, "Save your changes first.");
  });

  it("holds every step while one is on its way, so a second click sends nothing", async () => {
    held.slugs = new Set(["approve-posts"]);
    let answer: (value: unknown) => void = () => undefined;
    stepSpy.mockReturnValue(
      new Promise(resolve => {
        answer = resolve;
      })
    );
    fetchSpy.mockResolvedValue(attached(part(inReview(true))));
    render(<Editor canEdit={false} />);
    const approve = () => screen.getByRole("button", { name: "Approve" });
    await userEvent.click(
      await screen.findByRole("button", { name: "Approve" })
    );
    await waitFor(() => expectHeld(approve(), "Taking the step…"));
    expect(
      screen.getByRole("button", { name: "Request changes…" })
    ).toBeDisabled();
    // Pressed while held, it opens its reason and sends nothing.
    await userEvent.click(approve());
    expect(stepSpy).toHaveBeenCalledTimes(1);

    // Answered, the steps are offered again.
    answer({ message: "Step taken.", item: {} });
    await waitFor(() => expect(approve()).not.toHaveAttribute("data-held"));
  });

  it("leads a reviewer with Approve, and asks a comment before requesting changes", async () => {
    held.slugs = new Set(["approve-posts"]);
    fetchSpy.mockResolvedValue(attached(part(inReview(true))));
    render(<Editor canEdit={false} />);
    expect(
      await screen.findByRole("button", { name: "Approve" })
    ).toBeEnabled();

    // Its word ends in an ellipsis: it asks for a comment first.
    await userEvent.click(
      screen.getByRole("button", { name: "Request changes…" })
    );
    const dialog = await screen.findByRole("dialog");
    const send = within(dialog).getByRole("button", {
      name: "Request changes",
    });
    // A comment is required: nothing is sent without one.
    expect(send).toBeDisabled();
    await userEvent.type(
      within(dialog).getByRole("textbox"),
      "  The intro needs a source.  "
    );
    await userEvent.click(send);
    await waitFor(() =>
      expect(stepSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          step: "requestChanges",
          comment: "The intro needs a source.",
        })
      )
    );
  });

  it("holds Publish for a publisher until the part is approved, saying who it waits for", async () => {
    held.slugs = new Set(["update-posts", "publish-posts"]);
    fetchSpy.mockResolvedValue(attached(part(inReview(false))));
    render(<Editor />);
    await screen.findByRole("button", { name: /^publish$/i });
    await waitFor(() =>
      expectHeld(
        screen.getByRole("button", { name: /^publish$/i }),
        "Needs approval: In review, waiting for Editors"
      )
    );
  });

  it("offers no step the server says the person may not take, whatever they hold", async () => {
    // The permission a step names is the server's to judge, with the step's
    // other checks (a refused self-approval): holding approve-posts is not
    // enough where it says no.
    held.slugs = new Set(["approve-posts", "publish-posts"]);
    fetchSpy.mockResolvedValue(attached(part(inReview(false))));
    render(<Editor canEdit={false} />);
    // Settled on the review state: Publish is held for approval.
    const publish = await screen.findByRole("button", { name: /^publish$/i });
    await waitFor(() =>
      expect(publish).toHaveAttribute(
        "title",
        "Needs approval: In review, waiting for Editors"
      )
    );
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^Request changes/ })
    ).toBeNull();
  });

  it("leads with the stage's primary step, whatever its kind", async () => {
    held.slugs = new Set(["approve-posts"]);
    fetchSpy.mockResolvedValue(
      attached(
        part({
          ...inReview(true),
          steps: [
            {
              name: "approve",
              label: "Approve",
              kind: "approve",
              to: "approved",
              mayTake: true,
              primary: false,
              commentRequired: false,
            },
            {
              name: "legal",
              label: "Send to legal",
              kind: "move",
              to: "legal",
              mayTake: true,
              primary: true,
              commentRequired: false,
            },
          ],
        })
      )
    );
    render(<Editor canEdit={false} />);
    const lead = await screen.findByRole("button", { name: "Send to legal" });
    // The move leads, drawn as the primary control; Approve is a row of its
    // menu, never a second button beside it.
    expect(lead).toHaveAttribute("data-primary", "true");
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: "More ways to publish" })
    );
    expect(
      await screen.findByRole("menuitem", { name: "Approve" })
    ).toBeInTheDocument();
  });

  it("asks a comment before any step whose definition requires one, not only a request for changes", async () => {
    fetchSpy.mockResolvedValue(
      attached(
        part({
          steps: [
            {
              name: "submit",
              label: "Submit for review",
              kind: "submit",
              to: "inReview",
              mayTake: true,
              primary: true,
              commentRequired: true,
            },
          ],
        })
      )
    );
    render(<Editor />);
    // Its word ends in an ellipsis: it asks for a comment first.
    await userEvent.click(
      await screen.findByRole("button", { name: "Submit for review…" })
    );
    const dialog = await screen.findByRole("dialog");
    const send = within(dialog).getByRole("button", {
      name: "Submit for review",
    });
    expect(send).toBeDisabled();
    expect(stepSpy).not.toHaveBeenCalled();
    const comment = within(dialog).getByRole("textbox");
    // The server's limit on a step's comment.
    expect(comment).toHaveAttribute("maxLength", "4000");
    await userEvent.type(comment, "Ready for the desk.");
    await userEvent.click(send);
    await waitFor(() =>
      expect(stepSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          step: "submit",
          comment: "Ready for the desk.",
        })
      )
    );
  });

  it("keeps a label that already ends in three dots as it is, adding no second ellipsis", async () => {
    fetchSpy.mockResolvedValue(
      attached(
        part({
          steps: [
            {
              name: "submit",
              label: "Send for review...",
              kind: "submit",
              to: "inReview",
              mayTake: true,
              primary: true,
              commentRequired: true,
            },
          ],
        })
      )
    );
    render(<Editor />);
    expect(
      await screen.findByRole("button", { name: "Send for review..." })
    ).toBeInTheDocument();
    expect(screen.queryByText(/\.\.\.…/)).toBeNull();
  });

  it("acts on the shared fields where the language on screen is live and they wait", async () => {
    fetchSpy.mockResolvedValue(
      attached(
        part({ part: "es", stage: null, stageLabel: null, steps: [] }),
        part({ part: null, revision: 5, version: "v9" })
      )
    );
    render(<Editor locale="es" />);
    await userEvent.click(
      await screen.findByRole("button", { name: "Submit for review" })
    );
    await waitFor(() =>
      expect(stepSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          step: "submit",
          parts: [null],
          seen: [{ part: null, revision: 5, version: "v9" }],
        })
      )
    );
  });

  it("offers a step on the parts it moves together only where every one of them may take it", async () => {
    held.slugs = new Set(["publish-posts"]);
    const review = inReview(true);
    const refusedOnShared = {
      ...review,
      steps: (review.steps ?? []).map(step =>
        step.name === "approve" ? { ...step, mayTake: false } : step
      ),
    };
    fetchSpy.mockResolvedValue(
      attached(
        part({ ...review, part: "es" }),
        part({ ...refusedOnShared, part: null })
      )
    );
    render(<Editor canEdit={false} locale="es" />);
    const publish = await screen.findByRole("button", { name: /^publish$/i });
    await waitFor(() =>
      expect(publish).toHaveAttribute(
        "title",
        "Needs approval: In review, waiting for Editors"
      )
    );
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });

  it("works for a Single from its review state alone", async () => {
    held.slugs = new Set(["update-home"]);
    fetchSpy.mockResolvedValue(attached(part()));
    function SingleEditor(): ReactElement {
      const methods = useForm();
      const review = useEditorReview({
        document: { scopeKind: "single", scopeSlug: "home", entryId: "s1" },
        locale: undefined,
        isDirty: false,
      });
      return (
        <FormProvider {...methods}>
          <BarUnderTest
            mode="edit"
            hasStatus
            entry={{ id: "s1", status: "draft" }}
            collectionSlug="home"
            onSaveDraft={vi.fn()}
            onPublish={vi.fn()}
            {...(review.binding === undefined
              ? {}
              : { review: review.binding })}
          />
        </FormProvider>
      );
    }
    render(<SingleEditor />);
    await userEvent.click(
      await screen.findByRole("button", { name: "Submit for review" })
    );
    await waitFor(() =>
      expect(stepSpy).toHaveBeenCalledWith(
        expect.objectContaining({ document: { single: "home" } })
      )
    );
  });
});

describe("right after a save, while the review state is read again", () => {
  /** A read of the review state held open until the test lets it land. */
  function pendingRead(): (answer: unknown) => void {
    let land: (answer: unknown) => void = () => undefined;
    fetchSpy.mockReturnValueOnce(
      new Promise(resolve => {
        land = resolve;
      })
    );
    return answer => land(answer);
  }

  it("holds Approve busy, sends nothing pressed meanwhile, then sends the new parts' revision and version", async () => {
    const user = userEvent.setup();
    held.slugs = new Set(["update-posts"]);
    fetchSpy.mockResolvedValueOnce(
      attached(part({ ...inReview(true), revision: 2, version: "v7" }))
    );
    const view = render(<Editor stamp="before" />);
    const approve = await screen.findByRole("button", { name: "Approve" });
    expect(approve).not.toHaveAttribute("aria-busy");

    // The save moves the stamp, and the editor reads the review again.
    const land = pendingRead();
    view.rerender(<Editor stamp="after" />);
    await waitFor(() => expect(approve).toHaveAttribute("aria-busy", "true"));
    // The same control, still focusable, so a keyboard user keeps their place.
    expect(screen.getByRole("button", { name: "Approve" })).toBe(approve);
    expect(approve).toBeEnabled();
    approve.focus();
    await user.keyboard("{Enter}");
    await user.click(approve);
    expect(stepSpy).not.toHaveBeenCalled();
    expect(approve).toHaveFocus();

    land(attached(part({ ...inReview(true), revision: 3, version: "v8" })));
    await waitFor(() => expect(approve).not.toHaveAttribute("aria-busy"));
    await user.click(approve);
    await waitFor(() =>
      expect(stepSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          step: "approve",
          seen: [{ part: null, revision: 3, version: "v8" }],
        })
      )
    );
    expect(stepSpy).toHaveBeenCalledTimes(1);
  });

  it("holds Publish busy where the stage allows publishing, until the read lands", async () => {
    held.slugs = new Set(["update-posts", "publish-posts"]);
    const approvedPart = part({
      stage: "approved",
      stageLabel: "Approved",
      publishable: true,
      steps: [],
    });
    fetchSpy.mockResolvedValueOnce(attached(approvedPart));
    const view = render(<Editor stamp="before" />);
    const publish = await screen.findByRole("button", { name: /^publish$/i });
    await waitFor(() => expect(publish).not.toHaveAttribute("data-held"));

    const land = pendingRead();
    view.rerender(<Editor stamp="after" />);
    await waitFor(() => expect(publish).toHaveAttribute("aria-busy", "true"));
    land(attached(approvedPart));
    await waitFor(() => expect(publish).not.toHaveAttribute("aria-busy"));
  });
});

describe("a held Publish, pressed in the editor", () => {
  it("opens Ready to publish? naming the stage, who it waits for, and who can approve it", async () => {
    const user = userEvent.setup();
    held.slugs = new Set(["update-posts", "publish-posts"]);
    fetchSpy.mockResolvedValue(attached(part(inReview(false))));
    render(<Editor />);
    const publish = await screen.findByRole("button", { name: /^publish$/i });
    await waitFor(() =>
      expectHeld(publish, "Needs approval: In review, waiting for Editors")
    );
    await user.click(publish);
    const panel = await screen.findByRole("dialog", {
      name: "Ready to publish?",
    });
    expect(panel).toHaveTextContent("Not approved yet");
    expect(panel).toHaveTextContent("In review, waiting for Editors.");
    expect(panel).toHaveTextContent(
      "Anyone with the Editors role can approve it."
    );
    expect(stepSpy).not.toHaveBeenCalled();
  });
});
