import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { render, screen, waitFor } from "@admin/__tests__/utils";

import { SharedChangesConfirm, SharedChangesNote } from "../SharedChangesNote";

describe("the shared-changes note", () => {
  it("draws nothing while the language's change holds no shared changes", () => {
    const { container } = render(
      <SharedChangesNote kept={null} onAsk={vi.fn()} />
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("says the shared changes wait, and asks for the confirmation from its action", async () => {
    const user = userEvent.setup();
    const onAsk = vi.fn();
    render(<SharedChangesNote kept="by-part" onAsk={onAsk} />);
    expect(screen.getByRole("note")).toHaveTextContent(
      "Shared changes wait for a publish that includes Shared."
    );
    await user.click(
      screen.getByRole("button", { name: "Discard shared changes" })
    );
    expect(onAsk).toHaveBeenCalledTimes(1);
  });

  it("offers no discard to an author who may not make one, and says why it waits when unsaved edits hold it", () => {
    const { rerender } = render(<SharedChangesNote kept="whole" />);
    expect(screen.getByRole("note")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();

    rerender(
      <SharedChangesNote
        kept="whole"
        onAsk={vi.fn()}
        unavailable="Save or discard your unsaved changes first."
      />
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("note")).toHaveTextContent(
      "Save or discard your unsaved changes first."
    );
  });
});

describe("the shared-changes confirmation", () => {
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
    "says what a discard does when kept %s, discards only when confirmed, and closes once it is done",
    async (kept, promise) => {
      const user = userEvent.setup();
      const onDiscard = vi.fn().mockResolvedValue(undefined);
      const onOpenChange = vi.fn();
      render(
        <SharedChangesConfirm
          kept={kept}
          language="French"
          open
          onOpenChange={onOpenChange}
          onDiscard={onDiscard}
        />
      );
      const dialog = screen.getByRole("alertdialog");
      expect(dialog).toHaveTextContent("Discard shared changes in French?");
      expect(dialog).toHaveTextContent(promise);
      expect(onDiscard).not.toHaveBeenCalled();

      await user.click(
        screen.getByRole("button", { name: "Discard shared changes" })
      );
      expect(onDiscard).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    }
  );

  it("stays open when the discard fails, so it can be tried again", async () => {
    const user = userEvent.setup();
    const onDiscard = vi.fn().mockRejectedValue(new Error("refused"));
    const onOpenChange = vi.fn();
    render(
      <SharedChangesConfirm
        kept="by-part"
        language="French"
        open
        onOpenChange={onOpenChange}
        onDiscard={onDiscard}
      />
    );
    await user.click(
      screen.getByRole("button", { name: "Discard shared changes" })
    );
    await waitFor(() => expect(onDiscard).toHaveBeenCalledTimes(1));
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "Discard shared changes" })
    ).toBeEnabled();
  });
});
