// @vitest-environment jsdom

/**
 * Every "Add color" in the Colours tab opens one form: the tab's pinned one
 * at its foot, and each named group's own at the end of its list. The form
 * holds a name and the colour with its contrast as one badge, then Cancel
 * and Add color: no group menu and no dark-mode switch. A group's own add
 * files the colour in that group; the pinned one writes no group, and shows
 * the new colour selected, its editor open, so its ⋯ (Move to group…) is
 * beside it. Nothing is added until "Add color", and Cancel, Escape or a
 * click outside add nothing.
 */
import type { SiteTokenSet } from "@nextlyhq/blocks-engine";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { heightClass, variantOf } from "../../shared/button-pair.fixture";

import { colourGroups } from "./colour-groups";
import { TokensPanel } from "./tokens-panel";

/**
 * A press outside, down to the click that ends it. A Radix popover closes on
 * that click, not on the pointerdown that starts the press, so a pointerdown
 * alone leaves it open. Run inside an async `act`: the close lands on a
 * microtask after the click.
 */
function pressOutside(target: Element = document.body): void {
  fireEvent.pointerDown(target, { button: 0 });
  fireEvent.pointerUp(target, { button: 0 });
  fireEvent.click(target, { button: 0 });
}

afterEach(cleanup);

beforeAll(() => {
  const element = window.Element.prototype as unknown as Record<
    string,
    unknown
  >;
  element.scrollIntoView = function scrollIntoView(): void {};
  element.hasPointerCapture = () => false;
  element.releasePointerCapture = () => undefined;
  (window as unknown as Record<string, unknown>).ResizeObserver =
    class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
});

/** Two named groups, and the Background and Text a colour is measured on. */
const SITE: SiteTokenSet = {
  tokens: [
    {
      name: "color.brand",
      kind: "color",
      group: "Brand",
      values: { light: "#1d2b6b" },
    },
    {
      name: "color.text",
      kind: "color",
      group: "Text",
      values: { light: "#3b3f46" },
    },
    {
      name: "color.background",
      kind: "color",
      group: "Text",
      values: { light: "#ffffff" },
    },
  ],
} as SiteTokenSet;

/** The panel on the Colours tab, under a host that keeps what it writes. */
function Host({
  onChange,
  site = SITE,
}: {
  onChange: (next: SiteTokenSet) => void;
  site?: SiteTokenSet;
}): React.JSX.Element {
  const latest = React.useRef(site);
  const [set, setSet] = React.useState(site);
  return (
    <TokensPanel
      tokens={set}
      currentTokens={() => latest.current}
      onChange={next => {
        latest.current = next;
        setSet(next);
        onChange(next);
      }}
      groups={["colours"]}
    />
  );
}

/** The colour rows' names, in order. */
const listed = (): string[] =>
  [...document.querySelectorAll(".nx-vars__row .nx-vars__name")].map(
    name => name.textContent ?? ""
  );

/**
 * Each entry point: the button's name, the group the colour is filed in
 * (none for the pinned one), and the group it is listed in. The pinned one's
 * colour is listed with the colours no group names, "Colors", started first
 * where every colour has a group: not in the last group, Text, as a colour
 * with no group listed after Text's would be.
 */
const ENTRY_POINTS: readonly [string, string, string | undefined, string][] = [
  ["the tab's pinned Add color", "Add color", undefined, "Colors"],
  ["a group's own Add color", "Add color to Brand", "Brand", "Brand"],
];

describe.each(ENTRY_POINTS)("%s", (_where, button, filed, listedIn) => {
  const open = async (): Promise<HTMLElement> => {
    fireEvent.click(screen.getByRole("button", { name: button }));
    return screen.findByRole("dialog", { name: "Add a color" });
  };

  it("opens one form: a name, the colour, one contrast badge, Cancel and Add color", async () => {
    render(<Host onChange={vi.fn()} />);
    const form = await open();
    // The agreed form's title, then its fields: no preview of the colour,
    // and the title doesn't turn into the name typed.
    expect(within(form).getByText("New color")).toBeDefined();
    expect(form.querySelector(".nx-colour-add__swatch")).toBeNull();
    fireEvent.change(within(form).getByLabelText("Name"), {
      target: { value: "Accent" },
    });
    expect(within(form).getByText("New color")).toBeDefined();
    expect(within(form).queryByText("Accent")).toBeNull();
    expect(within(form).getByLabelText("Name")).toBeDefined();
    // One colour, always labelled "Color": its swatch says what it picks
    // once, not "the color color".
    const colour = within(form).getByLabelText("Color");
    expect(within(form).queryByLabelText("Light")).toBeNull();
    expect(
      within(form).getByRole("button", { name: "Pick the color" })
    ).toBeDefined();
    // No group menu and no dark-mode switch: a dark value is set in the
    // colour's own editor once it is added.
    expect(within(form).queryByRole("combobox")).toBeNull();
    expect(within(form).queryByText("Group")).toBeNull();
    expect(within(form).queryByRole("switch")).toBeNull();
    expect(within(form).queryByLabelText("Dark")).toBeNull();
    // The contrast is one badge, with no table beside it, inside the
    // colour's own box, after its value.
    const badges = within(form).getAllByRole("button", { name: /^Contrast/ });
    expect(badges).toHaveLength(1);
    const box = badges[0]?.closest(".nx-vars-editor__colour");
    expect(box?.contains(colour)).toBe(true);
    expect(
      colour.compareDocumentPosition(badges[0] as Node) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(within(form).queryByRole("table")).toBeNull();
    // Name, Color, Cancel and Add color, in that order, and nothing else
    // to press but the colour's own swatch and badge.
    expect(
      within(form)
        .getAllByRole("button")
        .map(each => each.textContent)
        .filter(text => text === "Cancel" || text === "Add color")
    ).toEqual(["Cancel", "Add color"]);
  });

  it("draws Cancel as the outline button at Add color's height", async () => {
    render(<Host onChange={vi.fn()} />);
    const form = await open();
    const cancel = within(form).getByRole("button", { name: "Cancel" });
    const add = within(form).getByRole("button", { name: "Add color" });
    expect(variantOf(cancel)).toBe("outline");
    expect(variantOf(add)).toBe("default");
    expect(heightClass(add)).not.toBe("");
    expect(heightClass(cancel)).toBe(heightClass(add));
  });

  it("adds nothing until Add color, then the colour, named, where this add files it", async () => {
    const onChange = vi.fn();
    render(<Host onChange={onChange} />);
    const form = await open();
    // Pressing the button wrote nothing: no "New colour" in the list.
    expect(onChange).not.toHaveBeenCalled();
    expect(listed()).toEqual(["Brand", "Text", "Background"]);
    fireEvent.change(within(form).getByLabelText("Name"), {
      target: { value: "Accent" },
    });
    fireEvent.change(within(form).getByLabelText("Color"), {
      target: { value: "#1d4ed8" },
    });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(within(form).getByRole("button", { name: "Add color" }));
    // One write, so one undo takes it back.
    expect(onChange).toHaveBeenCalledTimes(1);
    const saved = onChange.mock.calls[0]?.[0] as SiteTokenSet;
    const added = saved.tokens.find(token => token.label === "Accent");
    expect(added?.values.light).toBe("#1d4ed8");
    expect(added?.values.dark).toBeUndefined();
    // Filed in the group whose add was pressed; the pinned add files it in
    // none, and the panel lists it as a colour with no group of its own.
    expect(added?.group).toBe(filed);
    expect(
      colourGroups(saved).find(each => each.name === listedIn)?.identities
    ).toContain("color.accent");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Add a color" })).toBeNull()
    );
    expect(listed()).toContain("Accent");
    expect(listed()).not.toContain("New colour");
  });

  it.each([
    [
      "Cancel",
      (form: HTMLElement) =>
        fireEvent.click(within(form).getByRole("button", { name: "Cancel" })),
    ],
    [
      "Escape",
      (form: HTMLElement) =>
        fireEvent.keyDown(within(form).getByLabelText("Name"), {
          key: "Escape",
        }),
    ],
    ["a click outside", () => pressOutside()],
  ] as const)("adds nothing on %s", async (_how, close) => {
    const onChange = vi.fn();
    render(<Host onChange={onChange} />);
    const form = await open();
    fireEvent.change(within(form).getByLabelText("Name"), {
      target: { value: "Accent" },
    });
    await act(async () => close(form));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onChange).not.toHaveBeenCalled();
    expect(listed()).toEqual(["Brand", "Text", "Background"]);
    // Focus goes back to the button that opened it.
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: button })
      )
    );
  });
});

describe("after an add", () => {
  /** Adds "Accent" from the button named, and waits for the form to go. */
  const addFrom = async (button: string): Promise<void> => {
    fireEvent.click(screen.getByRole("button", { name: button }));
    const form = await screen.findByRole("dialog", { name: "Add a color" });
    fireEvent.change(within(form).getByLabelText("Name"), {
      target: { value: "Accent" },
    });
    fireEvent.click(within(form).getByRole("button", { name: "Add color" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Add a color" })).toBeNull()
    );
  };
  /** The new colour's row button. */
  const row = (): HTMLElement | null =>
    document.querySelector<HTMLElement>('[data-variable-key="color.accent"]');

  it("shows the pinned add's colour selected, its editor open beside its row and its Move to group… with it", async () => {
    render(<Host onChange={vi.fn()} />);
    await addFrom("Add color");
    // Selected as a clicked row is: its editor open, the row drawn open.
    const editor = await screen.findByRole("dialog", { name: "Edit Accent" });
    expect(row()?.hasAttribute("data-open")).toBe(true);
    // The colour's own editor, as ever: Light, and its contrast table.
    expect(within(editor).getByLabelText("Light")).toBeDefined();
    // Focus is in its editor, not pulled back to the row behind it.
    await waitFor(() =>
      expect(editor.contains(document.activeElement)).toBe(true)
    );
    // The row keeps its ⋯, where Move to group… is.
    expect(
      row()
        ?.closest(".nx-vars__line")
        ?.querySelector("button[aria-haspopup='menu']")
    ).not.toBeNull();
  });

  it("files a group's own add in that group, and only puts focus on its row there", async () => {
    render(<Host onChange={vi.fn()} />);
    await addFrom("Add color to Brand");
    await waitFor(() => expect(document.activeElement).toBe(row()));
    expect(screen.queryByRole("dialog", { name: "Edit Accent" })).toBeNull();
    expect(
      row()?.closest("[data-colour-group]")?.getAttribute("data-colour-group")
    ).toBe("Brand");
  });
});

describe("after an add, where its row is not drawn", () => {
  /** Adds "Accent" from the button named, and waits for the form to go. */
  const addFrom = async (button: string): Promise<void> => {
    fireEvent.click(screen.getByRole("button", { name: button }));
    const form = await screen.findByRole("dialog", { name: "Add a color" });
    fireEvent.change(within(form).getByLabelText("Name"), {
      target: { value: "Accent" },
    });
    fireEvent.click(within(form).getByRole("button", { name: "Add color" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Add a color" })).toBeNull()
    );
  };
  const row = (): HTMLElement | null =>
    document.querySelector<HTMLElement>('[data-variable-key="color.accent"]');

  it("puts focus back on the pinned Add color once the editor of a colour the search hides is closed", async () => {
    render(<Host onChange={vi.fn()} />);
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search variables" }),
      { target: { value: "Brand" } }
    );
    await addFrom("Add color");
    // Shown, marked new, while its editor is open, though the search
    // doesn't match it.
    const editor = await screen.findByRole("dialog", { name: "Edit Accent" });
    await waitFor(() =>
      expect(editor.contains(document.activeElement)).toBe(true)
    );
    fireEvent.keyDown(document.activeElement as HTMLElement, {
      key: "Escape",
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Edit Accent" })).toBeNull()
    );
    // The search hides its row now, so focus goes back to what added it.
    expect(row()).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Add color" })
      )
    );
  });

  it("draws a group's added colour past the group's first page, and focuses it", async () => {
    // Brand holds a full page, so a colour added at its end is past it.
    const full: SiteTokenSet = {
      tokens: [
        ...Array.from({ length: 50 }, (_, index) => ({
          name: `color.brand-${index + 1}`,
          kind: "color" as const,
          group: "Brand",
          values: { light: "#1d2b6b" },
        })),
        ...SITE.tokens.slice(1),
      ],
    } as SiteTokenSet;
    render(<Host onChange={vi.fn()} site={full} />);
    expect(
      document.querySelectorAll('[data-colour-group="Brand"] .nx-vars__row')
    ).toHaveLength(50);
    await addFrom("Add color to Brand");
    await waitFor(() => expect(row()).not.toBeNull());
    expect(
      row()?.closest("[data-colour-group]")?.getAttribute("data-colour-group")
    ).toBe("Brand");
    await waitFor(() => expect(document.activeElement).toBe(row()));
  });
});

describe("the form's colour field beside a colour's own editor", () => {
  it("leaves a colour's own editor as it was: Light, its swatch named for it, no badge", async () => {
    render(<Host onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /^Brand/ }));
    const editor = await screen.findByRole("dialog", { name: "Edit Brand" });
    expect(within(editor).getByLabelText("Light")).toBeDefined();
    expect(
      within(editor).getByRole("button", { name: /^Pick the light color/ })
    ).toBeDefined();
    expect(
      within(editor).queryByRole("button", { name: /^Contrast/ })
    ).toBeNull();
    expect(
      within(editor).getByRole("table", { name: "Contrast" })
    ).toBeDefined();
  });
});
