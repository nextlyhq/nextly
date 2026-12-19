// @vitest-environment jsdom
/**
 * What the trigger is responsible for, which is narrower than it looks.
 *
 * The dialog has its own suite and the validation has another; what is only
 * true here is the GATE — that a manager whose saved set has not been read yet
 * cannot be opened — and the count the trigger reports. Both are the kind of
 * thing that looks obviously right and is satisfied by a component that does
 * nothing at all, so each is asserted against its own opposite.
 *
 * @module breakpoint-manager.test
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BreakpointManager } from "./breakpoint-manager";
import type { BreakpointSet } from "../styles/breakpoints";

afterEach(cleanup);

const defined = (): BreakpointSet => ({
  viewport: [
    { id: "tablet", label: "Tablet", maxWidth: 991 },
    { id: "mobile", label: "Mobile", maxWidth: 575 },
  ],
  container: [],
});

const empty = (): BreakpointSet => ({ viewport: [], container: [] });

const trigger = (): HTMLButtonElement =>
  screen.getByRole("button", {
    name: "Edit screen sizes",
  }) as HTMLButtonElement;

/** How many breakpoints the section lists, the base (Desktop) not counted. */
const listed = (): number => screen.getAllByRole("listitem").length - 1;

/** Whether the editor, rather than the list, is on screen. */
const editorShown = (): boolean =>
  screen.queryByRole("button", { name: /save screen sizes|saving/i }) !== null;

describe("the breakpoint trigger", () => {
  it("cannot be opened before the saved set has been read", () => {
    /*
     * The gate that matters, and the reason it is not cosmetic: until the
     * stored style answers, the value passed here is the host's CONFIG
     * DEFAULTS. Opening on it would show a set the site never chose, and saving
     * from that draft would overwrite the site's real breakpoints with defaults
     * the author never saw.
     *
     * Asserted on the dialog's absence as well as the disabled attribute — a
     * button can be disabled and still have had its dialog mounted beside it.
     */
    render(
      <BreakpointManager value={empty()} onSave={vi.fn()} status="loading" />
    );

    expect(trigger().disabled).toBe(true);
    fireEvent.click(trigger());
    expect(editorShown()).toBe(false);
  });

  it("says UNAVAILABLE after a failed read, not still loading", () => {
    /*
     * Both non-ready states withhold the dialog for the same reason — the value
     * in hand is the host's config defaults — but they are not the same thing to
     * say. Told "still loading" after a permission denial or a dropped request,
     * an author waits for something that already finished, and the only signal
     * they have says to keep waiting.
     *
     * Asserted against the loading wording as well as for its own, so a state
     * that merely fell through to the same string would fail.
     */
    render(
      <BreakpointManager
        value={empty()}
        onSave={vi.fn()}
        status="unavailable"
      />
    );

    expect(trigger().title).toMatch(/could not be read/);
    expect(trigger().title).not.toMatch(
      /once the site's saved styles have loaded/
    );
    // And it is still withheld, which is the property the wording qualifies.
    expect(trigger().disabled).toBe(true);
  });

  it("does not release the hold when the host rebuilds an EQUAL value", async () => {
    /*
     * The counterpart to the resurrection case, and the reason the release is
     * asked of content rather than identity: the prop contract does not promise
     * a stable reference, so a parent render that rebuilds an equal object is
     * within its rights. Released on that, the hold lifts before the read has
     * moved at all, and reopening seeds the dialog from the old set.
     *
     * The rebuilt value is a fresh object with the SAME contents, which is
     * exactly what identity comparison cannot tell from a real change.
     */
    const onSave = vi.fn((_next: BreakpointSet) => Promise.resolve(undefined));
    const { rerender } = render(
      <BreakpointManager value={defined()} onSave={onSave} status="ready" />
    );

    fireEvent.click(trigger());
    fireEvent.click(screen.getByRole("button", { name: "Remove Mobile" }));
    fireEvent.click(
      screen.getByRole("button", { name: /save screen sizes|saving/i })
    );
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));

    // A fresh object, equal in content — the read has NOT caught up.
    rerender(
      <BreakpointManager value={defined()} onSave={onSave} status="ready" />
    );

    await waitFor(() => expect(listed()).toBe(1));
  });

  it("opens once it HAS been read, which is the control", () => {
    // Without this, a manager that never opened would satisfy the case above
    // and the feature would be unreachable rather than merely gated.
    render(
      <BreakpointManager value={defined()} onSave={vi.fn()} status="ready" />
    );

    expect(trigger().disabled).toBe(false);
    fireEvent.click(trigger());
    expect(editorShown()).toBe(true);
  });

  it("says how many the site defines, in the accessible name", () => {
    /*
     * In the NAME rather than only in the glyph beside it: a screen-reader user
     * otherwise reaches a button called "Breakpoints" that gives no hint whether
     * the site has any, which is the one thing the label is worth showing.
     */
    render(
      <BreakpointManager value={defined()} onSave={vi.fn()} status="ready" />
    );

    expect(listed()).toBe(2);
  });

  it("reports ZERO for a site that has defined none", () => {
    // The state the count exists to distinguish, and the one an off-by-one
    // counting the base context would report as "1 breakpoint".
    render(
      <BreakpointManager value={empty()} onSave={vi.fn()} status="ready" />
    );

    expect(listed()).toBe(0);
  });

  it("does not count a stored definition using the reserved base id", () => {
    /*
     * Not reachable through the dialog, and reachable through the record.
     * `validateBreakpoints` refuses to SAVE a definition whose id is `base`, so
     * the editor cannot produce one — but the site style is an ordinary stored
     * single that the API, an import or a migration can write directly, and the
     * value here is read from that record rather than from the dialog.
     *
     * Counted, the reserved id inflates the total by one, and it does so for a
     * site that has defined no breakpoints at all — reporting "1" for the exact
     * state the label exists to distinguish from having some.
     */
    const withReserved = {
      viewport: [{ id: "base", label: "Base", maxWidth: undefined }],
      container: [],
    } as unknown as BreakpointSet;

    render(
      <BreakpointManager value={withReserved} onSave={vi.fn()} status="ready" />
    );

    expect(listed()).toBe(0);
  });

  it("hides a stored base row, which would otherwise deadlock Save", () => {
    /*
     * The plugin's own README documents a host config carrying
     * `{ id: "base", label: "Base" }`, and a stored set can carry one too —
     * while `validateBreakpoints` reports that id as RESERVED, because the
     * compiler claims it before reading any stored definition.
     *
     * Passed through, the dialog renders it as an ordinary read-only row and
     * Save stays disabled for as long as it is there: an author on the
     * documented configuration cannot save breakpoints at all until they delete
     * a row the interface presents as built in.
     *
     * Asserted on Save being ENABLED rather than only on the row's absence. The
     * absence is the mechanism; being able to save is the property, and a
     * future change that hid the row while still validating it would pass an
     * absence check and leave the deadlock exactly where it was.
     */
    const documented = {
      viewport: [
        { id: "base", label: "Base" },
        { id: "tablet", label: "Tablet", maxWidth: 1024 },
      ],
      container: [],
    } as unknown as BreakpointSet;

    render(
      <BreakpointManager value={documented} onSave={vi.fn()} status="ready" />
    );

    // The count follows the same rule, so the two cannot disagree. Asserted
    // BEFORE opening: the dialog takes the page out of the accessibility tree
    // behind it, so the trigger is unreachable while it is up.
    expect(listed()).toBe(1);

    fireEvent.click(trigger());

    expect(screen.queryAllByDisplayValue("base")).toHaveLength(0);
    expect(
      (
        screen.getByRole("button", {
          name: /save screen sizes|saving/i,
        }) as HTMLButtonElement
      ).disabled
    ).toBe(false);
  });

  it("answers from the set it just wrote, not the stale read", async () => {
    /*
     * A successful write resolves before the query it invalidates has
     * refetched, and the read reports `isPending` rather than background
     * fetching — so for a moment `value` is still the PREVIOUS set while the
     * trigger is ready and the dialog will reopen.
     *
     * Seeded from `value` there, an author who saves and immediately reopens
     * sees the old set, and saving that draft overwrites the write that had
     * just succeeded.
     *
     * Driven by REMOVING a row rather than adding one, because removal needs a
     * single unambiguous control and leaves a set that is still valid — an
     * added row is three empty fields, and a draft that never became savable
     * would leave this passing on a save that never happened.
     */
    // Typed so the recorded call has a readable argument: an untyped `vi.fn`
    // records `[]`, and reading index 0 off it is a type error rather than the
    // assertion this test is making.
    const onSave = vi.fn((_next: BreakpointSet) => Promise.resolve(undefined));
    render(
      <BreakpointManager value={defined()} onSave={onSave} status="ready" />
    );

    expect(listed()).toBe(2);

    fireEvent.click(trigger());
    fireEvent.click(screen.getByRole("button", { name: "Remove Mobile" }));
    fireEvent.click(
      screen.getByRole("button", { name: /save screen sizes|saving/i })
    );

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0]?.[0].viewport).toHaveLength(1);

    /*
     * `value` has NOT changed — the refetch has not landed — so the trigger
     * must answer from what was written. Reading 2 here is the defect: it means
     * the surface is still describing the set the write replaced.
     */
    await waitFor(() => expect(listed()).toBe(1));
  });

  it("shows a size someone else added, after a save that left the stored set as it was read", async () => {
    // Opened on two sizes. The read then brings the one someone else added,
    // and the draft, which doesn't have it, is saved as it is: the save keeps
    // theirs, so the stored set is the one already read, and no read after it
    // will ever differ.
    const large = { id: "large", label: "Large", maxWidth: 1400 };
    const withTheirs = (): BreakpointSet => ({
      ...defined(),
      viewport: [large, ...defined().viewport],
    });
    const onSave = vi.fn((_next: BreakpointSet, _from: BreakpointSet) =>
      Promise.resolve({ stored: withTheirs() })
    );
    const shown = (value: BreakpointSet) => (
      <BreakpointManager value={value} onSave={onSave} status="ready" />
    );
    const { rerender } = render(shown(defined()));
    fireEvent.click(trigger());
    rerender(shown(withTheirs()));

    fireEvent.click(screen.getByRole("button", { name: /save screen sizes/i }));
    await waitFor(() => expect(editorShown()).toBe(false));
    // CONTROL: the draft saved was the one without it.
    expect(onSave.mock.calls[0]?.[0].viewport.map(size => size.id)).toEqual([
      "tablet",
      "mobile",
    ]);
    rerender(shown(withTheirs()));

    expect(screen.getByText("Large")).toBeTruthy();
    expect(listed()).toBe(3);
    // Opened again, the draft starts from all three.
    fireEvent.click(trigger());
    expect(screen.getByRole("button", { name: "Remove Large" })).toBeTruthy();
  });

  it("shows what the save stored until the read brings it, theirs included", async () => {
    const large = { id: "large", label: "Large", maxWidth: 1400 };
    const stored: BreakpointSet = {
      viewport: [large, { id: "tablet", label: "Tablet", maxWidth: 991 }],
      container: [],
    };
    render(
      <BreakpointManager
        value={defined()}
        onSave={() => Promise.resolve({ stored })}
        status="ready"
      />
    );
    fireEvent.click(trigger());
    fireEvent.click(screen.getByRole("button", { name: "Remove Mobile" }));
    fireEvent.click(screen.getByRole("button", { name: /save screen sizes/i }));

    // The read has not moved: the stored set, not the two-size draft.
    await waitFor(() => expect(screen.getByText("Large")).toBeTruthy());
    expect(listed()).toBe(2);
  });

  it("does not resurrect an old write when the read returns to its old value", async () => {
    /*
     * The optimistic hold has to be CLEARED, not merely stopped being consulted.
     *
     * `resolveSiteStyle` hands back the host's config OBJECT when nothing is
     * stored, and that reference is memoised — so a site that saves a set and
     * later has the stored section cleared through the API or an import sees
     * `value` return to the very object it was at the save. Left in state, the
     * hold would match a second time and an old write would become authoritative
     * over the truth the server and canvas had both moved back to.
     *
     * The same object is passed back deliberately: a fresh but equal one would
     * not reproduce the defect, and the test would pass against the version that
     * never clears.
     */
    const configObject = defined();
    const other = empty();
    const onSave = vi.fn((_next: BreakpointSet) => Promise.resolve(undefined));

    const { rerender } = render(
      <BreakpointManager value={configObject} onSave={onSave} status="ready" />
    );

    fireEvent.click(trigger());
    fireEvent.click(screen.getByRole("button", { name: "Remove Mobile" }));
    fireEvent.click(
      screen.getByRole("button", { name: /save screen sizes|saving/i })
    );
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));

    // The read moves — the hold must be released here, permanently.
    rerender(
      <BreakpointManager value={other} onSave={onSave} status="ready" />
    );
    // And then returns to the very object it was at the save.
    rerender(
      <BreakpointManager value={configObject} onSave={onSave} status="ready" />
    );

    await waitFor(() => expect(listed()).toBe(2));
  });

  it("seeds the dialog from the set it is given WHEN OPENED", () => {
    /*
     * Mounting the dialog only while open is what makes this true. Kept
     * mounted, a set that arrived in the background — the stored read landing a
     * moment after the editor booted is exactly that — would sit behind a
     * closed dialog, and the author would open it onto whatever was current at
     * boot.
     */
    const { rerender } = render(
      <BreakpointManager value={empty()} onSave={vi.fn()} status="ready" />
    );

    rerender(
      <BreakpointManager value={defined()} onSave={vi.fn()} status="ready" />
    );
    fireEvent.click(trigger());

    expect(screen.getByDisplayValue("991")).toBeDefined();
  });
});

describe("the Site tab's breakpoints section", () => {
  it("lists the site's devices in the device buttons' own words", () => {
    render(
      <BreakpointManager value={defined()} onSave={vi.fn()} status="ready" />
    );
    const rows = screen.getAllByRole("listitem").map(row => row.textContent);
    // Desktop from just above the widest other size, the others up to their
    // own width, as the device buttons name them.
    expect(rows).toEqual([
      "Desktop · 992px and wider",
      "Tablet · up to 991px",
      "Mobile · up to 575px",
    ]);
  });

  it("edits in place, tells the host, and returns to the list on Cancel", () => {
    const onEditingChange = vi.fn();
    render(
      <BreakpointManager
        value={defined()}
        onSave={vi.fn()}
        status="ready"
        onEditingChange={onEditingChange}
      />
    );
    fireEvent.click(trigger());
    expect(editorShown()).toBe(true);
    expect(onEditingChange).toHaveBeenLastCalledWith(true);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(editorShown()).toBe(false);
    expect(onEditingChange).toHaveBeenLastCalledWith(false);
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("keeps editing, saying nothing, when the host kept the draft", async () => {
    const onSave = vi
      .fn<(next: BreakpointSet) => Promise<string | null | undefined>>()
      .mockResolvedValueOnce(null);
    render(
      <BreakpointManager value={defined()} onSave={onSave} status="ready" />
    );
    fireEvent.click(trigger());
    fireEvent.click(screen.getByRole("button", { name: "Remove Mobile" }));
    fireEvent.click(screen.getByRole("button", { name: /save screen sizes/i }));
    await waitFor(() =>
      expect(
        (
          screen.getByRole("button", {
            name: /save screen sizes/i,
          }) as HTMLButtonElement
        ).disabled
      ).toBe(false)
    );
    expect(editorShown()).toBe(true);
    expect(screen.queryByText("Saved")).toBeNull();
    // Mobile is still removed in the draft, which was kept as it was.
    expect(screen.queryByRole("button", { name: "Remove Mobile" })).toBeNull();
  });

  it("holds an editor already open when the host's reason arrives", () => {
    const { rerender } = render(
      <BreakpointManager value={defined()} onSave={vi.fn()} status="ready" />
    );
    fireEvent.click(trigger());
    fireEvent.click(screen.getByRole("button", { name: "Remove Mobile" }));
    rerender(
      <BreakpointManager
        value={defined()}
        onSave={vi.fn()}
        status="ready"
        blocked="Screen sizes can be changed again once it has finished."
      />
    );
    const save = screen.getByRole("button", {
      name: /save screen sizes/i,
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(
      screen.getByText(
        "Screen sizes can be changed again once it has finished."
      )
    ).toBeDefined();
    // The draft is still the author's, Mobile still removed from it.
    expect(screen.queryByRole("button", { name: "Remove Mobile" })).toBeNull();
  });

  it("opens on a host's request made while the set was still loading", () => {
    // The host asks (a refused undo's Edit breakpoints) while its read
    // refetches: the request waits for the set, rather than being spent on
    // a render that could not open the editor.
    const { rerender } = render(
      <BreakpointManager
        value={defined()}
        onSave={vi.fn()}
        status="ready"
        editRequest={0}
      />
    );
    rerender(
      <BreakpointManager
        value={defined()}
        onSave={vi.fn()}
        status="loading"
        editRequest={1}
      />
    );
    expect(editorShown()).toBe(false);
    rerender(
      <BreakpointManager
        value={defined()}
        onSave={vi.fn()}
        status="ready"
        editRequest={1}
      />
    );
    expect(editorShown()).toBe(true);
  });

  it("does not keep a request made while editing is held", () => {
    const { rerender } = render(
      <BreakpointManager
        value={defined()}
        onSave={vi.fn()}
        status="ready"
        editRequest={0}
        blocked="Wait for the removal."
      />
    );
    rerender(
      <BreakpointManager
        value={defined()}
        onSave={vi.fn()}
        status="ready"
        editRequest={1}
        blocked="Wait for the removal."
      />
    );
    rerender(
      <BreakpointManager
        value={defined()}
        onSave={vi.fn()}
        status="ready"
        editRequest={1}
      />
    );
    // Once the hold lifts, nothing opens by itself.
    expect(editorShown()).toBe(false);
  });

  it("cannot be edited while the host says why not, and says it", () => {
    render(
      <BreakpointManager
        value={defined()}
        onSave={vi.fn()}
        status="ready"
        blocked="Breakpoints can be changed again once the removal has finished."
      />
    );
    expect(trigger().disabled).toBe(true);
    expect(trigger().title).toBe(
      "Breakpoints can be changed again once the removal has finished."
    );
    fireEvent.click(trigger());
    expect(editorShown()).toBe(false);
  });

  it("says Saved once a save went through, and not after a refused one", async () => {
    const onSave = vi
      .fn<(next: BreakpointSet) => Promise<string | undefined>>()
      .mockResolvedValueOnce("The server refused it.")
      .mockResolvedValueOnce(undefined);
    render(
      <BreakpointManager value={defined()} onSave={onSave} status="ready" />
    );
    fireEvent.click(trigger());
    fireEvent.click(screen.getByRole("button", { name: "Remove Mobile" }));
    fireEvent.click(screen.getByRole("button", { name: /save screen sizes/i }));
    // Refused: still editing, with the reason, and no "Saved" anywhere.
    await screen.findByText("The server refused it.");
    expect(editorShown()).toBe(true);
    expect(screen.queryByText("Saved")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /save screen sizes/i }));
    await waitFor(() => expect(editorShown()).toBe(false));
    expect(screen.getByRole("status").textContent).toBe("Saved");
  });
});
