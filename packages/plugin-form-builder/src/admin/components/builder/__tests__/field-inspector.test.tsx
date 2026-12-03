// @vitest-environment jsdom

/**
 * Where the form editor's field settings open: docked at the window's edge on
 * a wide window with room for the list beside them, over the list on a
 * narrower one, and as a full-screen sheet with a back control on a phone.
 * Never under the row: there is one panel, placed by the window.
 *
 * jsdom lays nothing out, so the window is stated through `matchMedia` and the
 * room beside the list through the row's measured width.
 */
import { TooltipProvider } from "@nextlyhq/ui";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { AnyFormField } from "../../../../types";
import { FormBuilderProvider } from "../../../context/FormBuilderContext";
import { FieldCards } from "../FieldCards";
import { FieldInspector } from "../FieldInspector";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => undefined;
  Element.prototype.releasePointerCapture = () => undefined;
  Element.prototype.scrollIntoView = () => undefined;
});

let restoreRect: (() => void) | undefined;
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  restoreRect?.();
  restoreRect = undefined;
});

const EMAIL: AnyFormField = { type: "email", name: "email", label: "Email" };

/** A window `width` px wide, as the panel's queries read it. */
function windowOf(width: number) {
  vi.stubGlobal(
    "matchMedia",
    (query: string) =>
      ({
        matches: width >= Number(/min-width: (\d+)px/.exec(query)?.[1] ?? 0),
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }) as unknown as MediaQueryList
  );
}

/** The editor's row, which the list and a docked panel share, as `width` px. */
function rowOf(width: number) {
  const original = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function () {
    return { ...original.call(this), width } as DOMRect;
  };
  restoreRect = () => {
    HTMLElement.prototype.getBoundingClientRect = original;
  };
}

/** The form editor's list and its inspector, side by side as the page draws them. */
async function openEmail() {
  render(
    <TooltipProvider>
      <FormBuilderProvider initialData={{ fields: [EMAIL] }}>
        <div className="flex">
          <div className="min-w-0 flex-1">
            <FieldCards
              enabledTypes={["email"]}
              onAddField={() => {}}
              dockedSettings="host"
            />
          </div>
          <FieldInspector />
        </div>
      </FormBuilderProvider>
    </TooltipProvider>
  );
  const row = within(screen.getByRole("list", { name: "Form fields" }))
    .getAllByRole("button", { name: /^Email/ })
    .find(button => button.hasAttribute("aria-expanded"));
  await userEvent.setup().click(row!);
}

describe("the form editor's field settings", () => {
  it("dock at the window's edge on a wide window with room beside the list", async () => {
    windowOf(1440);
    rowOf(1368);
    await openEmail();
    const docked = screen.getByRole("complementary", {
      name: "Field settings",
    });
    expect(docked.style.width).toBe("480px");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("open over the list on a wide window that leaves the list under 480px", async () => {
    windowOf(1280);
    rowOf(940);
    await openEmail();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(
      screen.queryByRole("complementary", { name: "Field settings" })
    ).toBeNull();
  });

  it("open over the list below 1280px, with a ✕ and no back control", async () => {
    windowOf(1024);
    await openEmail();
    const over = screen.getByRole("dialog");
    expect(
      within(over).getByRole("button", { name: "Close field settings" })
    ).toBeTruthy();
    expect(
      within(over).queryByRole("button", { name: "Back to fields" })
    ).toBeNull();
  });

  it("open as a full-screen sheet with a back control on a phone, which closes it", async () => {
    windowOf(390);
    await openEmail();
    const sheet = screen.getByRole("dialog");
    expect(
      within(sheet).queryByRole("button", { name: "Close field settings" })
    ).toBeNull();
    await userEvent
      .setup()
      .click(within(sheet).getByRole("button", { name: "Back to fields" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("never open under the row", async () => {
    // Below 1024px the row used to hold the settings itself. Hidden elements
    // are read too: the sheet hides the page behind it from a role query, so
    // without them the absence would hold whatever the row drew.
    windowOf(800);
    await openEmail();
    expect(
      screen.queryByRole("region", { name: "Email settings", hidden: true })
    ).toBeNull();
    // The row controls the one panel, wherever it opened, and its list item
    // holds no settings of its own.
    const sheet = screen.getByRole("dialog");
    const row = screen
      .getAllByRole("button", { name: /^Email/, hidden: true })
      .find(button => button.hasAttribute("aria-expanded"));
    expect(row?.getAttribute("aria-controls")).toBe(sheet.id);
    expect(
      within(row!.closest("li")!).queryByRole("textbox", { hidden: true })
    ).toBeNull();
  });

  it("speak of visitors and submissions, never of entries or the record editor", async () => {
    windowOf(1440);
    rowOf(1368);
    await openEmail();
    const panel = screen.getByRole("complementary", { name: "Field settings" });
    expect(
      within(panel).getByText(
        "What visitors see above the field. Left blank, the name is shown."
      )
    ).toBeTruthy();
    expect(
      within(panel)
        .getByRole("switch", { name: "Required" })
        .getAttribute("aria-describedby")
    ).toBeTruthy();
    expect(panel.textContent).toContain(
      "Visitors can't submit the form without it"
    );
    expect(panel.textContent).not.toMatch(
      /record editor|\bentry\b|\bentries\b/i
    );
  });
});
