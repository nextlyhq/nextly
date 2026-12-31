/**
 * A command in a notice can be copied, by mouse or keyboard, and a copy the
 * browser refuses is said.
 *
 * The plausible broken button copies the words around the command, or says
 * nothing where the page is not served securely and the browser offers no
 * clipboard at all, which reads as a button that does nothing.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CopyableCommand } from "../CopyableCommand";
import { RemovedFromCodeNotice } from "../RemovedFromCodeNotice";

const COMMAND = "npx nextly migrate:status";

function clipboard(writeText: ((text: string) => Promise<void>) | undefined) {
  vi.stubGlobal("navigator", {
    ...window.navigator,
    clipboard: writeText && { writeText },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CopyableCommand", () => {
  it("copies the command alone, from a button named for it, and says so", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    clipboard(writeText);
    render(<CopyableCommand command={COMMAND} />);

    // A real button, so a keyboard reaches and presses it.
    const button = screen.getByRole("button", {
      name: `Copy the command ${COMMAND}`,
    });
    expect(button.tagName).toBe("BUTTON");
    expect(button).toHaveAttribute("type", "button");
    fireEvent.click(button);

    expect(writeText).toHaveBeenCalledExactlyOnceWith(COMMAND);
    expect(await screen.findByText("Copied.")).toBeInTheDocument();
  });

  it.each([
    ["the browser refuses", () => Promise.reject(new Error("denied"))],
    ["the page has no clipboard", undefined],
  ])("says what to do instead where %s", async (_case, writeText) => {
    clipboard(writeText);
    render(<CopyableCommand command={COMMAND} />);

    fireEvent.click(screen.getByRole("button"));

    await waitFor(() =>
      expect(
        screen.getByText(/Couldn.t copy it\. Select the command/)
      ).toBeVisible()
    );
    expect(screen.queryByText("Copied.")).toBeNull();
    expect(screen.getByText(COMMAND)).toBeInTheDocument();
  });
});

describe("RemovedFromCodeNotice", () => {
  it("offers each command to copy, and no file name, with each way on a line of its own", () => {
    const migration = "20261027_drop_pages.sql";
    render(
      <RemovedFromCodeNotice
        entity={{ kind: "collection", label: "Pages", slug: "pages" }}
        state={{ state: "attempt-stopped", migration, mainTablePresent: true }}
      />
    );

    expect(
      screen.getAllByRole("button").map(b => b.getAttribute("aria-label"))
    ).toEqual([
      `Copy the command npx nextly migrate:resolve --applied ${migration}`,
      `Copy the command npx nextly migrate:resolve --failed-cleanup ${migration}`,
      "Copy the command npx nextly migrate",
    ]);
    const ways = screen.getAllByRole("listitem");
    expect(ways).toHaveLength(2);
    expect(ways[0]).toHaveTextContent("--applied");
    expect(ways[0]).not.toHaveTextContent("--failed-cleanup");
    expect(ways[1]).toHaveTextContent("--failed-cleanup");
  });
});
