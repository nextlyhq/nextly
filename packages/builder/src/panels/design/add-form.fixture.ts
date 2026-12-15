/**
 * For tests: adding through an "Add …" form, as an author does. The button
 * opens it, its fields are filled, and its own button makes the thing.
 *
 * On the DOM and React's own `act` alone: a fixture is not a test file, so the
 * layering contract lets it import no test tooling.
 *
 * @module add-form.fixture
 */
import { act } from "react";

/** How long a form may take to open, or to close and hand focus on. */
const SETTLES_WITHIN_MS = 2000;

/** What a screen reader calls an element, for the ways these forms name one. */
function nameOf(element: HTMLElement): string {
  const by = element.getAttribute("aria-labelledby");
  const labels = (element as Partial<HTMLInputElement>).labels;
  const name =
    by !== null
      ? by
          .split(/\s+/)
          .map(id => document.getElementById(id)?.textContent ?? "")
          .join(" ")
      : (element.getAttribute("aria-label") ??
        (labels !== null && labels !== undefined && labels.length > 0
          ? Array.from(labels, label => label.textContent ?? "").join(" ")
          : (element.textContent ?? "")));
  return name.replace(/\s+/g, " ").trim();
}

/** The elements of a kind that go by `name`, hidden ones left out. */
function named(root: ParentNode, kind: string, name: string): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(kind)].filter(
    element =>
      element.closest('[aria-hidden="true"], [hidden]') === null &&
      nameOf(element) === name
  );
}

/** The one element that goes by `name`; none, or several, is an error. */
function only(root: ParentNode, kind: string, name: string): HTMLElement {
  const [found, ...others] = named(root, kind, name);
  if (found === undefined || others.length > 0) {
    throw new Error(
      `Expected one ${kind} called "${name}", found ${String(found === undefined ? 0 : others.length + 1)}.`
    );
  }
  return found;
}

const DIALOG = '[role="dialog"]';
const TEXT_FIELD = 'input:not([type]), input[type="text"], textarea';

/** One turn of the timers, with React settled after it. */
async function tick(): Promise<void> {
  await act(() => new Promise<void>(resolve => setTimeout(resolve, 10)));
}

/** Waits for `done`, letting React settle between looks. */
async function until(what: string, done: () => boolean): Promise<void> {
  const deadline = Date.now() + SETTLES_WITHIN_MS;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}.`);
    await tick();
  }
}

/** Opens a form from its button; `title` is what the form is called. */
export async function openAddForm(
  button: HTMLElement,
  title: string
): Promise<HTMLElement> {
  act(() => button.click());
  await until(
    `the form "${title}" opens`,
    () => named(document, DIALOG, title).length > 0
  );
  // A popup starts listening for a press outside it a tick after it opens.
  await tick();
  return only(document, DIALOG, title);
}

/** Types into one of the form's fields and leaves it, as Tab does. */
export function fill(form: HTMLElement, label: string, text: string): void {
  const field = only(form, TEXT_FIELD, label) as
    | HTMLInputElement
    | HTMLTextAreaElement;
  act(() => field.focus());
  act(() => {
    // The prototype's own setter, so React sees a change rather than the value
    // it last wrote.
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(field) as object,
      "value"
    )?.set?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => {
    field.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
}

/** Presses one of the form's own buttons. */
export async function press(form: HTMLElement, name: string): Promise<void> {
  const button = only(form, "button", name);
  await act(async () => {
    button.click();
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
  await until(
    `the form "${title}" closes`,
    () => named(document, DIALOG, title).length === 0
  );
  await until(
    "focus lands after the form",
    () => document.activeElement !== document.body
  );
}
