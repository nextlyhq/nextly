// @vitest-environment jsdom
/**
 * The notice the shell shows where it is given less width than the editor
 * needs: for a document the person may only read, the host's other way to it
 * (its own screen, which fits any width) first, then the way back.
 *
 * @module narrow-notice.test
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NarrowNotice } from "./narrow-notice";

afterEach(() => {
  cleanup();
});

describe("the notice where the editor needs more width", () => {
  it("offers a reader the document's own screen ahead of the way back", () => {
    const open = vi.fn();
    const onExit = vi.fn();
    render(
      <NarrowNotice
        readOnly
        onExit={onExit}
        exitLabel="Back to Pages"
        narrowAlternative={{ label: "Open in the content editor", open }}
      />
    );

    const buttons = screen.getAllByRole("button").map(b => b.textContent);
    expect(buttons).toEqual(["Open in the content editor", "Back to Pages"]);
    expect(screen.getByText(/you can still read this page/)).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Open in the content editor" })
    );
    expect(open).toHaveBeenCalledTimes(1);
    expect(onExit).not.toHaveBeenCalled();
  });

  it("offers an editor the way back alone, to edit from the admin", () => {
    // CONTROL: no alternative given, as for an editor today.
    render(<NarrowNotice readOnly={false} onExit={() => {}} />);

    expect(screen.getAllByRole("button").map(b => b.textContent)).toEqual([
      "Exit editor",
    ]);
    expect(screen.getByText(/you can still edit this page/)).toBeTruthy();
  });
});
