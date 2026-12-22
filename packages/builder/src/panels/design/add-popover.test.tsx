// @vitest-environment jsdom

/**
 * Every "+ Add …" of the Variables view asks first: it opens a form that fits
 * what it makes, and nothing is made until the form's own "Add …". Cancel,
 * Escape and a click outside make nothing; Enter adds once the form can be
 * added and not before; "Add another" adds and starts the form over.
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
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { pressOutside } from "../../shared/press-outside.fixture";

import { fill, openAddForm, press } from "./add-form.fixture";
import { AddPopover } from "./add-popover";
import { FontChoicesContext } from "./font-choices";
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

const SITE: SiteTokenSet = {
  tokens: [
    { name: "color.brand", kind: "color", values: { light: "#1d2b6b" } },
    { name: "font-size.body", kind: "dimension", values: { light: "16px" } },
    { name: "line-height.body", kind: "number", values: { light: "1.5" } },
    { name: "space.4", kind: "dimension", values: { light: "1rem" } },
    { name: "radius.md", kind: "dimension", values: { light: "8px" } },
    {
      name: "shadow.soft",
      kind: "shadow",
      values: { light: "0 1px 2px rgb(0 0 0 / 0.1)" },
    },
    { name: "font.heading", kind: "fontFamily", values: { light: "serif" } },
    { name: "size.wide", kind: "dimension", values: { light: "72rem" } },
  ],
};

/** Every set the panel wrote, in order: one entry is one step to undo. */
let writes: SiteTokenSet[] = [];
beforeEach(() => {
  writes = [];
});

function Host({ site = SITE }: { site?: SiteTokenSet }): React.JSX.Element {
  const [set, setSet] = React.useState(site);
  const latest = React.useRef(set);
  return (
    <FontChoicesContext.Provider
      value={{
        faces: [
          {
            family: "Inter",
            src: [{ url: "/fonts/inter.woff2", format: "woff2" }],
            weight: "400",
            style: "normal",
          },
        ],
        fromCode: [],
      }}
    >
      <TokensPanel
        tokens={set}
        currentTokens={() => latest.current}
        onChange={next => {
          latest.current = next;
          setSet(next);
          writes.push(next);
        }}
      />
    </FontChoicesContext.Provider>
  );
}

const button = (name: string): HTMLElement =>
  screen.getByRole("button", { name });
const field = (form: HTMLElement, name: string): HTMLInputElement =>
  within(form).getByRole("textbox", { name });

/** What the last write added to what came before it. */
function added(site = SITE): SiteTokenSet["tokens"] {
  const before = writes.at(-2) ?? site;
  const known = new Set(before.tokens.map(token => token.name));
  return (writes.at(-1)?.tokens ?? []).filter(token => !known.has(token.name));
}

/** Opens a kind's form from "Add value"'s menu. */
async function openFromMenu(item: string, title: string): Promise<HTMLElement> {
  fireEvent.keyDown(button("Add value"), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: item }));
  return screen.findByRole("dialog", { name: title });
}

const closed = (title: string): Promise<void> =>
  waitFor(() =>
    expect(screen.queryByRole("dialog", { name: title })).toBeNull()
  );

describe("each add row's form", () => {
  it.each([
    ["Add type size", "New type size", ["Name", "Size", "Line height"]],
    ["Add spacing", "New spacing", ["Name", "Value"]],
    ["Add radius", "New radius", ["Name", "Value"]],
  ])("%s asks for what it makes", async (name, title, fields) => {
    render(<Host />);
    const form = await openAddForm(button(name), title);
    expect(within(form).getByText(title)).toBeDefined();
    for (const each of fields) expect(field(form, each)).toBeDefined();
    expect(field(form, "Name").placeholder).toMatch(/^For example, /);
    for (const action of ["Cancel", "Add another", name]) {
      expect(within(form).getByRole("button", { name: action })).toBeDefined();
    }
    expect(writes).toEqual([]);
  });

  it.each([
    ["Size", "New size"],
    ["Number", "New number"],
    ["Duration", "New duration"],
    ["Custom value", "New custom value"],
  ])("Add value's %s asks for a name and a value", async (item, title) => {
    render(<Host />);
    const form = await openFromMenu(item, title);
    expect(field(form, "Name").value).toBe("");
    expect(field(form, "Value").value).toBe("");
    expect(writes).toEqual([]);
  });

  it("a shadow's is built from a shadow that shows", async () => {
    render(<Host />);
    const form = await openAddForm(button("Add shadow"), "New shadow");
    const layer = within(form).getByRole("group", { name: "Layer 1" });
    expect(within(layer).getByLabelText<HTMLInputElement>("Down").value).toBe(
      "4"
    );
    await press(form, "Add shadow");
    expect(added()[0]?.label).toMatch(/^Shadow 0 4 12/);
  });

  it("a font's has no name field, says to choose one, and takes the family's own name", async () => {
    render(<Host />);
    const form = await openAddForm(button("Add font"), "New font");
    expect(within(form).queryByRole("textbox", { name: "Name" })).toBeNull();
    const pick = within(form).getByRole("button", { name: /Choose a font/ });
    await press(form, "Add font");
    expect(within(form).getByText("Choose a font first.")).toBeDefined();
    expect(writes).toEqual([]);
    fireEvent.click(pick);
    fireEvent.click(await screen.findByRole("option", { name: /Inter/ }));
    await press(form, "Add font");
    expect(added()[0]).toMatchObject({ label: "Inter", kind: "fontFamily" });
  });
});

describe("leaving a form", () => {
  it.each([
    ["Cancel", (form: HTMLElement) => press(form, "Cancel")],
    [
      "Escape",
      async (form: HTMLElement) => {
        fireEvent.keyDown(field(form, "Name"), { key: "Escape" });
      },
    ],
    ["a click outside", async () => act(async () => pressOutside())],
  ] as const)("makes nothing on %s", async (_how, leave) => {
    render(<Host />);
    const form = await openAddForm(button("Add radius"), "New radius");
    fill(form, "Name", "Pill");
    fill(form, "Value", "12");
    await leave(form);
    await closed("New radius");
    expect(writes).toEqual([]);
    await waitFor(() =>
      expect(document.activeElement).toBe(button("Add radius"))
    );
  });
});

describe("adding", () => {
  it("writes the value named, as one change, and puts focus on its row with no editor open", async () => {
    render(<Host />);
    const form = await openAddForm(button("Add radius"), "New radius");
    fill(form, "Name", "Pill");
    fill(form, "Value", "12");
    expect(writes).toEqual([]);
    await press(form, "Add radius");
    await closed("New radius");
    expect(writes).toHaveLength(1);
    expect(added()).toEqual([
      expect.objectContaining({
        name: "radius.pill",
        label: "Pill",
        values: { light: "12px" },
      }),
    ]);
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("data-variable-key")).toBe(
        "radius.pill"
      )
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each([
    ["720px", "720px"],
    ["45rem", "45rem"],
  ])("keeps the unit pasted in %s", async (typed, stored) => {
    render(<Host />);
    const form = await openAddForm(button("Add spacing"), "New spacing");
    fill(form, "Value", typed);
    await press(form, "Add spacing");
    expect(added()[0]?.values.light).toBe(stored);
  });

  it("on Enter, in the value's own field too, with what is typed there", async () => {
    render(<Host />);
    const form = await openAddForm(button("Add radius"), "New radius");
    const value = field(form, "Value");
    value.focus();
    fireEvent.change(value, { target: { value: "12" } });
    // Still in the field: its own Enter commits it, then the form adds.
    fireEvent.keyDown(value, { key: "Enter" });
    await closed("New radius");
    expect(added()[0]?.label).toBe("Radius 12 px");
  });

  it("not on Enter while the value is missing, which it says", async () => {
    render(<Host />);
    const form = await openAddForm(button("Add radius"), "New radius");
    fireEvent.change(field(form, "Name"), { target: { value: "Pill" } });
    fireEvent.keyDown(field(form, "Name"), { key: "Enter" });
    expect(within(form).getByText("Type a value first.")).toBeDefined();
    expect(writes).toEqual([]);
    // Typing one answers it.
    fireEvent.input(field(form, "Value"), { target: { value: "1" } });
    expect(within(form).queryByText("Type a value first.")).toBeNull();
  });

  it("not once the value is emptied again, though it held one", async () => {
    render(<Host />);
    const form = await openFromMenu("Custom value", "New custom value");
    fill(form, "Value", "auto");
    fill(form, "Value", "");
    await press(form, "Add custom value");
    expect(within(form).getByText("Type a value first.")).toBeDefined();
    expect(writes).toEqual([]);
  });

  it("not while the name is one another variable has", async () => {
    render(<Host />);
    const form = await openAddForm(button("Add radius"), "New radius");
    fill(form, "Name", "Space 4");
    fill(form, "Value", "12");
    await press(form, "Add radius");
    expect(field(form, "Name").getAttribute("aria-invalid")).toBe("true");
    expect(writes).toEqual([]);
  });

  it("not on the Enter that ends an input method's word", async () => {
    render(<Host />);
    const form = await openAddForm(button("Add radius"), "New radius");
    fill(form, "Value", "12");
    fireEvent.keyDown(field(form, "Name"), { key: "Enter", isComposing: true });
    expect(writes).toEqual([]);
  });
});

describe("Add another", () => {
  it("adds, says so, and starts the form over on its name, still open", async () => {
    render(<Host />);
    const form = await openAddForm(button("Add radius"), "New radius");
    fill(form, "Name", "Pill");
    fill(form, "Value", "12");
    await press(form, "Add another");
    expect(writes).toHaveLength(1);
    const still = screen.getByRole("dialog", { name: "New radius" });
    expect(within(still).getByText("Pill added")).toBeDefined();
    expect(field(still, "Name").value).toBe("");
    expect(field(still, "Value").value).toBe("");
    expect(document.activeElement).toBe(field(still, "Name"));
    fill(still, "Value", "20");
    await press(still, "Add radius");
    await closed("New radius");
    expect(
      writes
        .at(-1)
        ?.tokens.slice(-2)
        .map(token => token.label)
    ).toEqual(["Pill", "Radius 20 px"]);
  });

  it("stays open where the first add lists a group hidden until then", async () => {
    render(
      <Host
        site={{ tokens: SITE.tokens.filter(t => t.name !== "size.wide") }}
      />
    );
    const form = await openFromMenu("Number", "New number");
    fill(form, "Value", "3");
    await press(form, "Add another");
    const still = screen.getByRole("dialog", { name: "New number" });
    fill(still, "Value", "4");
    await press(still, "Add number");
    await closed("New number");
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("data-variable-key")).toBe(
        "number.4"
      )
    );
    // Its line at the end of the view has gone with the form.
    expect(screen.getAllByRole("button", { name: "Add value" })).toHaveLength(
      1
    );
  });

  it("from the tab's pinned Add color opens no editor in between", async () => {
    render(<Host />);
    const form = await openAddForm(button("Add color"), "Add a color");
    fill(form, "Name", "Accent");
    await press(form, "Add another");
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(added()[0]?.label).toBe("Accent");
  });
});

describe("a color", () => {
  it("left unnamed is called by its value", async () => {
    render(<Host />);
    const form = await openAddForm(
      button("Add color to Colors"),
      "Add a color"
    );
    fill(form, "Color", "#ff8800");
    await press(form, "Add color");
    expect(added()[0]).toMatchObject({
      label: "Color #FF8800",
      name: "color.ff8800",
    });
  });

  it("keeps its CSS name when it is renamed in the editor opened for it", async () => {
    render(<Host />);
    const form = await openAddForm(button("Add color"), "Add a color");
    fill(form, "Name", "Accent");
    await press(form, "Add color");
    const editor = await screen.findByRole("dialog", { name: "Edit Accent" });
    fill(editor, "Name", "Sea");
    fireEvent.keyDown(field(editor, "Name"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      writes.at(-1)?.tokens.find(token => token.label === "Sea")?.name
    ).toBe("color.accent");
  });

  it("is not added from an emptied box", async () => {
    render(<Host />);
    const form = await openAddForm(button("Add color"), "Add a color");
    fill(form, "Color", "");
    await press(form, "Add color");
    expect(writes).toEqual([]);
  });
});

describe("a duration", () => {
  it("keeps the unit chosen before its number is typed", async () => {
    render(<Host />);
    const form = await openFromMenu("Duration", "New duration");
    const unit = within(form).getByRole("combobox", { name: "Unit for Value" });
    fireEvent.keyDown(unit, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "s" }));
    fill(form, "Value", "2");
    await press(form, "Add duration");
    expect(added()[0]).toMatchObject({
      label: "Duration 2 s",
      values: { light: "2s" },
    });
  });
});

describe("where focus goes when the new row is drawn late", () => {
  /** An add whose row is drawn only when the returned function is called. */
  function addOneLate(): { draw: () => void; opener: HTMLElement } {
    let show: (shown: boolean) => void = () => undefined;
    function Late(): React.JSX.Element {
      const [shown, setShown] = React.useState(false);
      show = setShown;
      return (
        <>
          {shown ? <button type="button">New row</button> : null}
          <button type="button">Elsewhere</button>
          <AddPopover
            words="Add thing"
            kinds={[["thing", "Thing"]]}
            formName={() => "Add a thing"}
          >
            {(_kind, host) => (
              <button
                type="button"
                onClick={() =>
                  host.added(
                    "Added",
                    page =>
                      [...page.querySelectorAll("button")].find(
                        each => each.textContent === "New row"
                      ),
                    false
                  )
                }
              >
                Make it
              </button>
            )}
          </AddPopover>
        </>
      );
    }
    render(<Late />);
    const opener = screen.getByRole("button", { name: "Add thing" });
    fireEvent.click(opener);
    fireEvent.click(screen.getByRole("button", { name: "Make it" }));
    return { draw: () => act(() => show(true)), opener };
  }

  it("waits on the button, then goes to the row once it is drawn", async () => {
    const { draw, opener } = addOneLate();
    await waitFor(() => expect(document.activeElement).toBe(opener));
    draw();
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("New row")
    );
  });

  it("stays where the author has gone meanwhile", async () => {
    const { draw, opener } = addOneLate();
    await waitFor(() => expect(document.activeElement).toBe(opener));
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    act(() => elsewhere.focus());
    draw();
    await new Promise(resolve => window.setTimeout(resolve, 100));
    expect(document.activeElement).toBe(elsewhere);
  });

  it("stays on the button where no row is ever drawn in time", async () => {
    const { draw, opener } = addOneLate();
    await waitFor(() => expect(document.activeElement).toBe(opener));
    await new Promise(resolve => window.setTimeout(resolve, 2_200));
    draw();
    await new Promise(resolve => window.setTimeout(resolve, 100));
    expect(document.activeElement).toBe(opener);
  });

  it("stays on the button when a frame runs after the two seconds", async () => {
    const frames: FrameRequestCallback[] = [];
    let now = 1_000;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    const frame = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation(callback => frames.push(callback));
    try {
      const { draw, opener } = addOneLate();
      await waitFor(() => expect(document.activeElement).toBe(opener));
      await waitFor(() => expect(frames.length).toBeGreaterThan(0));
      // The row is drawn, but the frame that finds it comes too late.
      now += 2_001;
      draw();
      act(() => {
        for (const run of frames.splice(0)) run(now);
      });
      expect(document.activeElement).toBe(opener);
    } finally {
      frame.mockRestore();
      clock.mockRestore();
    }
  });
});
