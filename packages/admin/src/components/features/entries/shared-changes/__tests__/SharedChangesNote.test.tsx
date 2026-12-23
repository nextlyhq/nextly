import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { render, screen, waitFor } from "@admin/__tests__/utils";

import { SharedChangesNote } from "../SharedChangesNote";

describe("the shared-changes note", () => {
  it("draws nothing while the language's change holds no shared changes", () => {
    const { container } = render(
      <SharedChangesNote kept={null} language="French" onDiscard={vi.fn()} />
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("says the shared changes wait, and offers their discard", () => {
    render(
      <SharedChangesNote kept="by-part" language="French" onDiscard={vi.fn()} />
    );
    expect(screen.getByRole("note")).toHaveTextContent(
      "Shared changes wait for a publish that includes Shared."
    );
    expect(
      screen.getByRole("button", { name: "Discard shared changes" })
    ).toBeInTheDocument();
  });

  it("offers no discard to an author who may not make one, and says why it waits when unsaved edits hold it", () => {
    const { rerender } = render(
      <SharedChangesNote kept="whole" language="French" />
    );
    expect(screen.getByRole("note")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();

    rerender(
      <SharedChangesNote
        kept="whole"
        language="French"
        onDiscard={vi.fn()}
        unavailable="Save or discard your unsaved changes first."
      />
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("note")).toHaveTextContent(
      "Save or discard your unsaved changes first."
    );
  });

  it.each([
    [
      "whole",
      "Resets the shared fields you can edit in French's pending change back to their live values.",
    ],
    [
      "by-part",
      "Discards the shared changes you can edit, including ones saved from other languages.",
    ],
  ] as const)(
    "asks first, saying what a discard does when kept %s, and closes once it is done",
    async (kept, promise) => {
      const user = userEvent.setup();
      const onDiscard = vi.fn().mockResolvedValue(undefined);
      render(
        <SharedChangesNote
          kept={kept}
          language="French"
          onDiscard={onDiscard}
        />
      );
      await user.click(
        screen.getByRole("button", { name: "Discard shared changes" })
      );
      const dialog = screen.getByRole("alertdialog");
      expect(dialog).toHaveTextContent("Discard shared changes in French?");
      expect(dialog).toHaveTextContent(promise);
      expect(onDiscard).not.toHaveBeenCalled();

      await user.click(
        screen.getByRole("button", { name: "Discard shared changes" })
      );
      expect(onDiscard).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    }
  );

  it("keeps the confirmation open when the discard fails, so it can be tried again", async () => {
    const user = userEvent.setup();
    const onDiscard = vi.fn().mockRejectedValue(new Error("refused"));
    render(
      <SharedChangesNote
        kept="by-part"
        language="French"
        onDiscard={onDiscard}
      />
    );
    await user.click(
      screen.getByRole("button", { name: "Discard shared changes" })
    );
    await user.click(
      screen.getByRole("button", { name: "Discard shared changes" })
    );
    await waitFor(() => expect(onDiscard).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Discard shared changes" })
    ).toBeEnabled();
  });

  it("opens the confirmation on a request from elsewhere, only where the action is offered", () => {
    const { rerender } = render(
      <SharedChangesNote kept="by-part" language="French" onDiscard={vi.fn()} />
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
    rerender(
      <SharedChangesNote
        kept="by-part"
        language="French"
        onDiscard={vi.fn()}
        unavailable="Save or discard your unsaved changes first."
        askedToConfirm={1}
      />
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
    rerender(
      <SharedChangesNote
        kept="by-part"
        language="French"
        onDiscard={vi.fn()}
        askedToConfirm={2}
      />
    );
    expect(screen.getByRole("alertdialog")).toHaveTextContent(
      "Discard shared changes in French?"
    );
  });
});
