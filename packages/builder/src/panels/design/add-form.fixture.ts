/**
 * Adding through an "Add …" form, as an author does: the button opens it, its
 * fields are filled, and its own button makes the thing.
 */
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect } from "vitest";

/** Opens a form from its button; `title` is what the form is called. */
export function openAddForm(
  button: HTMLElement,
  title: string
): Promise<HTMLElement> {
  fireEvent.click(button);
  return screen.findByRole("dialog", { name: title });
}

/** Types into one of the form's fields and leaves it, as Tab does. */
export function fill(form: HTMLElement, label: string, text: string): void {
  const field = within(form).getByRole("textbox", { name: label });
  field.focus();
  fireEvent.change(field, { target: { value: text } });
  fireEvent.blur(field);
}

/** Presses one of the form's own buttons. */
export async function press(form: HTMLElement, name: string): Promise<void> {
  await act(async () => {
    fireEvent.click(within(form).getByRole("button", { name }));
    // A form that stores what it makes settles a moment after the press.
    await Promise.resolve();
  });
}

/**
 * Opens a form, gives it a name and a value, and adds; done once the form is
 * gone and focus has landed, which it does a moment later: a menu opened
 * before then would be closed by it.
 */
export async function addThrough(
  button: HTMLElement,
  title: string,
  words: string,
  fields: Readonly<Record<string, string>>
): Promise<void> {
  const form = await openAddForm(button, title);
  for (const [label, text] of Object.entries(fields)) fill(form, label, text);
  await press(form, words);
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: title })).toBeNull()
  );
  await waitFor(() => expect(document.activeElement).not.toBe(document.body));
}
