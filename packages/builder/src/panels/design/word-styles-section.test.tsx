// @vitest-environment jsdom
/**
 * Design › Text › "Word styles": a style made with a name, a size relative
 * to the text around it, and optionally a color and a weight, through the
 * ask-first "+ Add word style" form; edited and renamed in its row's popup,
 * keeping its id; ordered with Alt+arrows or its ⋯ menu; and removed only
 * after asking.
 */
import type { SiteTokenSet, WordStyle } from "@nextlyhq/blocks-engine";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { fill, openAddForm, press } from "./add-form.fixture";
import { WordStylesSection } from "./word-styles-section";

afterEach(cleanup);

beforeAll(() => {
  const element = window.Element.prototype as unknown as Record<
    string,
    unknown
  >;
  element.scrollIntoView = function scrollIntoView(): void {};
  element.hasPointerCapture = () => false;
  element.releasePointerCapture = () => undefined;
  (window as unknown as Record<string, unknown>).ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
});

const ACCENT: WordStyle = {
  id: "accent",
  name: "Accent",
  size: 112,
  color: { $token: "color.brand" },
};
const SMALL: WordStyle = { id: "small-print", name: "Small print", size: 78 };

const SITE: SiteTokenSet = {
  tokens: [
    {
      name: "color.brand",
      label: "Brand",
      kind: "color",
      values: { light: "#0f8f86" },
    },
  ],
};

/** The section over a site that keeps what it writes; every write, in order. */
function draw(
  wordStyles: readonly WordStyle[],
  readOnly = false
): { writes: SiteTokenSet[] } {
  const writes: SiteTokenSet[] = [];
  function Host(): React.JSX.Element {
    const [set, setSet] = React.useState<SiteTokenSet>({ ...SITE, wordStyles });
    return (
      <WordStylesSection
        tokens={set}
        mode="light"
        readOnly={readOnly}
        onChange={next => {
          writes.push(next);
          setSet(next);
        }}
      />
    );
  }
  render(<Host />);
  return { writes };
}

const rows = (): string[] =>
  [...document.querySelectorAll<HTMLElement>("[data-word-style]")].map(
    row => row.textContent ?? ""
  );

describe("the word styles in Design › Text", () => {
  it("lists each style by name, with its size relative to the text and its color", () => {
    draw([ACCENT, SMALL]);
    expect(screen.getByRole("heading", { name: /Word styles/ })).toBeTruthy();
    // What a word style is sits behind the section's ⓘ, as Design's do.
    expect(
      screen.getByRole("button", { name: "About Word styles" })
    ).toBeTruthy();
    expect(rows()).toEqual([
      "Accent112% of the text, Brand",
      "Small print78% of the text",
    ]);
  });

  it("makes a style with a name, a size, and a weight through the add form, and nothing before", async () => {
    const { writes } = draw([ACCENT]);
    const form = await openAddForm(
      screen.getByRole("button", { name: "Add word style" }),
      "New word style"
    );
    expect(writes).toEqual([]);
    fill(form, "Name", "Big number");
    act(() => {
      fireEvent.change(within(form).getByLabelText("Size"), {
        target: { value: "190" },
      });
    });
    act(() => {
      fireEvent.blur(within(form).getByLabelText("Size"));
    });
    await press(form, "Add word style");
    expect(writes.at(-1)?.wordStyles).toEqual([
      ACCENT,
      { id: "big-number", name: "Big number", size: 190 },
    ]);
  });

  it("refuses a name another style has, saying so in the form", async () => {
    const { writes } = draw([ACCENT]);
    const form = await openAddForm(
      screen.getByRole("button", { name: "Add word style" }),
      "New word style"
    );
    fill(form, "Name", "Accent");
    await press(form, "Add word style");
    expect(writes).toEqual([]);
    expect(within(form).getByRole("status").textContent).toBe(
      'Another word style is already called "Accent".'
    );
  });

  it("renames a style in its popup, keeping its id so words keep wearing it", async () => {
    const { writes } = draw([ACCENT, SMALL]);
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: /^Accent/ }));
    });
    const editor = await screen.findByRole("dialog", { name: "Edit Accent" });
    fill(editor, "Name", "Brand words");
    expect(writes.at(-1)?.wordStyles?.[0]).toEqual({
      ...ACCENT,
      name: "Brand words",
    });
  });

  it("keeps a refused name refused while another part changes, saving nothing", async () => {
    const { writes } = draw([ACCENT, SMALL]);
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: /^Accent/ }));
    });
    const editor = await screen.findByRole("dialog", { name: "Edit Accent" });
    fill(editor, "Name", "Small print");
    expect(writes).toEqual([]);
    const size = within(editor).getByLabelText("Size");
    act(() => {
      fireEvent.change(size, { target: { value: "130" } });
      fireEvent.blur(size);
    });
    // The field still shows the refused name, so nothing is saved and the
    // reason stays until the name is corrected.
    expect(writes).toEqual([]);
    expect(within(editor).getByRole("alert").textContent).toBe(
      'Another word style is already called "Small print".'
    );
    fill(editor, "Name", "Brand words");
    expect(writes.at(-1)?.wordStyles?.[0]).toEqual({
      ...ACCENT,
      name: "Brand words",
      size: 130,
    });
  });

  it("opens again on the stored style after closing on a refused change", async () => {
    const { writes } = draw([ACCENT, SMALL]);
    const row = screen.getByRole("button", { name: /^Accent/ });
    act(() => {
      fireEvent.click(row);
    });
    const editor = await screen.findByRole("dialog", { name: "Edit Accent" });
    fill(editor, "Name", "Small print");
    act(() => {
      fireEvent.keyDown(editor, { key: "Escape" });
    });
    expect(screen.queryByRole("dialog", { name: "Edit Accent" })).toBeNull();
    act(() => {
      fireEvent.click(row);
    });
    // Nothing was saved, so the fields show what is stored, with no reason.
    const again = await screen.findByRole("dialog", { name: "Edit Accent" });
    expect(within(again).getByLabelText<HTMLInputElement>("Name").value).toBe(
      "Accent"
    );
    expect(within(again).queryByRole("alert")).toBeNull();
    expect(writes).toEqual([]);
  });

  it("changes a style's size, and refuses one out of range", async () => {
    const { writes } = draw([SMALL]);
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: /^Small print/ }));
    });
    const editor = await screen.findByRole("dialog", {
      name: "Edit Small print",
    });
    const size = within(editor).getByLabelText("Size");
    act(() => {
      fireEvent.change(size, { target: { value: "500" } });
      fireEvent.blur(size);
    });
    expect(writes).toEqual([]);
    expect(within(editor).getByRole("alert").textContent).toBe(
      "Type a size from 50 to 300."
    );
    act(() => {
      fireEvent.change(size, { target: { value: "70" } });
      fireEvent.blur(size);
    });
    expect(writes.at(-1)?.wordStyles).toEqual([{ ...SMALL, size: 70 }]);
  });

  it("says a style's weight, and takes its color off with No color", async () => {
    const { writes } = draw([{ ...ACCENT, weight: 700 }]);
    expect(rows()).toEqual(["Accent112% of the text, Brand, Bold 700"]);
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: /^Accent/ }));
    });
    const editor = await screen.findByRole("dialog", { name: "Edit Accent" });
    act(() => {
      fireEvent.click(within(editor).getByRole("button", { name: "No color" }));
    });
    expect(writes.at(-1)?.wordStyles).toEqual([
      { id: "accent", name: "Accent", size: 112, weight: 700 },
    ]);
  });

  it("orders the styles with Alt and the arrow keys, the order the toolbar lists them in", () => {
    const { writes } = draw([ACCENT, SMALL]);
    act(() => {
      fireEvent.keyDown(screen.getByRole("button", { name: /^Small print/ }), {
        key: "ArrowUp",
        altKey: true,
      });
    });
    expect(writes.at(-1)?.wordStyles).toEqual([SMALL, ACCENT]);
  });

  it("asks before removing a style, and Keep keeps it", async () => {
    const { writes } = draw([ACCENT, SMALL]);
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: /^Accent/ }));
    });
    const editor = await screen.findByRole("dialog", { name: "Edit Accent" });
    act(() => {
      fireEvent.click(
        within(editor).getByRole("button", { name: "Remove Accent…" })
      );
    });
    const ask = within(editor).getByRole("group", { name: "Remove Accent" });
    expect(ask.textContent).toContain(
      "Words with this style look like the text around them again."
    );
    act(() => {
      fireEvent.click(within(ask).getByRole("button", { name: "Keep" }));
    });
    expect(writes).toEqual([]);
    act(() => {
      fireEvent.click(
        within(editor).getByRole("button", { name: "Remove Accent…" })
      );
    });
    act(() => {
      fireEvent.click(
        within(
          within(editor).getByRole("group", { name: "Remove Accent" })
        ).getByRole("button", { name: "Remove Accent" })
      );
    });
    expect(writes.at(-1)?.wordStyles).toEqual([SMALL]);
  });

  it("offers nothing to change where the panel is read-only", () => {
    draw([ACCENT], true);
    expect(screen.queryByRole("button", { name: "Add word style" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "More actions for Accent" })
    ).toBeNull();
  });

  it("says there are none yet, and still offers to add one", () => {
    draw([]);
    expect(screen.getByText("No word styles yet.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add word style" })).toBeTruthy();
  });
});
