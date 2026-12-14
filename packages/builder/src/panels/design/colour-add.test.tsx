// @vitest-environment jsdom

/**
 * Every "Add color" in the Colours tab opens one form: the tab's pinned one
 * at its foot, and each named group's own at the end of its list. The form
 * holds a name, the colour and its contrast as one badge; nothing is added
 * until its "Add color", and Cancel, Escape or a click outside add nothing.
 */
import type { SiteTokenSet } from "@nextlyhq/blocks-engine";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { colourGroups } from "./colour-groups";
import { TokensPanel } from "./tokens-panel";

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
}: {
  onChange: (next: SiteTokenSet) => void;
}): React.JSX.Element {
  const latest = React.useRef(SITE);
  const [set, setSet] = React.useState(SITE);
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

/** Each entry point: the button's name, and the group its form starts on. */
const ENTRY_POINTS: readonly [string, string, string][] = [
  ["the tab's pinned Add color", "Add color", "Brand"],
  ["a group's own Add color", "Add color to Text", "Text"],
];

describe.each(ENTRY_POINTS)("%s", (_where, button, group) => {
  const open = async (): Promise<HTMLElement> => {
    fireEvent.click(screen.getByRole("button", { name: button }));
    return screen.findByRole("dialog", { name: "Add a color" });
  };

  it("opens one form: a name, the colour, one contrast badge, Cancel and Add color", async () => {
    render(<Host onChange={vi.fn()} />);
    const form = await open();
    expect(within(form).getByLabelText("Name")).toBeDefined();
    // One colour, labelled as such while it has no dark value of its own;
    // its swatch says what it picks once, not "the color color".
    const colour = within(form).getByLabelText("Color");
    expect(within(form).queryByLabelText("Light")).toBeNull();
    expect(
      within(form).getByRole("button", { name: "Pick the color" })
    ).toBeDefined();
    expect(
      within(form).getByRole("combobox", { name: `Group, ${group}` })
    ).toBeDefined();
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
    expect(within(form).getByRole("button", { name: "Cancel" })).toBeDefined();
    expect(
      within(form).getByRole("button", { name: "Add color" })
    ).toBeDefined();
  });

  it("adds nothing until Add color, then the colour, named, in its group", async () => {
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
    expect(
      colourGroups(saved).find(each => each.name === group)?.identities
    ).toContain("color.accent");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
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
    ["a click outside", () => fireEvent.pointerDown(document.body)],
  ] as const)("adds nothing on %s", async (_how, close) => {
    const onChange = vi.fn();
    render(<Host onChange={onChange} />);
    const form = await open();
    fireEvent.change(within(form).getByLabelText("Name"), {
      target: { value: "Accent" },
    });
    close(form);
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

describe("the form's colour field beside a colour's own editor", () => {
  it("reads Light and Dark once the colour has a dark value of its own", async () => {
    render(<Host onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Add color" }));
    const form = await screen.findByRole("dialog", { name: "Add a color" });
    fireEvent.click(
      within(form).getByRole("switch", {
        name: "Different color in dark mode",
      })
    );
    expect(within(form).getByLabelText("Light")).toBeDefined();
    expect(within(form).getByLabelText("Dark")).toBeDefined();
    expect(within(form).queryByLabelText("Color")).toBeNull();
    // The badge stays in the first field, the colour's light value.
    const light = within(form).getByLabelText("Light");
    expect(
      within(form)
        .getByRole("button", { name: /^Contrast/ })
        .closest(".nx-vars-editor__colour")
        ?.contains(light)
    ).toBe(true);
  });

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
