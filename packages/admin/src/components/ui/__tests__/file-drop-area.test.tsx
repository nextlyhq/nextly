/**
 * The drop area a screen reads a file from: pressed, or activated from the
 * keyboard, it opens the file chooser; a file dropped on it is handed over,
 * and a paste is not; turned off, it offers neither, is left out of the tab
 * order and says it is unavailable.
 *
 * @module components/ui/__tests__/file-drop-area.test
 */
import { act, fireEvent, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { filesDrag, filesPaste } from "@admin/__tests__/helpers/file-drag";
import { render, screen } from "@admin/__tests__/utils";

import { FileDropArea } from "../file-drop-area";

const target = () => screen.getByRole("button", { name: "Choose a file" });

describe("the file drop area", () => {
  it("opens the chooser from the keyboard", () => {
    const { container } = render(
      <FileDropArea onFiles={vi.fn()} label="Choose a file" title="Drop it" />
    );
    const input = container.querySelector('input[type="file"]');
    const opened = vi.fn();
    input?.addEventListener("click", opened);
    fireEvent.keyDown(target(), { key: "Enter" });
    expect(opened).toHaveBeenCalledTimes(1);
    expect(target().getAttribute("tabindex")).toBe("0");
  });

  it("takes a file dropped on it, and not one pasted into it", async () => {
    const onFiles = vi.fn();
    render(
      <FileDropArea onFiles={onFiles} label="Choose a file" title="Drop it" />
    );
    const file = new File(["<urlset/>"], "sitemap.xml", { type: "text/xml" });

    // A paste into the focused target is not how a file reaches the screen,
    // here or on any other drop area.
    target().focus();
    expect(fireEvent.paste(target(), filesPaste([file]))).toBe(true);
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(onFiles).not.toHaveBeenCalled();

    // POSITIVE CONTROL: the same file dropped is handed over as it is.
    fireEvent.drop(target(), filesDrag([file]));
    await waitFor(() => expect(onFiles).toHaveBeenCalledWith([file]));
  });

  it("turned off, takes no press and leaves the tab order", async () => {
    const onFiles = vi.fn();
    render(
      <FileDropArea
        onFiles={onFiles}
        label="Choose a file"
        title="Drop it"
        disabled
      />
    );
    // Nothing to open: a press does nothing rather than failing.
    expect(() => {
      fireEvent.keyDown(target(), { key: "Enter" });
      fireEvent.click(target());
    }).not.toThrow();
    expect(target().getAttribute("aria-disabled")).toBe("true");
    expect(target().getAttribute("tabindex")).toBe("-1");
    // A file dropped on it is not taken, and its drop is still cancelled:
    // left to the browser, the file would open in place of the admin.
    const file = new File(["x"], "export.xml", { type: "text/xml" });
    expect(fireEvent.drop(target(), filesDrag([file]))).toBe(false);
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(onFiles).not.toHaveBeenCalled();
  });
});
