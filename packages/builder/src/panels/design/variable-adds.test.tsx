// @vitest-environment jsdom

/**
 * Adding happens where the author is: every list ends with its own add row,
 * whose form adds the variable as the last row of that group and keeps the
 * search. Focus goes to the new row, or back to the add row where a search
 * hides it. What each form asks and refuses is in add-popover.test.tsx; the
 * Colours tab's pinned Add color, which opens the new colour, is here.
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

import { addThrough, fill, openAddForm, press } from "./add-form.fixture";
import { colourGroups } from "./colour-groups";
import { TokensPanel } from "./tokens-panel";
import type { VariableGroup } from "./tokens-studio";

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
    { name: "color.text", kind: "color", values: { light: "#3b3f46" } },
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

/** The panel under a host that keeps the search and the variables. */
function Host({
  tokens = SITE,
  groups,
  initialSearch = "",
}: {
  tokens?: SiteTokenSet;
  groups?: readonly VariableGroup[];
  initialSearch?: string;
}): React.JSX.Element {
  const [set, setSet] = React.useState(tokens);
  const latest = React.useRef(set);
  const [search] = React.useState(initialSearch);
  return (
    <TokensPanel
      tokens={set}
      currentTokens={() => latest.current}
      onChange={next => {
        latest.current = next;
        setSet(next);
      }}
      search={search}
      {...(groups === undefined ? {} : { groups })}
    />
  );
}

const group = (id: VariableGroup): HTMLElement => {
  const found = document.querySelector<HTMLElement>(`[data-group="${id}"]`);
  if (found === null) throw new Error(`no group ${id}`);
  return found;
};

/** The add rows a group ends with, by their names, in order. */
const addRows = (id: VariableGroup): string[] =>
  [...group(id).querySelectorAll<HTMLElement>(".nx-vars__add-row")].map(
    add => add.getAttribute("aria-label") ?? add.textContent ?? ""
  );

describe("the add rows", () => {
  it("ends each list with its own add row, and the headings have none", () => {
    render(<Host />);
    // Each named group of colours ends with its own row, named for it;
    // "New group" moved to the tab's foot.
    expect(addRows("colours")).toEqual(["Add color to Colors"]);
    expect(addRows("type")).toEqual(["Add type size"]);
    expect(addRows("spacing")).toEqual(["Add spacing"]);
    expect(addRows("radius")).toEqual(["Add radius"]);
    expect(addRows("shadows")).toEqual(["Add shadow"]);
    expect(addRows("fonts")).toEqual(["Add font", "Add font weight"]);
    expect(addRows("other")).toEqual(["Add value"]);
    for (const id of [
      "colours",
      "type",
      "spacing",
      "radius",
      "shadows",
      "fonts",
      "other",
    ] as const) {
      const head = group(id).querySelector(".nx-vars__group-head");
      expect(head?.querySelector("button[aria-label^='Add']")).toBeNull();
      // After the last row, not before it.
      const list = group(id).querySelector(".nx-vars__list");
      const add = group(id).querySelector(".nx-vars__add-row");
      expect(
        list !== null &&
          add !== null &&
          list.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
    }
  });

  it('shows a plus and the words "Add color", named for its group', () => {
    render(<Host />);
    const add = within(group("colours")).getByRole("button", {
      name: "Add color to Colors",
    });
    expect(add.textContent).toBe("Add color");
    expect(add.querySelector("svg")).not.toBeNull();
  });

  it("offers each other kind from Add value", async () => {
    render(<Host />);
    fireEvent.pointerDown(
      within(group("other")).getByRole("button", { name: "Add value" }),
      { button: 0, ctrlKey: false }
    );
    const menu = await screen.findByRole("menu");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map(item => item.textContent)
    ).toEqual(["Size", "Number", "Duration", "Custom value"]);
  });

  it("keeps an empty group's line; with no colour yet, the tab's foot adds the first", () => {
    render(<Host tokens={{ tokens: SITE.tokens.slice(2) }} />);
    const colours = group("colours");
    expect(colours.textContent).toContain("No colors yet.");
    // No row of its own beside the foot's "Add color", which it would repeat.
    expect(addRows("colours")).toEqual([]);
    expect(
      screen
        .getAllByRole("button", { name: /^Add color/ })
        .map(button =>
          button.closest(".nx-colours-foot") === null ? "list" : "foot"
        )
    ).toEqual(["foot"]);
  });
});

describe("adding from an add row", () => {
  const listedIn = (id: VariableGroup): (string | null)[] =>
    [...group(id).querySelectorAll(".nx-vars__row .nx-vars__name")].map(
      name => name.textContent
    );

  it("adds the spacing as the last row of its group, and only once the form says so", async () => {
    render(<Host />);
    const form = await openAddForm(
      within(group("spacing")).getByRole("button", { name: "Add spacing" }),
      "New spacing"
    );
    fill(form, "Name", "Gutter");
    fill(form, "Value", "2rem");
    expect(listedIn("spacing")).toEqual(["Space 4"]);
    await press(form, "Add spacing");
    expect(listedIn("spacing")).toEqual(["Space 4", "Gutter"]);
  });

  it("keeps the search: a new row it hides is said to be added, with focus back on the add row", async () => {
    render(<Host initialSearch="space 4" />);
    const addSpacing = (): HTMLElement =>
      within(group("spacing")).getByRole("button", { name: "Add spacing" });
    await addThrough(addSpacing(), "New spacing", "Add spacing", {
      Name: "Gutter",
      Value: "2rem",
    });
    expect(listedIn("spacing")).toEqual(["Space 4"]);
    expect(within(group("spacing")).getByText("Gutter added")).toBeDefined();
    await waitFor(() => expect(document.activeElement).toBe(addSpacing()));
  });

  it("hands focus back the same way to an add row that opened a menu first", async () => {
    // "wide" lists the other values, so their add row is drawn; the new
    // size does not match it, so its row is not.
    render(<Host initialSearch="wide" />);
    const addValue = (): HTMLElement =>
      within(group("other")).getByRole("button", { name: "Add value" });
    fireEvent.keyDown(addValue(), { key: "Enter" });
    // Chosen from the keyboard: focus is on the item, which goes with the
    // menu, not on the add row.
    const item = await screen.findByRole("menuitem", { name: "Size" });
    item.focus();
    fireEvent.click(item);
    const form = await screen.findByRole("dialog", { name: "New size" });
    fill(form, "Name", "Sidebar");
    fill(form, "Value", "20rem");
    await press(form, "Add size");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(listedIn("other")).toEqual(["Wide"]);
    await waitFor(() => expect(document.activeElement).toBe(addValue()));
  });

  it("hides a group the search empties, its add rows with it, while another group still adds", async () => {
    render(<Host initialSearch="space" groups={["colours", "spacing"]} />);
    // The colours match nothing, so their list and add rows are gone with
    // them; the spacing group's add still adds where it is.
    expect(document.querySelector('[data-group="colours"]')).toBeNull();
    await addThrough(
      screen.getByRole("button", { name: "Add spacing" }),
      "New spacing",
      "Add spacing",
      { Name: "Space 8", Value: "2rem" }
    );
    expect(listedIn("spacing")).toEqual(["Space 4", "Space 8"]);
  });

  it("adds no colour from a group's own Add color until its form says so", async () => {
    render(<Host />);
    fireEvent.click(
      within(group("colours")).getByRole("button", {
        name: "Add color to Colors",
      })
    );
    await screen.findByRole("dialog", { name: "Add a color" });
    expect(
      [
        ...group("colours").querySelectorAll(".nx-vars__row .nx-vars__name"),
      ].map(name => name.textContent)
    ).toEqual(["Brand", "Text"]);
  });
});

describe("the Colours tab's pinned Add color", () => {
  /** Two named groups: a colour with none of its own is listed in Text. */
  const GROUPED: SiteTokenSet = {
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

  function Spied({
    onChange,
    readOnly = false,
  }: {
    onChange: (next: SiteTokenSet) => void;
    readOnly?: boolean;
  }): React.JSX.Element {
    const latest = React.useRef(GROUPED);
    const [set, setSet] = React.useState(GROUPED);
    return (
      <TokensPanel
        tokens={set}
        readOnly={readOnly}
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

  const openAdd = async (): Promise<HTMLElement> => {
    fireEvent.click(screen.getByRole("button", { name: "Add color" }));
    return screen.findByRole("dialog", { name: "Add a color" });
  };

  it("opens the add editor: Name, Color with its contrast badge, Cancel and Add color, with no Group menu or dark-mode switch", async () => {
    render(<Spied onChange={vi.fn()} />);
    const editor = await openAdd();
    // Focus starts on the name, so a keyboard author types it at once.
    await waitFor(() =>
      expect(document.activeElement).toBe(within(editor).getByLabelText("Name"))
    );
    expect(within(editor).getByLabelText("Color")).toBeDefined();
    expect(within(editor).queryByRole("combobox")).toBeNull();
    expect(within(editor).queryByText("Group")).toBeNull();
    expect(within(editor).queryByRole("switch")).toBeNull();
    expect(
      within(editor).queryByText("Different color in dark mode")
    ).toBeNull();
    expect(within(editor).queryByLabelText("Dark")).toBeNull();
    // The contrast is one badge; the table is a colour's own editor's.
    expect(
      within(editor).getAllByRole("button", { name: /^Contrast/ })
    ).toHaveLength(1);
    expect(within(editor).queryByRole("table")).toBeNull();
    expect(
      within(editor).getByRole("button", { name: "Cancel" })
    ).toBeDefined();
    expect(
      within(editor).getByRole("button", { name: "Add color" })
    ).toBeDefined();
  });

  it("writes nothing until Add color, then the colour as one change, named, in no group of its own", async () => {
    const onChange = vi.fn();
    render(<Spied onChange={onChange} />);
    const editor = await openAdd();
    fireEvent.change(within(editor).getByLabelText("Name"), {
      target: { value: "Accent" },
    });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(within(editor).getByRole("button", { name: "Add color" }));
    // One write, so one undo takes it back.
    expect(onChange).toHaveBeenCalledTimes(1);
    const saved = onChange.mock.calls[0]?.[0] as SiteTokenSet;
    const added = saved.tokens.find(token => token.label === "Accent");
    expect(added?.name).toBe("color.accent");
    expect(added?.values.dark).toBeUndefined();
    // No group is known here, so none is written: the panel lists it with
    // the colours no group names, "Colors", not in the last group.
    expect(added?.group).toBeUndefined();
    expect(
      colourGroups(saved).find(group => group.name === "Colors")?.identities
    ).toEqual(["color.accent"]);
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Add a color" })).toBeNull()
    );
  });

  it("writes nothing on Cancel", async () => {
    const onChange = vi.fn();
    render(<Spied onChange={onChange} />);
    const editor = await openAdd();
    fireEvent.click(within(editor).getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Add a color" })).toBeNull()
    );
    expect(onChange).not.toHaveBeenCalled();
  });

  it("says why a name can't be used, and adds nothing", async () => {
    const onChange = vi.fn();
    render(<Spied onChange={onChange} />);
    const editor = await openAdd();
    fireEvent.change(within(editor).getByLabelText("Name"), {
      target: { value: "Text" },
    });
    fireEvent.click(within(editor).getByRole("button", { name: "Add color" }));
    expect(within(editor).getByRole("status").textContent).not.toBe("");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("shows the new colour selected once added: its editor open beside its row", async () => {
    render(<Spied onChange={vi.fn()} />);
    const editor = await openAdd();
    fireEvent.change(within(editor).getByLabelText("Name"), {
      target: { value: "Accent" },
    });
    fireEvent.click(within(editor).getByRole("button", { name: "Add color" }));
    const own = await screen.findByRole("dialog", { name: "Edit Accent" });
    expect(
      document
        .querySelector('[data-variable-key="color.accent"]')
        ?.hasAttribute("data-open")
    ).toBe(true);
    await waitFor(() =>
      expect(own.contains(document.activeElement)).toBe(true)
    );
    expect(
      document.querySelector(".nx-colours-foot [role='status']")?.textContent
    ).toBe("Accent added to Colors");
  });

  it("keeps the new colour shown, marked New and selected, where a search would hide it", async () => {
    function Searched(): React.JSX.Element {
      const latest = React.useRef(GROUPED);
      const [set, setSet] = React.useState(GROUPED);
      return (
        <TokensPanel
          tokens={set}
          currentTokens={() => latest.current}
          onChange={next => {
            latest.current = next;
            setSet(next);
          }}
          search="brand"
          groups={["colours"]}
        />
      );
    }
    render(<Searched />);
    const editor = await openAdd();
    fireEvent.change(within(editor).getByLabelText("Name"), {
      target: { value: "Red" },
    });
    fireEvent.click(within(editor).getByRole("button", { name: "Add color" }));
    // Added where the author is, it is not lost: drawn, its editor open.
    await screen.findByRole("dialog", { name: "Edit Red" });
    const row = document.querySelector('[data-variable-key="color.red"]');
    expect(row?.hasAttribute("data-open")).toBe(true);
    expect(
      row?.closest("li")?.querySelector(".nx-vars__new")?.textContent
    ).toBe("New");
    expect(
      document.querySelector(".nx-colours-foot [role='status']")?.textContent
    ).toBe("Red added to Colors");
  });

  it("says a value that isn't a colour on the Color field, and clears it once changed", async () => {
    const onChange = vi.fn();
    render(<Spied onChange={onChange} />);
    const editor = await openAdd();
    const light = within(editor).getByLabelText("Color");
    fireEvent.change(light, { target: { value: "12px" } });
    fireEvent.blur(light);
    fireEvent.click(within(editor).getByRole("button", { name: "Add color" }));
    expect(onChange).not.toHaveBeenCalled();
    const said = within(editor).getByRole("status");
    expect(said.textContent).not.toBe("");
    expect(
      within(editor).getByLabelText("Name").getAttribute("aria-invalid")
    ).toBeNull();
    expect(
      within(editor).getByLabelText("Color").getAttribute("aria-describedby") ??
        ""
    ).toContain(said.id);
    fireEvent.change(within(editor).getByLabelText("Color"), {
      target: { value: "#ff0000" },
    });
    fireEvent.blur(within(editor).getByLabelText("Color"));
    expect(within(editor).queryByRole("status")).toBeNull();
  });

  it("adds the colour shown, though its field hasn't been left yet", async () => {
    const onChange = vi.fn();
    render(<Spied onChange={onChange} />);
    const editor = await openAdd();
    // Typed, still in the field: drawn as the preview, not yet committed,
    // as a colour picked in the open picker is.
    fireEvent.change(within(editor).getByLabelText("Color"), {
      target: { value: "#ff0000" },
    });
    fireEvent.click(within(editor).getByRole("button", { name: "Add color" }));
    const saved = onChange.mock.calls[0]?.[0] as SiteTokenSet;
    const added = saved.tokens.find(
      token => !GROUPED.tokens.some(each => each.name === token.name)
    );
    expect(added?.values.light).toBe("#ff0000");
  });

  it("measures the colour shown, in its contrast, before it is committed", async () => {
    render(<Spied onChange={vi.fn()} />);
    const editor = await openAdd();
    const badgeNow = () =>
      within(editor).getByRole("button", { name: /^Contrast/ }).textContent;
    // Starting dark: readable as text on the white Background.
    expect(badgeNow()).toContain("AA ✓");
    fireEvent.change(within(editor).getByLabelText("Color"), {
      target: { value: "#9ca3af" },
    });
    // Mid grey: low on the white Background, and the dark Text on it is
    // large text only; the badge follows the colour typed, not committed.
    expect(badgeNow()).not.toContain("AA ✓");
  });

  it('says "AA ✓" for a colour readable in light mode against the default Background and Text, which have dark values', async () => {
    // The site's default Background and Text, light and dark.
    const DEFAULTS = {
      tokens: [
        {
          name: "color.text",
          kind: "color",
          group: "Text and surfaces",
          values: { light: "#111827", dark: "#f9fafb" },
        },
        {
          name: "color.background",
          kind: "color",
          group: "Text and surfaces",
          values: { light: "#ffffff", dark: "#0b0f19" },
        },
      ],
    } as SiteTokenSet;
    render(<Host tokens={DEFAULTS} groups={["colours"]} />);
    const editor = await openAdd();
    fireEvent.change(within(editor).getByLabelText("Color"), {
      target: { value: "#1D4ED8" },
    });
    // The new colour has a light value only, so it is judged in light
    // mode: about 6.7:1 on the white Background.
    expect(
      within(editor).getByRole("button", { name: /^Contrast/ }).textContent
    ).toContain("AA ✓");
  });

  it("labels the form's Color plainly, with no light-mode icon", async () => {
    render(<Spied onChange={vi.fn()} />);
    const editor = await openAdd();
    const label = within(editor).getByText("Color", { selector: "label" });
    expect(label.textContent).toBe("Color");
    expect(label.querySelector("[data-mode-icon]")).toBeNull();
    expect(editor.querySelector("[data-mode-icon]")).toBeNull();
  });

  it("says the group a first colour lands in, though the site has none named", async () => {
    const none = { tokens: [] } as SiteTokenSet;
    function Empty(): React.JSX.Element {
      const latest = React.useRef(none);
      const [set, setSet] = React.useState(none);
      return (
        <TokensPanel
          tokens={set}
          currentTokens={() => latest.current}
          onChange={next => {
            latest.current = next;
            setSet(next);
          }}
          groups={["colours"]}
        />
      );
    }
    render(<Empty />);
    const editor = await openAdd();
    fireEvent.change(within(editor).getByLabelText("Name"), {
      target: { value: "Accent" },
    });
    fireEvent.click(within(editor).getByRole("button", { name: "Add color" }));
    await waitFor(() =>
      expect(
        document.querySelector(".nx-colours-foot [role='status']")?.textContent
      ).toBe("Accent added to Colors")
    );
  });

  it("keeps a refused colour's reason while another field changes", async () => {
    render(<Spied onChange={vi.fn()} />);
    const editor = await openAdd();
    const light = within(editor).getByLabelText("Color");
    fireEvent.change(light, { target: { value: "12px" } });
    fireEvent.blur(light);
    fireEvent.click(within(editor).getByRole("button", { name: "Add color" }));
    fireEvent.change(within(editor).getByLabelText("Name"), {
      target: { value: "Accent" },
    });
    expect(within(editor).getByRole("status").textContent).not.toBe("");
  });

  it("offers no New group while a search is on", () => {
    render(
      <TokensPanel
        tokens={GROUPED}
        currentTokens={() => GROUPED}
        onChange={() => undefined}
        search="brand"
        groups={["colours"]}
      />
    );
    expect(screen.queryByRole("button", { name: "New group" })).toBeNull();
  });

  it("draws a group made with New group on a site with no colours yet", async () => {
    const none = { tokens: [] } as SiteTokenSet;
    render(
      <TokensPanel
        tokens={none}
        currentTokens={() => none}
        onChange={() => undefined}
        groups={["colours"]}
      />
    );
    await addThrough(
      screen.getByRole("button", { name: "New group" }),
      "New group",
      "Add group",
      { Name: "Accents" }
    );
    expect(
      document.querySelector('[data-colour-group="Accents"]')
    ).not.toBeNull();
  });

  it("draws no second Add color where the site has no colours yet", () => {
    const none = { tokens: [] } as SiteTokenSet;
    render(
      <TokensPanel
        tokens={none}
        currentTokens={() => none}
        onChange={() => undefined}
        groups={["colours"]}
      />
    );
    expect(screen.getAllByRole("button", { name: /^Add color/ })).toHaveLength(
      1
    );
  });

  it("returns focus to Add color when the add editor closes without adding", async () => {
    render(<Spied onChange={vi.fn()} />);
    let editor = await openAdd();
    fireEvent.keyDown(editor, { key: "Escape" });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Add color" })
      )
    );
    editor = await openAdd();
    fireEvent.click(within(editor).getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Add color" })
      )
    );
  });

  it("refuses a value the site's stylesheet would refuse, under its field, and adds nothing", async () => {
    const onChange = vi.fn();
    render(<Spied onChange={onChange} />);
    const editor = await openAdd();
    const light = within(editor).getByLabelText("Color");
    fireEvent.change(light, { target: { value: "red;color:blue" } });
    fireEvent.blur(light);
    fireEvent.click(within(editor).getByRole("button", { name: "Add color" }));
    expect(onChange).not.toHaveBeenCalled();
    const said = within(editor).getByRole("status");
    expect(
      within(editor).getByLabelText("Color").getAttribute("aria-describedby") ??
        ""
    ).toContain(said.id);
  });

  it("offers no add at all to a role that may not change Design", () => {
    render(<Spied onChange={vi.fn()} readOnly />);
    expect(screen.queryByRole("button", { name: /^Add color/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "New group" })).toBeNull();
    // The built-in colors switch is still shown, as stored.
    expect(
      screen.getByRole("switch", { name: "Show built-in colors" })
    ).toBeDefined();
  });
});
