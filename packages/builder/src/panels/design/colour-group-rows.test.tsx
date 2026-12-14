// @vitest-environment jsdom

/**
 * The Colours tab's named groups, a folded group's heading with its count
 * and its strip of swatches, the group's ⋯ menu, and moving a colour by its
 * ⋯ menu and by Alt+Up and Alt+Down.
 */
import {
  MAX_TOKEN_LABEL_LENGTH,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { colourGroups } from "./colour-groups";
import { TokensPanel, useVariablesHeader } from "./tokens-panel";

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
    {
      name: "color.brand",
      kind: "color",
      group: "Brand",
      values: { light: "#1d2b6b" },
    },
    {
      name: "color.accent",
      kind: "color",
      group: "Brand",
      values: { light: "#c98a3c" },
    },
    {
      name: "color.text",
      kind: "color",
      group: "Text and surfaces",
      values: { light: "#3b3f46" },
    },
    { name: "color.muted", kind: "color", values: { light: "#6b7280" } },
  ],
};

/** The latest set the panel wrote, by test. */
let saved: SiteTokenSet = SITE;

function Host({
  readOnly = false,
  folding = false,
  startFolded = [],
}: {
  readOnly?: boolean;
  /** Whether the groups fold, as the Design panel's do. */
  folding?: boolean;
  /** The groups folded to begin with, by what their folds are kept under. */
  startFolded?: readonly string[];
}): React.JSX.Element {
  const [set, setSet] = React.useState(SITE);
  const latest = React.useRef(set);
  const [folded, setFolded] = React.useState<ReadonlySet<string>>(
    () => new Set(startFolded)
  );
  const folds = {
    folded,
    onFold: (group: string, fold: boolean) =>
      setFolded(now => {
        const next = new Set(now);
        if (fold) next.add(group);
        else next.delete(group);
        return next;
      }),
  };
  return (
    <TokensPanel
      {...(folding ? { folds } : {})}
      tokens={set}
      currentTokens={() => latest.current}
      readOnly={readOnly}
      groups={["colours"]}
      onChange={next => {
        latest.current = next;
        saved = next;
        setSet(next);
      }}
    />
  );
}

/** The groups as `name: identities`, as the panel lists them. */
const shape = (set: SiteTokenSet) =>
  colourGroups(set).map(
    group => `${group.name}: ${group.identities.join(" ")}`
  );

/** The rows each named group lists, by the name shown. */
function listed(): string[] {
  return [...document.querySelectorAll<HTMLElement>("[data-colour-group]")].map(
    section =>
      `${section.dataset.colourGroup ?? ""}: ${[
        ...section.querySelectorAll(".nx-vars__row .nx-vars__name"),
      ]
        .map(name => name.textContent)
        .join(", ")}`
  );
}

/** Opens a row's ⋯ menu from the keyboard, as Radix menus open in jsdom. */
async function openMenu(row: string): Promise<HTMLElement> {
  fireEvent.keyDown(
    screen.getByRole("button", { name: `More actions for ${row}` }),
    { key: "Enter" }
  );
  return screen.findByRole("menu");
}

describe("the Colours tab's groups", () => {
  it("lists each colour under its named group, in order", () => {
    render(<Host />);
    expect(listed()).toEqual([
      "Brand: Brand, Accent",
      "Text and surfaces: Text, Muted",
    ]);
  });
});

describe("moving a colour", () => {
  it("moves down by its ⋯ menu, across into the next group at its end", async () => {
    render(<Host />);
    fireEvent.click(
      within(await openMenu("Accent")).getByRole("menuitem", {
        name: "Move down",
      })
    );
    expect(shape(saved)).toEqual([
      "Brand: color.brand",
      "Text and surfaces: color.accent color.text color.muted",
    ]);
  });

  it("keeps focus on a colour its ⋯ menu moves into the next group", async () => {
    render(<Host />);
    fireEvent.click(
      within(await openMenu("Accent")).getByRole("menuitem", {
        name: "Move down",
      })
    );
    expect(shape(saved)).toEqual([
      "Brand: color.brand",
      "Text and surfaces: color.accent color.text color.muted",
    ]);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: /^Accent,/ })
      )
    );
  });

  it("moves up by its ⋯ menu, and offers no Move up at the very top", async () => {
    render(<Host />);
    expect(
      within(await openMenu("Brand")).getByRole("menuitem", {
        name: /^Move up/,
      })
    ).toHaveProperty("ariaDisabled", "true");
    cleanup();
    render(<Host />);
    fireEvent.click(
      within(await openMenu("Muted")).getByRole("menuitem", { name: "Move up" })
    );
    expect(shape(saved)).toEqual([
      "Brand: color.brand color.accent",
      "Text and surfaces: color.muted color.text",
    ]);
  });

  it("moves to another group from Move to group…", async () => {
    render(<Host />);
    const menu = await openMenu("Brand");
    fireEvent.keyDown(
      within(menu).getByRole("menuitem", { name: "Move to group…" }),
      {
        key: "ArrowRight",
      }
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Text and surfaces" })
    );
    expect(shape(saved)).toEqual([
      "Brand: color.accent",
      "Text and surfaces: color.text color.muted color.brand",
    ]);
  });

  it("moves with Alt+Up and Alt+Down on its row", () => {
    render(<Host />);
    fireEvent.keyDown(screen.getByRole("button", { name: /^Text,/ }), {
      key: "ArrowUp",
      altKey: true,
    });
    expect(shape(saved)).toEqual([
      "Brand: color.brand color.accent color.text",
      "Text and surfaces: color.muted",
    ]);
  });

  it("keeps focus on a colour Alt+Down moves into the next group, opening it where folded", async () => {
    render(<Host folding />);
    fireEvent.click(
      screen.getByRole("button", { name: /^Text and surfaces, \d+$/ })
    );
    expect(listed()).toEqual(["Brand: Brand, Accent", "Text and surfaces: "]);
    fireEvent.keyDown(screen.getByRole("button", { name: /^Accent,/ }), {
      key: "ArrowDown",
      altKey: true,
    });
    expect(shape(saved)).toEqual([
      "Brand: color.brand",
      "Text and surfaces: color.accent color.text color.muted",
    ]);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: /^Accent,/ })
      )
    );
    // And the next press still moves it.
    fireEvent.keyDown(screen.getByRole("button", { name: /^Accent,/ }), {
      key: "ArrowDown",
      altKey: true,
    });
    expect(shape(saved)).toEqual([
      "Brand: color.brand",
      "Text and surfaces: color.text color.accent color.muted",
    ]);
  });

  it("offers no moves where the colours are read-only", () => {
    render(<Host readOnly />);
    expect(
      screen.queryByRole("button", { name: /^More actions for Brand/ })
    ).toBeNull();
  });
});

/** Opens a named group's ⋯ menu. */
async function openGroupMenu(group: string): Promise<HTMLElement> {
  fireEvent.keyDown(
    screen.getByRole("button", { name: `More actions for group ${group}` }),
    { key: "Enter" }
  );
  return screen.findByRole("menu");
}

/** A drag's data, as jsdom has none of its own. */
const dataTransfer = () => {
  const data = new Map<string, string>();
  return {
    setData: (type: string, value: string) => void data.set(type, value),
    getData: (type: string) => data.get(type) ?? "",
    effectAllowed: "move",
    dropEffect: "move",
  };
};

describe("a folded group's heading", () => {
  it("shows its name, its count and a strip of its swatches; an open one shows no strip", () => {
    render(<Host folding startFolded={["colour-group:Text and surfaces"]} />);
    const folded = document.querySelector<HTMLElement>(
      '[data-colour-group="Text and surfaces"]'
    );
    const head = folded?.querySelector(".nx-vars__group-head");
    expect(
      within(head as HTMLElement)
        .getByRole("button", {
          name: "Text and surfaces, 2",
        })
        .getAttribute("aria-expanded")
    ).toBe("false");
    const strip = head?.querySelector(".nx-vars__group-strip");
    expect(strip?.getAttribute("aria-hidden")).toBe("true");
    expect(
      [
        ...(strip?.querySelectorAll<HTMLElement>(
          ".nx-vars__group-strip-swatch"
        ) ?? []),
      ].map(swatch => swatch.style.getPropertyValue("--nx-swatch"))
    ).toEqual(["#3b3f46", "#6b7280"]);
    // Its rows are not drawn while it is folded.
    expect(folded?.querySelector(".nx-vars__row")).toBeNull();
    // The open group lists its rows, with no strip.
    const open = document.querySelector('[data-colour-group="Brand"]');
    expect(open?.querySelector(".nx-vars__group-strip")).toBeNull();
    expect(open?.querySelectorAll(".nx-vars__row")).toHaveLength(2);
  });

  it("is marked with what its fold is kept under, for the panel finding its first group", () => {
    render(<Host folding />);
    expect(
      [...document.querySelectorAll<HTMLElement>("[data-colour-group]")].map(
        section => section.dataset.fold
      )
    ).toEqual(["colour-group:Brand", "colour-group:Text and surfaces"]);
  });
});

describe("a group's fold, kept by its name", () => {
  /**
   * The panel under a host that keeps the open groups, as the Design panel
   * does after a first visit: a group it has never opened reads as folded.
   */
  function OpenListHost(): React.JSX.Element {
    const [set, setSet] = React.useState(SITE);
    const latest = React.useRef(set);
    const [open, setOpen] = React.useState<ReadonlySet<string>>(
      () => new Set(["colour-group:Brand"])
    );
    return (
      <TokensPanel
        folds={{
          folded: { has: group => !open.has(group) },
          onFold: (group, fold) =>
            setOpen(now => {
              const next = new Set(now);
              if (fold) next.delete(group);
              else next.add(group);
              return next;
            }),
        }}
        tokens={set}
        currentTokens={() => latest.current}
        groups={["colours"]}
        onChange={next => {
          latest.current = next;
          saved = next;
          setSet(next);
        }}
      />
    );
  }
  const expanded = (name: string) =>
    screen
      .getByRole("button", { name: new RegExp(`^${name}, \\d+$`) })
      .getAttribute("aria-expanded");

  it("stays open when an open group is renamed", async () => {
    render(<OpenListHost />);
    fireEvent.click(
      within(await openGroupMenu("Brand")).getByRole("menuitem", {
        name: "Rename group",
      })
    );
    const field = await screen.findByRole("textbox", { name: "Group name" });
    fireEvent.change(field, { target: { value: "Accents" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(expanded("Accents")).toBe("true");
    // A folded one stays folded under its new name.
    fireEvent.click(
      within(await openGroupMenu("Text and surfaces")).getByRole("menuitem", {
        name: "Rename group",
      })
    );
    const other = await screen.findByRole("textbox", { name: "Group name" });
    fireEvent.change(other, { target: { value: "Neutrals" } });
    fireEvent.keyDown(other, { key: "Enter" });
    expect(expanded("Neutrals")).toBe("false");
  });

  it("starts the foot's Add color on the first open group once the group last added to is renamed while folded", async () => {
    render(<OpenListHost />);
    // A third group, so the first open one isn't simply the first.
    fireEvent.click(screen.getByRole("button", { name: "New group" }));
    const made = await screen.findByRole("textbox", { name: "Group name" });
    fireEvent.change(made, { target: { value: "Accents" } });
    fireEvent.keyDown(made, { key: "Enter" });
    fireEvent.click(
      screen.getByRole("button", { name: /^Text and surfaces, \d+$/ })
    );
    // Added to last: the group the foot would start on.
    fireEvent.click(
      screen.getByRole("button", { name: "Add color to Accents" })
    );
    const added = await screen.findByRole("dialog", {
      name: "Edit New colour",
    });
    fireEvent.keyDown(added, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /^Accents, \d+$/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Brand, \d+$/ }));
    // Renamed while folded: nothing reopens it under its new name.
    fireEvent.click(
      within(await openGroupMenu("Accents")).getByRole("menuitem", {
        name: "Rename group",
      })
    );
    const field = await screen.findByRole("textbox", { name: "Group name" });
    fireEvent.change(field, { target: { value: "Highlights" } });
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Add color" }));
    const editor = await screen.findByRole("dialog", { name: "Add a color" });
    // Not the old name's fallback, the first group, but the open one.
    expect(
      within(editor).getByRole("combobox", { name: /^Group, / }).textContent
    ).toBe("Text and surfaces");
  });

  it("starts the foot's Add color on the group last opened, and opens it, folded, for the new colour", async () => {
    render(<OpenListHost />);
    // Opened, then folded again: still the group last opened.
    fireEvent.click(
      screen.getByRole("button", { name: /^Text and surfaces, \d+$/ })
    );
    fireEvent.click(
      screen.getByRole("button", { name: /^Text and surfaces, \d+$/ })
    );
    expect(expanded("Text and surfaces")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Add color" }));
    const editor = await screen.findByRole("dialog", { name: "Add a color" });
    expect(
      within(editor).getByRole("combobox", { name: /^Group, / }).textContent
    ).toBe("Text and surfaces");
    fireEvent.click(within(editor).getByRole("button", { name: "Add color" }));
    // Read by its element: focus moved to the new row.
    await waitFor(() =>
      expect(
        document
          .querySelector(
            '[data-colour-group="Text and surfaces"] .nx-vars__group-toggle'
          )
          ?.getAttribute("aria-expanded")
      ).toBe("true")
    );
    expect(
      colourGroups(saved).find(group => group.name === "Text and surfaces")
        ?.identities.length
    ).toBe(3);
  });

  it("starts Paste colors on the group last opened, and opens it, folded, for the colours pasted", async () => {
    render(<OpenListHost />);
    // Opened, then folded again: still the group last opened.
    fireEvent.click(
      screen.getByRole("button", { name: /^Text and surfaces, \d+$/ })
    );
    fireEvent.click(
      screen.getByRole("button", { name: /^Text and surfaces, \d+$/ })
    );
    expect(expanded("Text and surfaces")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Paste colors…" }));
    const box = await screen.findByRole("dialog", { name: "Paste colors" });
    expect(
      within(box).getByRole("combobox", { name: "Put new colors in:" })
        .textContent
    ).toBe("Text and surfaces");
    fireEvent.change(within(box).getByLabelText("One color per line"), {
      target: { value: "Mist #e5e7eb\nFog #d1d5db" },
    });
    fireEvent.click(within(box).getByRole("button", { name: "Add 2 colors" }));
    await waitFor(() => expect(expanded("Text and surfaces")).toBe("true"));
    const group = colourGroups(saved).find(
      each => each.name === "Text and surfaces"
    );
    expect(
      group?.identities
        .slice(-2)
        .map(
          identity => saved.tokens.find(token => token.name === identity)?.label
        )
    ).toEqual(["Mist", "Fog"]);
  });

  /**
   * The header held above the tab, as the Design panel holds it, with a
   * way to leave the Colours tab and come back to it.
   */
  function HeaderHost(): React.JSX.Element {
    const [set, setSet] = React.useState(SITE);
    const latest = React.useRef(set);
    const [shown, setShown] = React.useState(true);
    const [open, setOpen] = React.useState<ReadonlySet<string>>(
      () => new Set(["colour-group:Brand"])
    );
    const onChange = (next: SiteTokenSet): void => {
      latest.current = next;
      saved = next;
      setSet(next);
    };
    const header = useVariablesHeader({
      onChange,
      currentTokens: () => latest.current,
      readOnly: false,
    });
    return (
      <>
        {header.controls}
        <button type="button" onClick={() => setShown(now => !now)}>
          Switch tab
        </button>
        {shown ? (
          <TokensPanel
            header={header}
            folds={{
              folded: { has: group => !open.has(group) },
              onFold: (group, fold) =>
                setOpen(now => {
                  const next = new Set(now);
                  if (fold) next.delete(group);
                  else next.add(group);
                  return next;
                }),
            }}
            tokens={set}
            currentTokens={() => latest.current}
            groups={["colours"]}
            onChange={onChange}
          />
        ) : null}
      </>
    );
  }

  it("opens a pasted group once: folded again, it stays folded when the tab is drawn anew", async () => {
    render(<HeaderHost />);
    fireEvent.click(screen.getByRole("button", { name: "Paste colors…" }));
    const box = await screen.findByRole("dialog", { name: "Paste colors" });
    fireEvent.pointerDown(
      within(box).getByRole("combobox", { name: "Put new colors in:" }),
      { button: 0, ctrlKey: false, pointerType: "mouse" }
    );
    fireEvent.click(
      await screen.findByRole("option", { name: "Text and surfaces" })
    );
    fireEvent.change(within(box).getByLabelText("One color per line"), {
      target: { value: "Mist #e5e7eb" },
    });
    fireEvent.click(within(box).getByRole("button", { name: "Add 1 color" }));
    await waitFor(() => expect(expanded("Text and surfaces")).toBe("true"));
    fireEvent.click(
      screen.getByRole("button", { name: /^Text and surfaces, \d+$/ })
    );
    expect(expanded("Text and surfaces")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Switch tab" }));
    fireEvent.click(screen.getByRole("button", { name: "Switch tab" }));
    await screen.findByRole("button", { name: /^Text and surfaces, \d+$/ });
    expect(expanded("Text and surfaces")).toBe("false");
  });

  it("opens a group just made with + New group", async () => {
    render(<OpenListHost />);
    fireEvent.click(screen.getByRole("button", { name: "New group" }));
    const field = await screen.findByRole("textbox", { name: "Group name" });
    fireEvent.change(field, { target: { value: "Accents" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(expanded("Accents")).toBe("true");
  });
});

describe("how a group's ⋯ menu is drawn", () => {
  it("gives each item an icon and ends with Remove group in the danger color, after a line", async () => {
    render(<Host />);
    const menu = await openGroupMenu("Brand");
    const drawn = [...menu.children].map(child =>
      child.getAttribute("role") === "separator" ? "—" : child.textContent
    );
    expect(drawn).toEqual(["Rename group", "—", "Remove group"]);
    const entries = within(menu).getAllByRole("menuitem");
    for (const entry of entries) {
      expect(entry.querySelector("svg.nx-vars__menu-icon")).not.toBeNull();
    }
    expect(entries.at(-1)?.hasAttribute("data-danger")).toBe(true);
  });

  it("grays Remove group on the only group, saying why", async () => {
    render(<Host />);
    fireEvent.click(
      within(await openGroupMenu("Text and surfaces")).getByRole("menuitem", {
        name: "Remove group",
      })
    );
    const remove = within(await openGroupMenu("Brand")).getByRole("menuitem", {
      name: /^Remove group/,
    });
    expect(remove.getAttribute("aria-disabled")).toBe("true");
    expect(remove.textContent).toBe(
      "Remove group. The only group can't be removed"
    );
  });
});

describe("a group's ⋯ menu", () => {
  it("renames a group in place", async () => {
    render(<Host />);
    fireEvent.click(
      within(await openGroupMenu("Brand")).getByRole("menuitem", {
        name: "Rename group",
      })
    );
    const field = await screen.findByRole("textbox", { name: "Group name" });
    fireEvent.change(field, { target: { value: "Accents" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(shape(saved)).toEqual([
      "Accents: color.brand color.accent",
      "Text and surfaces: color.text color.muted",
    ]);
  });

  it("hands focus back to the group's ⋯ once Enter or Escape ends the rename", async () => {
    render(<Host />);
    fireEvent.click(
      within(await openGroupMenu("Brand")).getByRole("menuitem", {
        name: "Rename group",
      })
    );
    const field = await screen.findByRole("textbox", { name: "Group name" });
    fireEvent.change(field, { target: { value: "Accents" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "More actions for group Accents" })
      )
    );
    fireEvent.click(
      within(await openGroupMenu("Accents")).getByRole("menuitem", {
        name: "Rename group",
      })
    );
    fireEvent.keyDown(
      await screen.findByRole("textbox", { name: "Group name" }),
      { key: "Escape" }
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "More actions for group Accents" })
      )
    );
  });

  it("commits nothing on the Enter that confirms an input method's text", async () => {
    saved = SITE;
    render(<Host />);
    fireEvent.click(
      within(await openGroupMenu("Brand")).getByRole("menuitem", {
        name: "Rename group",
      })
    );
    const field = await screen.findByRole("textbox", { name: "Group name" });
    fireEvent.change(field, { target: { value: "ブラ" } });
    fireEvent.keyDown(field, { key: "Enter", isComposing: true });
    expect(saved).toBe(SITE);
    expect(screen.getByRole("textbox", { name: "Group name" })).toBe(field);
  });

  it("removes a group, its colours joining the group above", async () => {
    render(<Host />);
    fireEvent.click(
      within(await openGroupMenu("Text and surfaces")).getByRole("menuitem", {
        name: "Remove group",
      })
    );
    expect(shape(saved)).toEqual([
      "Brand: color.brand color.accent color.text color.muted",
    ]);
  });
});

describe("+ New group", () => {
  it("adds a group to name, which a colour then moves into", async () => {
    render(<Host />);
    fireEvent.click(screen.getByRole("button", { name: "New group" }));
    const field = await screen.findByRole("textbox", { name: "Group name" });
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: "Accents" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(listed()).toEqual([
      "Brand: Brand, Accent",
      "Text and surfaces: Text, Muted",
      "Accents: ",
    ]);
    const menu = await openMenu("Accent");
    fireEvent.keyDown(
      within(menu).getByRole("menuitem", { name: "Move to group…" }),
      { key: "ArrowRight" }
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Accents" }));
    expect(shape(saved)).toEqual([
      "Brand: color.brand",
      "Text and surfaces: color.text color.muted",
      "Accents: color.accent",
    ]);
  });
});

describe("a new group left without a name", () => {
  const BEFORE = ["Brand: Brand, Accent", "Text and surfaces: Text, Muted"];

  async function newGroupField(): Promise<HTMLElement> {
    fireEvent.click(screen.getByRole("button", { name: "New group" }));
    return screen.findByRole("textbox", { name: "Group name" });
  }

  it("goes on Escape, the list as it was, and focus back on New group", async () => {
    render(<Host />);
    fireEvent.keyDown(await newGroupField(), { key: "Escape" });
    expect(listed()).toEqual(BEFORE);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "New group" })
      )
    );
  });

  it("goes on leaving the field untouched, or emptied", async () => {
    render(<Host />);
    fireEvent.blur(await newGroupField());
    expect(listed()).toEqual(BEFORE);
    const emptied = await newGroupField();
    fireEvent.change(emptied, { target: { value: "  " } });
    fireEvent.blur(emptied);
    expect(listed()).toEqual(BEFORE);
  });

  it("stays once named, by Enter or by leaving the field", async () => {
    render(<Host />);
    const first = await newGroupField();
    fireEvent.change(first, { target: { value: "Accents" } });
    fireEvent.blur(first);
    const second = await newGroupField();
    fireEvent.change(second, { target: { value: "Highlights" } });
    fireEvent.keyDown(second, { key: "Enter" });
    expect(listed()).toEqual([...BEFORE, "Accents: ", "Highlights: "]);
  });

  it("stays where Enter keeps the name it came with", async () => {
    render(<Host />);
    fireEvent.keyDown(await newGroupField(), { key: "Enter" });
    expect(listed()).toEqual([...BEFORE, "New group: "]);
  });

  it("is not a group already named: Escape on its rename keeps it", async () => {
    render(<Host />);
    const field = await newGroupField();
    fireEvent.change(field, { target: { value: "Accents" } });
    fireEvent.keyDown(field, { key: "Enter" });
    for (const group of ["Accents", "Brand"]) {
      fireEvent.click(
        within(await openGroupMenu(group)).getByRole("menuitem", {
          name: "Rename group",
        })
      );
      fireEvent.keyDown(
        await screen.findByRole("textbox", { name: "Group name" }),
        { key: "Escape" }
      );
      await waitFor(() =>
        expect(document.activeElement).toBe(
          screen.getByRole("button", {
            name: `More actions for group ${group}`,
          })
        )
      );
    }
    expect(listed()).toEqual([...BEFORE, "Accents: "]);
  });
});

describe("a group's name", () => {
  it("is no longer than a stored label, and a longer one keeps the old name", async () => {
    saved = SITE;
    render(<Host />);
    fireEvent.click(
      within(await openGroupMenu("Brand")).getByRole("menuitem", {
        name: "Rename group",
      })
    );
    const field = await screen.findByRole<HTMLInputElement>("textbox", {
      name: "Group name",
    });
    expect(field.maxLength).toBe(MAX_TOKEN_LABEL_LENGTH);
    fireEvent.change(field, {
      target: { value: "A".repeat(MAX_TOKEN_LABEL_LENGTH + 1) },
    });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(saved).toBe(SITE);
    expect(listed()[0]).toBe("Brand: Brand, Accent");
  });

  it("keeps a new group's draft name where the one typed could not be stored", async () => {
    render(<Host />);
    fireEvent.click(screen.getByRole("button", { name: "New group" }));
    const field = await screen.findByRole("textbox", { name: "Group name" });
    fireEvent.change(field, {
      // A tab: a control character, which a label refuses and a field keeps.
      target: { value: "Tab\there" },
    });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(listed()).toEqual([
      "Brand: Brand, Accent",
      "Text and surfaces: Text, Muted",
      "New group: ",
    ]);
  });
});

describe("a new group's Add color", () => {
  it("adds the colour to that group", async () => {
    render(<Host />);
    fireEvent.click(screen.getByRole("button", { name: "New group" }));
    const field = await screen.findByRole("textbox", { name: "Group name" });
    fireEvent.change(field, { target: { value: "Accents" } });
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.click(
      screen.getByRole("button", { name: "Add color to Accents" })
    );
    await screen.findByRole("dialog", { name: "Edit New colour" });
    expect(listed()).toEqual([
      "Brand: Brand, Accent",
      "Text and surfaces: Text, Muted",
      "Accents: New colour",
    ]);
  });
});

describe("a new group a colour has moved into", () => {
  it("does not come back empty once renamed or removed", async () => {
    render(<Host />);
    fireEvent.click(screen.getByRole("button", { name: "New group" }));
    const field = await screen.findByRole("textbox", { name: "Group name" });
    fireEvent.change(field, { target: { value: "Accents" } });
    fireEvent.keyDown(field, { key: "Enter" });
    const menu = await openMenu("Accent");
    fireEvent.keyDown(
      within(menu).getByRole("menuitem", { name: "Move to group…" }),
      { key: "ArrowRight" }
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Accents" }));
    fireEvent.click(
      within(await openGroupMenu("Accents")).getByRole("menuitem", {
        name: "Rename group",
      })
    );
    const rename = await screen.findByRole("textbox", { name: "Group name" });
    fireEvent.change(rename, { target: { value: "Highlights" } });
    fireEvent.keyDown(rename, { key: "Enter" });
    expect(listed()).toEqual([
      "Brand: Brand",
      "Text and surfaces: Text, Muted",
      "Highlights: Accent",
    ]);
    fireEvent.click(
      within(await openGroupMenu("Highlights")).getByRole("menuitem", {
        name: "Remove group",
      })
    );
    expect(listed()).toEqual([
      "Brand: Brand",
      "Text and surfaces: Text, Muted, Accent",
    ]);
  });
});

describe("dragging a colour", () => {
  const item = (name: string): HTMLElement => {
    const row = screen.getByRole("button", { name: new RegExp(`^${name},`) });
    const li = row.closest("li");
    if (li === null) throw new Error(`no row for ${name}`);
    return li;
  };

  it("drops before the row it is dropped on", () => {
    render(<Host />);
    const drag = dataTransfer();
    fireEvent.dragStart(item("Muted"), { dataTransfer: drag });
    fireEvent.dragOver(item("Accent"), { dataTransfer: drag });
    fireEvent.drop(item("Accent"), { dataTransfer: drag });
    expect(shape(saved)).toEqual([
      "Brand: color.brand color.muted color.accent",
      "Text and surfaces: color.text",
    ]);
  });

  it("drops at the end of a group dropped on its heading", () => {
    render(<Host />);
    const drag = dataTransfer();
    const heading = document.querySelector<HTMLElement>(
      '[data-colour-group="Text and surfaces"] .nx-vars__group-head'
    );
    if (heading === null) throw new Error("no heading");
    fireEvent.dragStart(item("Brand"), { dataTransfer: drag });
    fireEvent.dragOver(heading, { dataTransfer: drag });
    fireEvent.drop(heading, { dataTransfer: drag });
    expect(shape(saved)).toEqual([
      "Brand: color.accent",
      "Text and surfaces: color.text color.muted color.brand",
    ]);
  });
});
