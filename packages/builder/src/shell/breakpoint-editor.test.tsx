// @vitest-environment jsdom
/**
 * The dialog's contract is that a host can store whatever it receives without
 * re-checking it: `onSave` fires only for a set that produces no issues, and
 * every width arrives as a NUMBER even though it was typed as text.
 *
 * Both halves are load-bearing and neither is visible in the markup. A dialog
 * that saved the draft verbatim would put `"991"` in settings, where the
 * compiler reads `maxWidth` as a number, finds a string, and drops the
 * definition — the same silent loss the validation exists to prevent, arriving
 * through the screen that was supposed to prevent it.
 */
import {
  render,
  screen,
  fireEvent,
  cleanup,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BreakpointEditor } from "./breakpoint-editor";
import type { BreakpointSet } from "../styles/breakpoints";

function stored(): BreakpointSet {
  return {
    viewport: [{ id: "tablet", label: "Tablet", maxWidth: 991 }],
    container: [],
  };
}

/**
 * The editor, as a host shows it while editing. `onOpenChange` stands for the
 * host's "editing" state: leaving the editor calls it with `false`.
 */
function open(value: BreakpointSet, onSave = vi.fn(), onOpenChange = vi.fn()) {
  render(
    <BreakpointEditor
      value={value}
      onSave={onSave}
      onClose={() => onOpenChange(false)}
    />
  );
  return onSave;
}

/** The set a draft was made from goes with it, whatever has been read since. */
describe("the set a draft began as", () => {
  it("goes with the save, however the site's own set changes meanwhile", () => {
    const onSave = vi.fn();
    const editor = (value: BreakpointSet) => (
      <BreakpointEditor value={value} onSave={onSave} onClose={() => {}} />
    );
    const { rerender } = render(editor(stored()));
    fireEvent.change(screen.getByDisplayValue("991"), {
      target: { value: "768" },
    });
    // Someone else's size arrives with a later read of the site.
    const later = stored();
    later.viewport.push({ id: "wide", label: "Wide", maxWidth: 1600 });
    rerender(editor(later));
    fireEvent.click(saveButton());

    const [next, from] = onSave.mock.calls[0] as BreakpointSet[];
    expect(from).toEqual(stored());
    // The draft holds no sign of it, so nothing says the author removed it.
    expect(next?.viewport.map(def => def.id)).toEqual(
      stored().viewport.map(def => def.id)
    );
  });
});

// Rendered trees are torn down between tests; without this the next render
// finds two of every field and the queries below fail on ambiguity rather than
// on the property under test.
afterEach(cleanup);

/*
 * Matched on either label, because the button reports its own progress.
 *
 * Its accessible name becomes "Saving…" while a write is in flight, and that is
 * deliberate rather than incidental: a disabled button whose text never changed
 * tells a sighted author nothing is happening, and an `aria-label` pinned to the
 * idle wording while the visible text moved on is the label-in-name mismatch
 * WCAG 2.5.3 exists to prevent. The name changes because the button means
 * something different.
 */
const saveButton = (): HTMLButtonElement =>
  screen.getByRole("button", {
    name: /save screen sizes|saving/i,
  }) as HTMLButtonElement;

describe("saving", () => {
  it("hands the host numbers, not the text that was typed", () => {
    const onSave = open(stored());

    fireEvent.change(screen.getByDisplayValue("991"), {
      target: { value: "768" },
    });
    fireEvent.click(saveButton());

    expect(onSave).toHaveBeenCalledTimes(1);
    const saved = onSave.mock.calls[0]?.[0] as BreakpointSet;
    expect(saved.viewport[0]?.maxWidth).toBe(768);
    // Not `toEqual("768")`: a string passes a loose comparison and is exactly
    // the value the compiler discards.
    expect(typeof saved.viewport[0]?.maxWidth).toBe("number");
  });

  it("stays open until an async save settles, then closes", async () => {
    /*
     * The close is the destructive half. Until the write lands there is nothing
     * anywhere else holding this draft, so closing on the click means a refusal
     * arrives with the set already gone.
     *
     * Both moments are asserted, and the ORDER is the property: still open
     * while the promise is pending, closed only once it resolves. Asserting the
     * end state alone would pass against a dialog that closed immediately.
     */
    let settle: (value: undefined) => void = () => {};
    const onSave = vi.fn(
      () =>
        new Promise<undefined>(resolve => {
          settle = resolve;
        })
    );
    const onOpenChange = vi.fn();
    open(stored(), onSave, onOpenChange);

    fireEvent.click(saveButton());

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalled();
    // And it says so, rather than looking idle while a write is in flight.
    expect(saveButton().disabled).toBe(true);

    settle(undefined);

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("freezes the form while a save is in flight", async () => {
    /*
     * The request carries the draft as it was at the click. Left editable, an
     * edit made before the promise settles is not in that request AND is
     * discarded by the close that follows it — the author watches their own
     * change vanish into a save that reported success.
     *
     * Asserted on an attempted EDIT, not only on a disabled attribute: a field
     * can be visibly disabled and still accept a programmatic change, and the
     * property that matters is that the value does not move.
     */
    let settle: (value: undefined) => void = () => {};
    const onSave = vi.fn(
      () =>
        new Promise<undefined>(resolve => {
          settle = resolve;
        })
    );
    open(stored(), onSave);

    fireEvent.click(saveButton());
    expect(onSave).toHaveBeenCalledTimes(1);

    const width = screen.getByDisplayValue("991");
    fireEvent.change(width, { target: { value: "640" } });

    expect(screen.getByDisplayValue("991")).toBeDefined();
    expect(screen.queryByDisplayValue("640")).toBeNull();

    settle(undefined);
    await waitFor(() => expect(saveButton().disabled).toBe(false));
  });

  it("refuses dismissal while a save is in flight", async () => {
    /*
     * Freezing the fields left Cancel untouched. Taken during a pending write,
     * the editor unmounts with the draft: a refusal landing afterwards has
     * nowhere to be shown, and editing again seeds from a read that has not
     * caught up. Escape is pressed too, and leaves nothing either: the editor
     * sits in its host's page, which owns Escape.
     */
    let settle: (value: undefined) => void = () => {};
    const onSave = vi.fn(
      () =>
        new Promise<undefined>(resolve => {
          settle = resolve;
        })
    );
    const onOpenChange = vi.fn();
    open(stored(), onSave, onOpenChange);

    fireEvent.click(saveButton());
    expect(onSave).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.keyDown(document.body, { key: "Escape", code: "Escape" });

    expect(onOpenChange).not.toHaveBeenCalled();

    settle(undefined);
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("awaits a THENABLE that is not the global Promise", async () => {
    /*
     * `instanceof Promise` answers about one realm. A promise from another
     * window or iframe, or a conforming implementation that is not the global
     * constructor, fails it — and the dialog then closes as though the write
     * were synchronous, so a refusal arriving afterwards is neither shown nor
     * handled.
     *
     * The fixture is a bare thenable rather than a subclass, because a subclass
     * still passes `instanceof` and would leave this green against the defect.
     */
    const notYet = (): void => {};
    let settle: (value: string | undefined) => void = notYet;
    const thenable = {
      then(resolve: (value: string | undefined) => void) {
        settle = resolve;
      },
    };
    const onOpenChange = vi.fn();
    open(
      stored(),
      vi.fn(() => thenable as never),
      onOpenChange
    );

    fireEvent.click(saveButton());

    expect(onOpenChange).not.toHaveBeenCalled();
    expect(saveButton().disabled).toBe(true);

    /*
     * The POPULATION before the property. Assimilating a thenable calls its
     * `then` on a MICROTASK, so settling synchronously here would invoke the
     * placeholder above and assert nothing — the refusal would never be
     * delivered and the failure would read as the dialog ignoring it.
     */
    await waitFor(() => expect(settle).not.toBe(notYet));
    settle("The server refused this.");

    await waitFor(() =>
      expect(screen.getByText("The server refused this.")).toBeDefined()
    );
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("keeps the draft on screen when the save is REFUSED", async () => {
    /*
     * The case the whole change exists for. A refused write used to close the
     * dialog anyway, discarding a set the author had just built by hand with
     * nothing left to recover it from.
     *
     * Asserted on three things, because any one alone is satisfiable by a
     * dialog that is simply broken: the reason is shown, the dialog did NOT
     * close, and the edited value is still in its field.
     */
    const onSave = vi.fn(() => Promise.resolve("The server refused this."));
    const onOpenChange = vi.fn();
    open(stored(), onSave, onOpenChange);

    fireEvent.change(screen.getByDisplayValue("991"), {
      target: { value: "768" },
    });
    fireEvent.click(saveButton());

    await waitFor(() =>
      expect(screen.getByText("The server refused this.")).toBeDefined()
    );
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue("768")).toBeDefined();
  });

  it("stays open with the draft, and says nothing, when the host KEPT it", async () => {
    // `null`: the author went back from a step the host showed before saving.
    // Neither a save (the editor would close) nor a refusal (a reason shown).
    const onSave = vi.fn(() => Promise.resolve(null));
    const onOpenChange = vi.fn();
    open(stored(), onSave, onOpenChange);

    fireEvent.change(screen.getByDisplayValue("991"), {
      target: { value: "768" },
    });
    fireEvent.click(saveButton());

    await waitFor(() => expect(saveButton().disabled).toBe(false));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue("768")).toBeDefined();
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("holds Save while the host says why, keeping the draft and saying it", () => {
    const onSave = vi.fn();
    const { rerender } = render(
      <BreakpointEditor
        value={stored()}
        onSave={onSave}
        onClose={vi.fn()}
        blocked="Another removal is running."
      />
    );
    fireEvent.change(screen.getByDisplayValue("991"), {
      target: { value: "768" },
    });
    expect(saveButton().disabled).toBe(true);
    expect(screen.getByRole("status").textContent).toBe(
      "Another removal is running."
    );
    fireEvent.click(saveButton());
    expect(onSave).not.toHaveBeenCalled();
    // Cleared: the same draft can be saved.
    rerender(
      <BreakpointEditor value={stored()} onSave={onSave} onClose={vi.fn()} />
    );
    expect(saveButton().disabled).toBe(false);
    expect(screen.getByDisplayValue("768")).toBeDefined();
  });

  it("treats a REJECTION as a refusal, not as a save", async () => {
    /*
     * A host that throws is not following the contract, and the author's draft
     * is not the place to make that point. An unhandled rejection would also
     * leave the button disabled forever, so the settled state is asserted too.
     */
    const onSave = vi.fn(() => Promise.reject(new Error("Network down")));
    const onOpenChange = vi.fn();
    open(stored(), onSave, onOpenChange);

    fireEvent.click(saveButton());

    await waitFor(() => expect(screen.getByText("Network down")).toBeDefined());
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(saveButton().disabled).toBe(false);
  });

  it("closes at once for a host that saves synchronously", () => {
    // The contract that already existed must not have grown a microtask: a host
    // returning nothing is finished when the call returns.
    const onOpenChange = vi.fn();
    open(stored(), vi.fn(), onOpenChange);

    fireEvent.click(saveButton());

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("is refused while a definition would be dropped", () => {
    const onSave = open(stored());

    // A viewport definition with no bound is discarded at compile time.
    fireEvent.change(screen.getByDisplayValue("991"), {
      target: { value: "" },
    });

    expect(saveButton().disabled).toBe(true);
    fireEvent.click(saveButton());
    expect(onSave).not.toHaveBeenCalled();
  });

  it("says how many problems remain", () => {
    open(stored());
    fireEvent.change(screen.getByDisplayValue("991"), {
      target: { value: "0" },
    });

    expect(screen.getByRole("status").textContent).toContain(
      "1 problem to fix before saving"
    );
  });

  it("is offered for a set with no problems", () => {
    // The positive control. Without it, every assertion above is satisfied by a
    // dialog whose Save is permanently disabled.
    open(stored());
    expect(saveButton().disabled).toBe(false);
  });
});

describe("reporting a problem", () => {
  it("marks the field and describes it to assistive technology", () => {
    open(stored());
    fireEvent.change(screen.getByDisplayValue("991"), {
      target: { value: "-5" },
    });

    const width = screen.getByDisplayValue("-5");
    expect(width.getAttribute("aria-invalid")).toBe("true");

    const describedBy = width.getAttribute("aria-describedby");
    expect(describedBy).not.toBeNull();
    // The reference has to RESOLVE. Pointing at an absent element leaves the
    // control described by nothing, which reads as no error at all.
    expect(
      document.getElementById(describedBy as string)?.textContent
    ).toContain("positive number");
  });

  it("leaves a healthy field undescribed", () => {
    open(stored());
    expect(
      screen.getByDisplayValue("991").hasAttribute("aria-describedby")
    ).toBe(false);
  });
});

describe("a saved breakpoint's id", () => {
  it("cannot be retyped, because stored styles are filed under it", () => {
    // `onSave` carries only the breakpoint set. A rename here would leave every
    // NodeStyles entry keyed by the old id, and the compiler would stop
    // emitting those styles on every page that used them, reporting nothing.
    // The id is shown nowhere, and renaming a stored breakpoint keeps it.
    const onSave = open(stored());
    expect(screen.queryByDisplayValue("tablet")).toBeNull();
    fireEvent.change(screen.getByDisplayValue("Tablet"), {
      target: { value: "Small screens" },
    });
    fireEvent.click(saveButton());

    const saved = onSave.mock.calls[0]?.[0] as BreakpointSet;
    expect(saved.viewport[0]).toMatchObject({
      id: "tablet",
      label: "Small screens",
    });
  });

  it("names a new breakpoint's id after it, and says a clash in plain words", () => {
    const onSave = open(stored());
    fireEvent.click(
      screen.getAllByRole("button", { name: "Add screen size" })[0]
    );
    const names = screen.getAllByLabelText("Name");
    fireEvent.change(names[names.length - 1] as HTMLElement, {
      target: { value: "Wide Phone" },
    });
    const widths = screen.getAllByLabelText("up to");
    fireEvent.change(widths[widths.length - 1] as HTMLElement, {
      target: { value: "700" },
    });
    fireEvent.click(saveButton());
    const saved = onSave.mock.calls[0]?.[0] as BreakpointSet;
    expect(saved.viewport.map(def => def.id)).toContain("wide-phone");

    // A name that makes no id, or one already taken, still saves: the id
    // falls back, or is numbered, and the author never sees it.
    cleanup();
    const again = open(stored());
    fireEvent.click(
      screen.getAllByRole("button", { name: "Add screen size" })[0]
    );
    fireEvent.click(
      screen.getAllByRole("button", { name: "Add screen size" })[0]
    );
    const moreNames = screen.getAllByLabelText("Name");
    const moreWidths = screen.getAllByLabelText("up to");
    fireEvent.change(moreNames[moreNames.length - 2] as HTMLElement, {
      target: { value: "携帯" },
    });
    fireEvent.change(moreWidths[moreWidths.length - 2] as HTMLElement, {
      target: { value: "500" },
    });
    fireEvent.change(moreNames[moreNames.length - 1] as HTMLElement, {
      target: { value: "Tablet!" },
    });
    fireEvent.change(moreWidths[moreWidths.length - 1] as HTMLElement, {
      target: { value: "800" },
    });
    expect(saveButton().disabled).toBe(false);
    fireEvent.click(saveButton());
    const ids = (again.mock.calls[0]?.[0] as BreakpointSet).viewport.map(
      def => def.id
    );
    expect(ids).toEqual(expect.arrayContaining(["breakpoint", "tablet-2"]));

    // The same NAME twice is still refused, and said about the name.
    cleanup();
    open(stored());
    fireEvent.click(
      screen.getAllByRole("button", { name: "Add screen size" })[0]
    );
    const twice = screen.getAllByLabelText("Name");
    const last = twice[twice.length - 1] as HTMLElement;
    fireEvent.change(last, { target: { value: " tablet" } });
    expect(saveButton().disabled).toBe(true);
    expect(last.getAttribute("aria-invalid")).toBe("true");
    expect(
      screen.getByText('Another screen size is already called "tablet".')
    ).toBeTruthy();
  });

  it("survives an unrelated edit byte for byte", () => {
    // The engine files stored styles under the id VERBATIM, so normalising one
    // that arrived with surrounding whitespace re-keys it on a width edit and
    // detaches those styles — underneath a field the author cannot even type
    // in. Trimming looks like tidying and is a rename.
    const value: BreakpointSet = {
      viewport: [{ id: " tablet ", label: "Tablet", maxWidth: 991 }],
      container: [],
    };
    const onSave = open(value);

    fireEvent.change(screen.getByDisplayValue("991"), {
      target: { value: "768" },
    });
    fireEvent.click(saveButton());

    const saved = onSave.mock.calls[0]?.[0] as BreakpointSet;
    expect(saved.viewport[0]?.id).toBe(" tablet ");
  });

  it("is editable on a row added in this session", () => {
    // The separating case: a blanket read-only id would make it impossible to
    // name a NEW breakpoint, so the test must distinguish the two.
    open(stored());
    fireEvent.click(
      screen.getAllByRole("button", { name: "Add screen size" })[0]
    );

    const blank = screen
      .getAllByRole("textbox")
      .filter(el => (el as HTMLInputElement).value === "");
    expect(blank.length).toBeGreaterThan(0);
    expect(blank.every(el => (el as HTMLInputElement).readOnly === false)).toBe(
      true
    );
  });
});

describe("the draft", () => {
  it("does not mutate the set it was given", () => {
    const value = stored();
    open(value);

    fireEvent.change(screen.getByDisplayValue("991"), {
      target: { value: "600" },
    });

    expect(value.viewport[0]?.maxWidth).toBe(991);
  });
});

describe("where each screen size applies", () => {
  it("reads each row as every surface describes it: Desktop from just above the widest, the others up to their width", () => {
    open({
      viewport: [
        { id: "tablet", label: "Tablet", maxWidth: 991 },
        { id: "mobile", label: "Mobile", maxWidth: 575 },
      ],
      container: [],
    });
    // The base is the fixed first row, not an editable one.
    const base = (): string =>
      document.querySelector("[data-base-row]")?.textContent ?? "";
    expect(base()).toBe("Desktop · 992px and wider");
    // Each width is read "up to", so a row reads "Tablet · up to 991px".
    expect(
      screen
        .getAllByLabelText("up to")
        .map(field => (field as HTMLInputElement).value)
    ).toEqual(["991", "575"]);
    // Desktop's range follows the widths being typed.
    fireEvent.change(screen.getByDisplayValue("991"), {
      target: { value: "1024" },
    });
    expect(base()).toBe("Desktop · 1025px and wider");
    // No second wording beside the rows.
    expect(screen.queryByText(/always applies|–\d+px|pixels/)).toBeNull();
  });
});

describe("telling the host about a save", () => {
  it("says when a save starts and when it settles", async () => {
    let settle: (value: undefined) => void = () => {};
    const onSave = vi.fn(
      () =>
        new Promise<undefined>(resolve => {
          settle = resolve;
        })
    );
    const onSavingChange = vi.fn();
    render(
      <BreakpointEditor
        value={stored()}
        onSave={onSave}
        onClose={vi.fn()}
        onSavingChange={onSavingChange}
      />
    );
    fireEvent.click(saveButton());
    expect(onSavingChange).toHaveBeenLastCalledWith(true);
    settle(undefined);
    await waitFor(() => expect(onSavingChange).toHaveBeenLastCalledWith(false));
  });
});

describe("container widths", () => {
  it("offers the first one on a site that has none", () => {
    open(stored());
    expect(screen.queryByText("Container widths")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Add container width" })
    );
    expect(screen.getByText("Container widths")).toBeTruthy();
    // One "Add container width" now, the section's own.
    expect(
      screen.getAllByRole("button", { name: "Add container width" })
    ).toHaveLength(1);
  });

  it("says container width in its placeholder, its button and its errors, never screen size", () => {
    open(stored());
    fireEvent.click(
      screen.getByRole("button", { name: "Add container width" })
    );
    const name = screen.getByPlaceholderText("Container width name");
    // The screen size list keeps its own button; the container's says what
    // it adds.
    expect(
      screen.getAllByRole("button", { name: "Add screen size" })
    ).toHaveLength(1);
    expect(
      screen.getByRole("button", { name: "Remove container width" })
    ).toBeTruthy();
    // A width with no name: the error names a container width.
    const widths = screen.getAllByLabelText("up to");
    fireEvent.change(widths[widths.length - 1] as HTMLElement, {
      target: { value: "600" },
    });
    expect(screen.getByText("Give this container width a name.")).toBeTruthy();
    fireEvent.change(name, { target: { value: "Card" } });
    fireEvent.click(
      screen.getByRole("button", { name: "Add container width" })
    );
    const names = screen.getAllByPlaceholderText("Container width name");
    fireEvent.change(names[1] as HTMLElement, { target: { value: "card" } });
    expect(
      screen.getByText('Another container width is already called "card".')
    ).toBeTruthy();
    // No error on screen speaks of a screen size.
    const errors = [...document.querySelectorAll('[id$="-error"]')].map(
      error => error.textContent ?? ""
    );
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.filter(error => /screen size/i.test(error))).toEqual([]);
  });

  it("shows no error before anything is typed, and saves without the empty rows", () => {
    const onSave = open(stored());
    fireEvent.click(screen.getByRole("button", { name: "Add screen size" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Add container width" })
    );
    // Two new rows, nothing typed: no field is marked, nothing is said.
    expect(screen.getByPlaceholderText("Container width name")).toBeTruthy();
    expect(
      screen
        .getAllByRole("textbox")
        .some(field => field.getAttribute("aria-invalid") === "true")
    ).toBe(false);
    expect(screen.getByRole("status").textContent).toBe("");
    expect(saveButton().disabled).toBe(false);
    fireEvent.click(saveButton());
    expect(onSave).toHaveBeenCalledWith(stored(), stored());
  });

  it("puts a problem on the row it is about, past a row nothing was typed into", () => {
    open(stored());
    // Two new rows: the first left empty, the second given only a width.
    fireEvent.click(screen.getByRole("button", { name: "Add screen size" }));
    fireEvent.click(screen.getByRole("button", { name: "Add screen size" }));
    const names = screen.getAllByLabelText("Name");
    const widths = screen.getAllByLabelText("up to");
    fireEvent.change(widths[2] as HTMLElement, { target: { value: "600" } });
    expect(names[1]?.getAttribute("aria-invalid")).toBe("false");
    expect(names[2]?.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getAllByText("Give this screen size a name.")).toHaveLength(
      1
    );
    // Desktop's range counts the width typed, before the row is named.
    expect(document.querySelector("[data-base-row]")?.textContent).toBe(
      "Desktop · 992px and wider"
    );
    fireEvent.change(widths[2] as HTMLElement, { target: { value: "1100" } });
    expect(document.querySelector("[data-base-row]")?.textContent).toBe(
      "Desktop · 1101px and wider"
    );
  });

  it("states one limit for both lists, and says it on an add button at the limit", () => {
    const limit =
      "A site can have up to 7 screen sizes and 7 container widths.";
    open({
      viewport: [
        { id: "a", label: "A", maxWidth: 1200 },
        { id: "b", label: "B", maxWidth: 1000 },
        { id: "c", label: "C", maxWidth: 800 },
        { id: "d", label: "D", maxWidth: 600 },
        { id: "e", label: "E", maxWidth: 400 },
        { id: "f", label: "F", maxWidth: 300 },
      ],
      container: [{ id: "narrow", label: "Narrow", maxWidth: 400 }],
    });
    expect(screen.getAllByText(limit)).toHaveLength(1);
    expect(screen.queryByText(/more\.$|as many as/)).toBeNull();
    // Desktop and six others: the seventh screen size, the limit.
    const full = screen.getByRole("button", {
      name: "Add screen size",
    }) as HTMLButtonElement;
    expect(full.disabled).toBe(true);
    expect(full.title).toBe(limit);
    const room = screen.getByRole("button", {
      name: "Add container width",
    }) as HTMLButtonElement;
    expect(room.disabled).toBe(false);
  });
});
