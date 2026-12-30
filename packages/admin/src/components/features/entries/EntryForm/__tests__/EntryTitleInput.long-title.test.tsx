/**
 * The document's title as a line of text that wraps: it shows a long title
 * whole, holds no line break, and answers Enter as a single-line field in a
 * form does. How it looks and grows is the browser's to say
 * (`history-version-in-the-editor.spec.ts`).
 */
import userEvent from "@testing-library/user-event";
import { useForm } from "react-hook-form";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { fireEvent, render, screen } from "@admin/__tests__/utils";

import { EntryTitleInput } from "../EntryTitleInput";

const save = vi.fn();

/** The title in a form whose save button may stand outside it, as the bar's does. */
function Titled({
  title = "About us",
  locked = false,
  saveButton = "enabled",
  otherField = true,
}: {
  title?: string;
  locked?: boolean;
  saveButton?: "enabled" | "disabled" | "none";
  otherField?: boolean;
}) {
  const { control } = useForm<Record<string, unknown>>({
    defaultValues: { title },
  });
  return (
    <>
      <form
        id="entry-form"
        onSubmit={event => {
          event.preventDefault();
          save();
        }}
      >
        <EntryTitleInput
          name="title"
          control={control}
          label="Title"
          required
          locked={locked}
          submitting={false}
          rtl={false}
        />
        {otherField ? <input type="text" aria-label="Subtitle" /> : null}
        <button type="button">Not a save</button>
      </form>
      {saveButton === "none" ? null : (
        <button
          type="submit"
          form="entry-form"
          disabled={saveButton === "disabled"}
        >
          Save
        </button>
      )}
    </>
  );
}

const title = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Title" });

describe("the document's title", () => {
  beforeEach(() => {
    save.mockClear();
  });

  it("holds a pasted line break as a space, with the caret after what was pasted", async () => {
    render(<Titled />);
    await userEvent.click(title());
    title().setSelectionRange(5, 5);
    await userEvent.paste("\nall of\n");
    expect(title()).toHaveValue("About all of  us");
    expect(title().selectionStart).toBe(5 + " all of ".length);
  });

  it("shows a stored line break as a space, and leaves what is stored alone", () => {
    render(<Titled title={"About\nus"} />);
    expect(title()).toHaveValue("About us");
  });

  it("saves on Enter through the form's own save button, and types no line break", async () => {
    render(<Titled />);
    await userEvent.click(title());
    await userEvent.keyboard("{Enter}{Shift>}{Enter}{/Shift}");
    expect(save).toHaveBeenCalledTimes(2);
    expect(title()).toHaveValue("About us");
  });

  it.each(["disabled", "none"] as const)(
    "does nothing on Enter where the save button is %s and the form has another field",
    async saveButton => {
      render(<Titled saveButton={saveButton} />);
      await userEvent.click(title());
      await userEvent.keyboard("{Enter}");
      expect(save).not.toHaveBeenCalled();
      expect(title()).toHaveValue("About us");
    }
  );

  it("saves on Enter as the form's only single-line field where it has no save button", async () => {
    render(<Titled saveButton="none" otherField={false} />);
    await userEvent.click(title());
    await userEvent.keyboard("{Enter}");
    expect(save).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["says so", { isComposing: true }],
    ["reports it as key code 229 alone", { keyCode: 229 }],
  ])(
    "leaves an Enter that accepts a composed word to the keyboard where the browser %s",
    (_how, signal) => {
      render(<Titled />);
      const taken = !fireEvent.keyDown(title(), { key: "Enter", ...signal });
      expect(taken).toBe(false);
      expect(save).not.toHaveBeenCalled();
    }
  );

  it("can be read and not typed in where it is locked", async () => {
    render(<Titled locked />);
    expect(title()).toHaveAttribute("readonly");
    await userEvent.type(title(), " and more");
    expect(title()).toHaveValue("About us");
  });
});
