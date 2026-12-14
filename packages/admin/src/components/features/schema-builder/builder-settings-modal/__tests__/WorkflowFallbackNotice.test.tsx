/**
 * A Schema Builder collection whose workflow can't be used at this start says so on the
 * collection: naming the workflow it names, why it can't be used (no longer defined in code, or
 * the server's own reason), that it has no workflow until then, and offering to choose another.
 * The plausible broken warnings: one that never names the missing workflow, one that drops the
 * server's reason, or one with no way to pick another.
 */
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { render, screen } from "@admin/__tests__/utils";
import type { WorkflowFallback } from "@admin/types/workflows";

import { WorkflowFallbackNotice } from "../WorkflowFallbackNotice";

const MISSING: WorkflowFallback = {
  kind: "collection",
  slug: "specials",
  workflow: "seasonal-review",
  reason: "missing",
  why: "`seasonal-review` is not defined.",
};

const DRAFTS_OFF: WorkflowFallback = {
  kind: "collection",
  slug: "specials",
  workflow: "review",
  reason: "cannot-attach",
  why: "it does not keep drafts: turn on Status and Version history for this collection in the Schema Builder.",
};

describe("the fallback warning on a Builder collection", () => {
  it("names the workflow it names that the site no longer defines, and offers to choose another", async () => {
    const onChoose = vi.fn();
    render(
      <WorkflowFallbackNotice
        where="builder"
        fallback={MISSING}
        name="Specials"
        draftsOff={false}
        onChoose={onChoose}
      />
    );
    const warning = screen.getByRole("status");
    expect(warning).toHaveTextContent(
      "Specials has no review workflow right now"
    );
    expect(warning).toHaveTextContent(
      "It names seasonal-review, which this site no longer defines in code."
    );
    expect(warning).toHaveTextContent(
      "its drafts can be published without approval"
    );
    expect(warning).toHaveTextContent("Or add seasonal-review back in code.");

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Choose a workflow" }));
    expect(onChoose).toHaveBeenCalledTimes(1);
  });

  it("says why in the server's words when the workflow can't be attached, and to turn the drafts back on where they are off", () => {
    render(
      <WorkflowFallbackNotice
        where="builder"
        fallback={DRAFTS_OFF}
        name="Specials"
        draftsOff
        onChoose={vi.fn()}
      />
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "It names review, which can’t be used: it does not keep drafts: turn on Status and Version history for this collection in the Schema Builder."
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Or turn Status and Version history back on in its settings."
    );
  });

  it("points to the server's reason, not the drafts, where the workflow can't attach with its drafts on", () => {
    render(
      <WorkflowFallbackNotice
        where="builder"
        fallback={{
          ...DRAFTS_OFF,
          why: "its permission `publish-without-review-specials` is also `publish` on the collection `without-review-specials`.",
        }}
        name="Specials"
        draftsOff={false}
        onChoose={vi.fn()}
      />
    );
    const warning = screen.getByRole("status");
    expect(warning).toHaveTextContent("Or change what the reason above names.");
    expect(warning).not.toHaveTextContent("Status and Version history");
  });

  it("links to the collection in the Builder where Settings › Workflows shows it", () => {
    render(
      <WorkflowFallbackNotice
        where="settings"
        fallback={MISSING}
        name="specials"
      />
    );
    expect(
      screen.getByRole("link", { name: "Open specials in the Schema Builder" })
    ).toHaveAttribute("href", "/admin/builder/collections/specials");
    expect(screen.queryByRole("button")).toBeNull();
  });
});
