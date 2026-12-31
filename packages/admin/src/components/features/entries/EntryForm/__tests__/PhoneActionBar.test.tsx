/**
 * On a phone the editor draws a bar at its foot, and the header draws its main
 * action there instead of in the top row: the same press, with its arrow and
 * the step beside it (Request changes… beside Approve), and its menu with
 * every row it holds (saving, the preview), while ⋯ stays in the top row. The
 * bar is the last thing in the editor's reading order, as it is
 * on screen, keeps the device's safe area clear, and makes every control a
 * 44 px target. Wider than a phone nothing moves.
 *
 * @module components/features/entries/EntryForm/__tests__/PhoneActionBar.test
 */
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { render, screen, within } from "@admin/__tests__/utils";
import { TOAST_OFFSET_BOTTOM_PROPERTY } from "@admin/constants/ui";

import { DocumentActionBar, type ActionBinding } from "../DocumentActionBar";
import type { EditorDocumentAction } from "../document-actions";
import type { DocumentPanelMode } from "../document-panel-mode";
import {
  PHONE_ACTION_BAR_ATTRIBUTE,
  PhoneActionBarFrame,
} from "../PhoneActionBar";

/** A reviewer's header: Approve leads, Request changes… beside it, Save on its arrow. */
const ACTIONS: EditorDocumentAction[] = [
  { id: "review-step:approve", label: "Approve", placement: "primary" },
  {
    id: "review-step:requestChanges",
    label: "Request changes…",
    placement: "toolbar",
  },
  { id: "save", label: "Save draft", placement: "publish-menu" },
  { id: "duplicate", label: "Duplicate", placement: "menu", group: "document" },
];

function bindings(): Record<string, ActionBinding> {
  return {
    "review-step:approve": { onSelect: vi.fn() },
    "review-step:requestChanges": { onSelect: vi.fn() },
    save: { onSelect: vi.fn() },
    duplicate: { onSelect: vi.fn() },
  };
}

/** The editor as its frame draws it: the header's row, a field, then the bar's place. */
function renderEditor(
  panelMode: DocumentPanelMode,
  wired: Record<string, ActionBinding> = bindings()
) {
  render(
    <PhoneActionBarFrame shown={panelMode === "sheet"}>
      <div data-testid="top-row">
        <DocumentActionBar
          actions={ACTIONS}
          bindings={wired}
          panelMode={panelMode}
          mainMenuItems={[
            { id: "preview", label: "Preview", onSelect: vi.fn() },
          ]}
        />
      </div>
      <label>
        Summary
        <input />
      </label>
    </PhoneActionBarFrame>
  );
  return wired;
}

describe("the main action on a phone", () => {
  it("sits in the bar at the editor's foot, with the step beside it, and not in the top row", () => {
    renderEditor("sheet");
    const bar = screen.getByRole("region", { name: "Actions" });
    const top = screen.getByTestId("top-row");

    expect(
      within(bar).getByRole("button", { name: "Approve" })
    ).toHaveAttribute("data-primary", "true");
    // The bar has the room the top row lacks: the step is a button beside it.
    expect(
      within(bar).getByRole("button", { name: "Request changes…" })
    ).toBeInTheDocument();
    expect(
      within(bar).getByRole("button", { name: "More ways to publish" })
    ).toBeInTheDocument();
    // Drawn once: the top row keeps only ⋯.
    expect(within(top).queryByRole("button", { name: "Approve" })).toBeNull();
    expect(
      within(top).queryByRole("button", { name: "Request changes…" })
    ).toBeNull();
    expect(
      within(top).getByRole("button", { name: "More actions" })
    ).toBeInTheDocument();
  });

  it("runs the header's own binding when pressed", async () => {
    const user = userEvent.setup();
    const wired = renderEditor("sheet");
    const bar = screen.getByRole("region", { name: "Actions" });

    await user.click(within(bar).getByRole("button", { name: "Approve" }));
    await user.click(
      within(bar).getByRole("button", { name: "Request changes…" })
    );

    expect(wired["review-step:approve"]!.onSelect).toHaveBeenCalledTimes(1);
    expect(wired["review-step:requestChanges"]!.onSelect).toHaveBeenCalledTimes(
      1
    );
  });

  it("keeps saving and the preview on its arrow, and the document's other rows in ⋯", async () => {
    const user = userEvent.setup();
    renderEditor("sheet");
    const bar = screen.getByRole("region", { name: "Actions" });

    // The main button's menu moves with it, rows and all.
    await user.click(
      within(bar).getByRole("button", { name: "More ways to publish" })
    );
    const arrowRows = (await screen.findAllByRole("menuitem")).map(
      row => row.textContent
    );
    expect(arrowRows).toContain("Save draft");
    expect(arrowRows).toContain("Preview");
    await user.keyboard("{Escape}");

    await user.click(
      within(screen.getByTestId("top-row")).getByRole("button", {
        name: "More actions",
      })
    );
    const moreRows = (await screen.findAllByRole("menuitem")).map(
      row => row.textContent
    );
    expect(moreRows).toContain("Duplicate");
    expect(moreRows).not.toContain("Preview");
  });

  it("comes last in the reading and Tab order, after the form, as it is on screen", async () => {
    const user = userEvent.setup();
    renderEditor("sheet");
    const top = screen.getByTestId("top-row");
    const bar = screen.getByRole("region", { name: "Actions" });

    within(top).getByRole("button", { name: "More actions" }).focus();
    await user.tab();
    expect(screen.getByRole("textbox", { name: "Summary" })).toHaveFocus();
    await user.tab();
    expect(
      within(bar).getByRole("button", { name: "Request changes…" })
    ).toHaveFocus();
    await user.tab();
    expect(within(bar).getByRole("button", { name: "Approve" })).toHaveFocus();
  });

  it("clears the device's safe area and makes each control a 44 px target", () => {
    renderEditor("sheet");
    const bar = screen.getByRole("region", { name: "Actions" });

    expect(bar).toHaveAttribute(PHONE_ACTION_BAR_ATTRIBUTE);
    expect(bar.className).toContain("env(safe-area-inset-bottom");
    expect(bar.className).toContain("env(safe-area-inset-left");
    expect(bar.className).toContain("env(safe-area-inset-right");
    expect(bar.className).toContain("[&_button]:min-h-11");
    expect(bar.className).toContain("[&_button]:min-w-11");
    // In the editor's flow at its foot, so the last field scrolls clear of it.
    expect(bar.className).toContain("sticky");
    expect(bar.className).toContain("bottom-0");
  });
});

describe("wider than a phone", () => {
  it.each(["floating", "docked"] as const)(
    "draws no bar, and the main action stays in the top row (%s)",
    panelMode => {
      renderEditor(panelMode);
      const top = screen.getByTestId("top-row");

      expect(screen.queryByRole("region", { name: "Actions" })).toBeNull();
      expect(
        within(top).getByRole("button", { name: "Approve" })
      ).toHaveAttribute("data-primary", "true");
      expect(
        within(top).getByRole("button", { name: "Request changes…" })
      ).toBeInTheDocument();
    }
  );

  it("keeps the step in the main button's menu on a phone outside the editor's frame", async () => {
    // A surface with no phone bar of its own, such as a header drawn alone:
    // nothing is moved, and the step folds as the top row needs.
    const user = userEvent.setup();
    render(
      <DocumentActionBar
        actions={ACTIONS}
        bindings={bindings()}
        panelMode="sheet"
      />
    );
    expect(screen.queryByRole("region", { name: "Actions" })).toBeNull();
    expect(screen.getByRole("button", { name: "Approve" })).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "More ways to publish" })
    );
    expect((await screen.findAllByRole("menuitem"))[0]).toHaveTextContent(
      "Request changes…"
    );
  });
});

describe("toasts on a phone", () => {
  // jsdom lays nothing out: the bar is given the height a phone draws it at.
  const BAR_HEIGHT = 61;
  const offsetHeight = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "offsetHeight"
  );

  function barHasHeight(): void {
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.hasAttribute(PHONE_ACTION_BAR_ATTRIBUTE) &&
          this.childElementCount > 0
          ? BAR_HEIGHT
          : 0;
      },
    });
  }

  afterEach(() => {
    if (offsetHeight !== undefined) {
      Object.defineProperty(
        HTMLElement.prototype,
        "offsetHeight",
        offsetHeight
      );
    }
    document.documentElement.style.removeProperty(TOAST_OFFSET_BOTTOM_PROPERTY);
  });

  const offset = () =>
    document.documentElement.style.getPropertyValue(
      TOAST_OFFSET_BOTTOM_PROPERTY
    );

  it("sit above the bar while it is shown, and go back to their corner when it goes", () => {
    barHasHeight();
    const { rerender } = render(
      <PhoneActionBarFrame shown>
        <DocumentActionBar
          actions={ACTIONS}
          bindings={bindings()}
          panelMode="sheet"
        />
      </PhoneActionBarFrame>
    );
    // The bar's whole height, safe area included, and a small gap above it.
    expect(offset()).toBe(`calc(${BAR_HEIGHT}px + 0.5rem)`);

    // Wider than a phone: no bar, so toasts take their own corner again.
    rerender(
      <PhoneActionBarFrame shown={false}>
        <DocumentActionBar
          actions={ACTIONS}
          bindings={bindings()}
          panelMode="floating"
        />
      </PhoneActionBarFrame>
    );
    expect(offset()).toBe("");
  });

  it("keep their corner while the bar holds nothing, and once the editor closes", () => {
    barHasHeight();
    // Only More's rows: nothing for the bar, which is drawn empty and hidden.
    const { unmount } = render(
      <PhoneActionBarFrame shown>
        <DocumentActionBar
          actions={[ACTIONS[3]!]}
          bindings={bindings()}
          panelMode="sheet"
        />
      </PhoneActionBarFrame>
    );
    expect(offset()).toBe("");
    unmount();
    expect(offset()).toBe("");
  });
});
