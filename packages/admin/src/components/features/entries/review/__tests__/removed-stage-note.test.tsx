/**
 * A document whose part was left in a stage its workflow no longer has shows
 * a note above the form, in the editor itself: "Stage “Fact check” no longer
 * exists", what the part is treated as and that it can't be published until
 * it is reviewed again, and, only while the document is live, that readers
 * still see the published version. Its "Submit for review" takes the part's
 * leading step through the header's own action, so it sends exactly what the
 * header's would; "What changed" opens the workflow's settings for whoever
 * may open them. A part in a stage the workflow has shows no note.
 */
import { ShortcutProvider } from "@nextlyhq/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  cleanup,
  createTestQueryClient,
  screen,
  waitFor,
} from "@admin/__tests__/utils";
import type { PartReview } from "@admin/types/workflows";

const hooks = vi.hoisted(() => ({
  settingsReader: false,
  fetchReviewState: vi.fn(),
  takeWorkflowStep: vi.fn(),
  useDocumentLock: vi.fn(),
}));

vi.mock("@admin/services/workflowApi", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/services/workflowApi")>()),
  fetchReviewState: hooks.fetchReviewState,
  takeWorkflowStep: hooks.takeWorkflowStep,
}));
vi.mock("@admin/hooks/useCurrentUserPermissions", async importOriginal => {
  const real =
    await importOriginal<
      typeof import("@admin/hooks/useCurrentUserPermissions")
    >();
  return {
    ...real,
    // The real answer, with whether this person may read settings decided
    // here: what "What changed" is offered on.
    useCurrentUserPermissions: () => ({
      ...real.useCurrentUserPermissions(),
      hasPermission: (slug: string) =>
        hooks.settingsReader && slug === "read-settings",
    }),
  };
});
vi.mock("@admin/hooks/useUpdateAnswer", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/useUpdateAnswer")>()),
  useUpdateAnswer: () => "allowed",
}));
vi.mock("@admin/hooks/queries/useDocumentLock", () => ({
  useDocumentLock: hooks.useDocumentLock,
}));
vi.mock("@admin/hooks/useAutosaveRecovery", () => ({
  useAutosaveRecovery: () => ({
    offer: null,
    isResolved: true,
    dismiss: () => {},
    restore: () => {},
  }),
}));
vi.mock("@admin/hooks/useDocumentAutosave", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/hooks/useDocumentAutosave")
  >()),
  useDocumentAutosave: () => ({ status: "idle", lastSavedAt: null }),
}));
vi.mock("@admin/hooks/useLocalization", () => ({
  useLocalization: () => ({
    enabled: false,
    locales: [],
    defaultLocale: "",
    fallback: true,
    getLocale: () => undefined,
  }),
}));
vi.mock("@admin/hooks/useCan", () => ({ useCan: () => false }));

import { EntryForm } from "../../EntryForm/EntryForm";

function Providers({ children }: { children: ReactNode }): ReactElement {
  return (
    <QueryClientProvider client={createTestQueryClient()}>
      <ShortcutProvider isApple={false}>{children}</ShortcutProvider>
    </QueryClientProvider>
  );
}

const posts = {
  name: "posts",
  label: "Posts",
  labels: { singular: "Post", plural: "Posts" },
  status: true,
  workflow: { slug: "editorial" },
  fields: [
    { name: "title", type: "text", label: "Title" },
    { name: "summary", type: "text", label: "Summary" },
  ],
} as never;

/** Left in "Fact check", which the workflow no longer has: read as Drafting. */
const stranded: PartReview = {
  part: null,
  stage: "drafting",
  stageLabel: "Drafting",
  stageColour: null,
  publishable: false,
  reviewStage: false,
  removedStage: { name: "factCheck", label: "Fact check" },
  enteredAt: null,
  enteredBy: null,
  assignee: null,
  dueAt: null,
  approval: null,
  revision: 3,
  version: "t3",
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
};

function renderWith(part: PartReview, status: "draft" | "published"): void {
  hooks.fetchReviewState.mockResolvedValue({
    attached: true,
    review: {
      workflow: { slug: "editorial", label: "Editorial" },
      parts: [part],
      mayPublishWithoutReview: false,
    },
  });
  render(
    <EntryForm
      collection={posts}
      entry={{ id: "e1", title: "Hello", status } as never}
      mode="edit"
    />,
    { wrapper: Providers }
  );
}

const HEADING = "Stage “Fact check” no longer exists";

function note(): Promise<HTMLElement> {
  return screen.findByRole("region", { name: HEADING });
}

beforeEach(() => {
  vi.clearAllMocks();
  hooks.settingsReader = false;
  hooks.useDocumentLock.mockReturnValue({
    state: { status: "held-by-me" },
    takeOver: vi.fn(),
    requestAccess: vi.fn(),
  });
  hooks.takeWorkflowStep.mockResolvedValue({
    message: "Step taken.",
    item: {},
  });
});

afterEach(() => {
  cleanup();
});

describe("a part left in a stage the workflow no longer has", () => {
  it("is said above the form: the stage, what it is treated as, and why it can't be published", async () => {
    renderWith(stranded, "draft");

    const region = await note();
    expect(region).toHaveTextContent(
      "This post is treated as Drafting and can't be published until it is reviewed again."
    );
    // A draft has no readers to reassure.
    expect(region).not.toHaveTextContent("Readers still see");
    // No date: nothing records when the workflow changed in code.
    expect(region).not.toHaveTextContent("changed in code");
    // Above the form: before its fields in the page's order.
    const field = screen.getByRole("textbox", { name: /summary/i });
    expect(
      region.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("adds that readers still see the published version while the document is live", async () => {
    renderWith(stranded, "published");

    expect(await note()).toHaveTextContent(
      "This post is treated as Drafting and can't be published until it is reviewed again. Readers still see the published version."
    );
  });

  it("takes the part's leading step from its own button, as the header's would", async () => {
    renderWith(stranded, "draft");

    await userEvent.click(
      within(await note()).getByRole("button", { name: "Submit for review" })
    );

    await waitFor(() =>
      expect(hooks.takeWorkflowStep).toHaveBeenCalledWith({
        document: { collection: "posts", id: "e1" },
        step: "submit",
        parts: [null],
        seen: [{ part: null, revision: 3, version: "t3" }],
      })
    );
    expect(hooks.takeWorkflowStep).toHaveBeenCalledTimes(1);
  });

  it("offers no step to a person who can't take it", async () => {
    renderWith(
      {
        ...stranded,
        steps: stranded.steps.map(step => ({ ...step, mayTake: false })),
      },
      "draft"
    );

    expect(within(await note()).queryByRole("button")).toBeNull();
  });

  it("links What changed to the workflow's settings, for whoever may open them", async () => {
    hooks.settingsReader = true;
    renderWith(stranded, "draft");

    expect(
      within(await note()).getByRole("link", { name: "What changed" })
    ).toHaveAttribute("href", "/admin/settings/workflows/editorial");

    // Someone who can't open Settings › Workflows isn't sent to it.
    cleanup();
    hooks.settingsReader = false;
    renderWith(stranded, "draft");
    expect(
      within(await note()).queryByRole("link", { name: "What changed" })
    ).toBeNull();
  });

  it("is not drawn for a part in a stage the workflow has", async () => {
    renderWith({ ...stranded, removedStage: null }, "draft");

    // The review state is read and drawn: the status line names the stage.
    expect(await screen.findByTestId("review-status-line")).toHaveTextContent(
      "Drafting"
    );
    expect(screen.queryByTestId("removed-stage-note")).toBeNull();
  });
});
