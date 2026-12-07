/**
 * The Review column's cell: each part with a stage as its words after the shape of its kind, the
 * shapes the editor's status line draws, read from the row's `_review` by the same answer; a
 * language part naming its language; whom the first waits for and when it is due; a part left in
 * a removed stage named by the dashed square; a document with nothing to review says so. And the
 * column itself is offered only for a collection a workflow holds.
 *
 * The plausible broken cell: the stage's pill and colour dot, which tells no kind apart without
 * colour, or a kind read from the stage's name. The stages below are named as no kind is.
 */
import { describe, expect, it } from "vitest";

import { render, screen } from "@admin/__tests__/utils";
import type { RowPartReview } from "@admin/types/workflows";

import { getAvailableColumns } from "../EntryTableColumns";
import { ReviewCell, rowReviewParts } from "../ReviewCell";

function part(overrides: Partial<RowPartReview>): RowPartReview {
  return {
    part: null,
    stage: null,
    stageLabel: null,
    stageColour: null,
    publishable: false,
    reviewStage: false,
    lastMove: null,
    removedStage: null,
    enteredAt: null,
    assignee: null,
    dueAt: null,
    waitingFor: null,
    revision: 0,
    version: null,
    ...overrides,
  };
}

describe("ReviewCell", () => {
  it("draws each part with a stage, naming a language part's language, and whom it waits for", () => {
    const { container } = render(
      <ReviewCell
        parts={[
          part({
            part: "es",
            stage: "legal",
            stageLabel: "Legal check",
            waitingFor: {
              kind: "roles",
              roles: [{ id: "r1", name: "Legal desk" }],
            },
          }),
          part({ part: null, stage: "draft", stageLabel: "Draft" }),
          part({ part: "en", stage: null }),
        ]}
      />
    );
    const stages = [...container.querySelectorAll("[data-stage-shape]")];
    expect(stages.map(stage => stage.textContent)).toEqual([
      "Legal check (ES)",
      "Draft",
    ]);
    expect(screen.getByText("Waiting for Legal desk")).toBeInTheDocument();
  });

  it.each<[string, Partial<RowPartReview>, string]>([
    ["drafting", { stage: "writing", stageLabel: "Writing" }, "Writing"],
    [
      "in-review",
      { stage: "legal", stageLabel: "Legal check", reviewStage: true },
      "Legal check",
    ],
    [
      "approved",
      { stage: "cleared", stageLabel: "Cleared", publishable: true },
      "Cleared",
    ],
    [
      "changes-requested",
      {
        stage: "writing",
        stageLabel: "Writing",
        lastMove: {
          kind: "workflow-request-changes",
          at: "2026-12-01T09:00:00.000Z",
          to: "writing",
        },
      },
      "Writing",
    ],
    [
      "removed",
      {
        stage: "writing",
        stageLabel: "Writing",
        removedStage: { name: "factCheck", label: "Fact check" },
      },
      "Fact check removed",
    ],
  ])(
    "draws a %s stage as its shape beside its words, never as a pill",
    (shape, over, words) => {
      const { container } = render(<ReviewCell parts={[part(over)]} />);
      const stage = container.querySelector("[data-stage-shape]");
      expect(stage).toHaveAttribute("data-stage-shape", shape);
      expect(stage).toHaveTextContent(words);
      // The shape is for the eye; the words beside it are what is read.
      expect(stage?.querySelector("svg")).toHaveAttribute(
        "aria-hidden",
        "true"
      );
      expect(container.querySelector(".rounded-full")).toBeNull();
    }
  );

  it("draws a stage's shape in the colour Settings saved for it, and a removed stage's in red", () => {
    const { container } = render(
      <ReviewCell
        parts={[
          part({
            part: "en",
            stage: "legal",
            stageLabel: "Legal check",
            stageColour: "#d97706",
            reviewStage: true,
          }),
          part({
            part: "es",
            stage: "writing",
            stageLabel: "Writing",
            stageColour: "#d97706",
            removedStage: { name: "factCheck", label: "Fact check" },
          }),
        ]}
      />
    );
    const glyphs = [...container.querySelectorAll("[data-stage-glyph]")];
    expect(glyphs.map(glyph => glyph.getAttribute("data-stage-glyph"))).toEqual(
      ["in-review", "removed"]
    );
    expect(glyphs[0]).toHaveClass("text-warning-text");
    // Red, as the design draws a removed stage, never the colour of the stage it reads as.
    expect(glyphs[1]).toHaveClass("text-danger-text");
    expect(glyphs[1]).not.toHaveClass("text-warning-text");
  });

  it("names a removed stage with the word removed apart, and a language as its own element, never two brackets", () => {
    const { container } = render(
      <ReviewCell
        parts={[
          part({
            part: "es",
            stage: "writing",
            stageLabel: "Writing",
            removedStage: { name: "factCheck", label: "Fact check" },
          }),
          part({ part: "fr", stage: "legal", stageLabel: "Legal check" }),
        ]}
      />
    );
    const [removed, legal] = [
      ...container.querySelectorAll("[data-stage-shape]"),
    ];
    expect(removed).toHaveTextContent(/^Fact check removed \(ES\)$/);
    expect(legal).toHaveTextContent(/^Legal check \(FR\)$/);
    // "removed" is its own muted word and the language its own element, so no label carries
    // two bracket groups.
    expect(removed?.querySelector("[data-stage-removed]")).toHaveTextContent(
      /^removed$/
    );
    expect(removed?.querySelector("[data-stage-removed]")).toHaveClass(
      "text-muted-foreground"
    );
    expect(removed?.querySelector("[data-stage-part]")).toHaveTextContent(
      /^\(ES\)$/
    );
    for (const stage of [removed, legal]) {
      expect(stage?.textContent?.match(/\(/g) ?? []).toHaveLength(1);
    }
  });

  it("says a part left in a removed stage needs review again, rather than whom it waited for", () => {
    render(
      <ReviewCell
        parts={[
          part({
            stage: "writing",
            stageLabel: "Writing",
            waitingFor: { kind: "user", id: "alice", name: "Alice" },
            removedStage: { name: "factCheck", label: "Fact check" },
          }),
        ]}
      />
    );
    expect(screen.getByText("Needs review again")).toBeInTheDocument();
    expect(screen.queryByText(/Waiting for/)).not.toBeInTheDocument();
  });

  it("says a document with nothing waiting to go live has nothing to review", () => {
    render(<ReviewCell parts={[part({ stage: null })]} />);
    expect(screen.getByText("Nothing to review")).toBeInTheDocument();
  });

  it("reads a row's parts from its review state, and none from a row without one", () => {
    const parts = [part({ stage: "draft" })];
    expect(rowReviewParts({ id: "1", _review: { parts } })).toEqual(parts);
    expect(rowReviewParts({ id: "1" })).toEqual([]);
  });
});

describe("the Review column", () => {
  it("is offered only for a collection a workflow holds", () => {
    const base = { slug: "posts", fields: [] };
    expect(getAvailableColumns(base)).not.toContain("review");
    expect(
      getAvailableColumns({
        ...base,
        workflow: { slug: "review", label: "Review" },
      })
    ).toContain("review");
  });
});
