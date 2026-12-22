// @vitest-environment jsdom

/**
 * The key dialog is write-only: its field is never filled in, is emptied
 * when it closes, says why a key can't be saved without a site secret, and
 * shows a refused save's reason beside the field. Removing a saved key says
 * what happens to the provider after.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { KeyDialog, RemoveKeyDialog } from "./KeyDialogs";

function keyDialog(overrides: Partial<Parameters<typeof KeyDialog>[0]> = {}) {
  const props = {
    open: true,
    name: "Anthropic",
    askAgain: false,
    replacing: true,
    variable: "ANTHROPIC_API_KEY",
    secretPresent: true,
    onSave: vi.fn(() => Promise.resolve<string | null>(null)),
    onClose: vi.fn(),
    ...overrides,
  };
  render(<KeyDialog {...props} />);
  return props;
}

function field(): HTMLInputElement {
  return screen.getByLabelText("API key") as HTMLInputElement;
}

describe("the key dialog", () => {
  it("asks for the key in an empty password field that isn't remembered", () => {
    keyDialog();
    expect(
      screen.getByRole("dialog", { name: "Replace Anthropic’s key" })
    ).toBeTruthy();
    expect(field().value).toBe("");
    expect(field().type).toBe("password");
    expect(field().getAttribute("autocomplete")).toBe("off");
    expect(field().getAttribute("spellcheck")).toBe("false");
  });

  it("saves the key typed, then closes, emptied", async () => {
    const props = keyDialog();
    fireEvent.change(field(), { target: { value: "sk-ant-new-key-7d2c" } });
    fireEvent.click(screen.getByRole("button", { name: "Save key" }));
    await waitFor(() => expect(props.onClose).toHaveBeenCalled());
    expect(props.onSave).toHaveBeenCalledWith("sk-ant-new-key-7d2c");
  });

  it("shows a refused save's reason beside the field, which keeps the dialog open", async () => {
    const props = keyDialog({
      onSave: vi.fn(() =>
        Promise.resolve<string | null>("The key is too short.")
      ),
    });
    fireEvent.change(field(), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Save key" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("The key is too short.");
    expect(field().getAttribute("aria-invalid")).toBe("true");
    expect(field().getAttribute("aria-describedby")).toContain(alert.id);
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it("says keys can't be saved without a site secret, naming it, and keeps Save from sending", () => {
    const props = keyDialog({ secretPresent: false });
    expect(screen.queryByLabelText("API key")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("NEXTLY_SECRET");
    const save = screen.getByRole("button", { name: "Save key" });
    expect(save.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(save);
    expect(props.onSave).not.toHaveBeenCalled();
  });

  it("asks for a key that can no longer be read again, saying why", () => {
    keyDialog({ askAgain: true });
    expect(
      screen.getByRole("dialog", { name: "Enter Anthropic’s key again" })
    ).toBeTruthy();
    expect(screen.getByText(/site secret has changed/)).toBeTruthy();
  });

  it("empties the field when it closes", () => {
    const props = keyDialog();
    fireEvent.change(field(), { target: { value: "sk-typed-then-cancelled" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(props.onClose).toHaveBeenCalled();
    expect(props.onSave).not.toHaveBeenCalled();
    // Held open here by its parent, so the field is still there to read.
    expect(field().value).toBe("");
  });
});

describe("removing a saved key", () => {
  it("says the provider stays in the config and what happens without the key", async () => {
    const onRemove = vi.fn(() => Promise.resolve<string | null>(null));
    const onClose = vi.fn();
    render(
      <RemoveKeyDialog
        open
        name="Anthropic"
        variable="ANTHROPIC_API_KEY"
        serverHasKey={false}
        onRemove={onRemove}
        onClose={onClose}
      />
    );
    expect(screen.getByText(/stays in nextly.config.ts/).textContent).toContain(
      "Until ANTHROPIC_API_KEY is set where the site is deployed, tasks that use Anthropic are refused."
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove saved key" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onRemove).toHaveBeenCalledTimes(1);
  });
});
