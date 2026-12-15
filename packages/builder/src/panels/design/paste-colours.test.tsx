// @vitest-environment jsdom

/**
 * The Paste colors box: each line read back with its swatch, its name, its
 * value and what will happen ("New", "Updates <name>", "Can't read this
 * line" with the reason); names edited in the list; "Put new colors in:"
 * starting on the group last opened, with "New group…"; and "Add N colors",
 * counting only the lines it can add, writing them as one change, with a
 * toast whose Undo takes that change back.
 */
import type { SiteTokenSet } from "@nextlyhq/blocks-engine";
import { toast } from "@nextlyhq/ui";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { heightClass, variantOf } from "../../shared/button-pair.fixture";

import { colourGroups } from "./colour-groups";
import { usePasteColours } from "./paste-colours";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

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

const KIT: SiteTokenSet = {
  tokens: [
    {
      name: "color.brand",
      label: "Brand",
      kind: "color",
      group: "Brand",
      values: { light: "#1d4ed8" },
    },
    {
      name: "color.yellow-50",
      label: "Yellow 50",
      kind: "color",
      group: "Yellow",
      values: { light: "#fffbe0" },
    },
  ],
};

/** A host as the header holds it: a button opening the box, and the box. */
function Host({
  tokens = KIT,
  onChange = () => undefined,
  lastGroup,
  unread = false,
}: {
  tokens?: SiteTokenSet;
  /** The site's variables not read yet, or their read failed. */
  unread?: boolean;
  onChange?: (tokens: SiteTokenSet) => void;
  lastGroup?: string;
}): React.JSX.Element {
  const [set, setSet] = React.useState(tokens);
  const latest = React.useRef(set);
  latest.current = set;
  const write = (next: SiteTokenSet): void => {
    setSet(next);
    onChange(next);
  };
  const paste = usePasteColours({
    currentTokens: () => (unread ? undefined : latest.current),
    onChange: write,
    readOnly: false,
  });
  const { noteGroup } = paste.shared;
  React.useEffect(() => {
    if (lastGroup !== undefined) noteGroup(lastGroup);
  }, [lastGroup, noteGroup]);
  const opener = React.useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={opener}
        type="button"
        onClick={() => paste.shared.openPaste?.(opener.current)}
      >
        Open paste
      </button>
      {/* An edit made elsewhere after a paste: Brand's light value. */}
      <button
        type="button"
        onClick={() =>
          write({
            ...latest.current,
            tokens: latest.current.tokens.map(token =>
              token.name === "color.brand"
                ? { ...token, values: { light: "#ff0000" } }
                : token
            ),
          })
        }
      >
        Edit Brand
      </button>
      <p data-testid="last">{paste.shared.lastGroup ?? ""}</p>
      {paste.box}
    </>
  );
}

async function openBox(): Promise<HTMLElement> {
  fireEvent.click(screen.getByRole("button", { name: "Open paste" }));
  return screen.findByRole("dialog", { name: "Paste colors" });
}

function type(box: HTMLElement, text: string): void {
  fireEvent.change(within(box).getByLabelText("One color per line"), {
    target: { value: text },
  });
}

/** Each line in the list: its name (or the line), value and status. */
function lines(box: HTMLElement): string[][] {
  return within(box)
    .getAllByRole("listitem")
    .map(item => {
      const name = item.querySelector("input")?.value;
      const status = item.querySelector(".nx-paste__status")?.textContent;
      const why = item.querySelector(".nx-paste__why")?.textContent;
      const value = item.querySelector(".nx-paste__value")?.textContent;
      return [
        name ?? item.querySelector(".nx-paste__raw")?.textContent ?? "",
        value ?? "",
        status ?? "",
        why ?? "",
      ];
    });
}

async function pick(box: HTMLElement, option: string): Promise<void> {
  fireEvent.pointerDown(
    within(box).getByRole("combobox", { name: "Put new colors in:" }),
    { button: 0, ctrlKey: false, pointerType: "mouse" }
  );
  fireEvent.click(await screen.findByRole("option", { name: option }));
}

describe("Paste colors", () => {
  it("lists each line read: New, Updates <name>, and Can't read this line with why", async () => {
    render(<Host />);
    const box = await openBox();
    type(box, "Sun 50 #FFFBE0\n\nyellow 50: #ffffff\n#FC0\nnonsense here");
    expect(within(box).getByText("4 lines read")).toBeDefined();
    expect(lines(box)).toEqual([
      ["Sun 50", "#fffbe0", "New", ""],
      ["yellow 50", "#ffffff", "Updates Yellow 50", ""],
      ["Color 1", "#ffcc00", "New", ""],
      [
        "nonsense here",
        "",
        "Can't read this line",
        "No color value on this line.",
      ],
    ]);
    // A swatch of each colour read; none for the line it can't read.
    const swatches = [
      ...box.querySelectorAll<HTMLElement>(".nx-paste__swatch"),
    ];
    expect(
      swatches.map(swatch => swatch.style.getPropertyValue("--nx-swatch"))
    ).toEqual(["#fffbe0", "#ffffff", "#ffcc00", ""]);
    expect(within(box).getByText("2 new · 1 update · 1 skipped")).toBeDefined();
    // Only the lines it can add are counted.
    expect(
      within(box).getByRole("button", { name: "Add 3 colors" })
    ).toBeDefined();
  });

  it("uses a name edited in the list", async () => {
    const onChange = vi.fn();
    render(<Host onChange={onChange} />);
    const box = await openBox();
    type(box, "#FFC800");
    fireEvent.change(
      within(box).getByRole("textbox", { name: "Name for #ffc800" }),
      {
        target: { value: "Yellow 400" },
      }
    );
    expect(lines(box)[0]?.[0]).toBe("Yellow 400");
    fireEvent.click(within(box).getByRole("button", { name: "Add 1 color" }));
    const stored = onChange.mock.calls[0]?.[0] as SiteTokenSet;
    expect(stored.tokens.at(-1)).toMatchObject({
      label: "Yellow 400",
      values: { light: "#ffc800" },
    });
  });

  it("names a colour after one the kit has: it says Updates it", async () => {
    render(<Host />);
    const box = await openBox();
    type(box, "#000000");
    fireEvent.change(
      within(box).getByRole("textbox", { name: "Name for #000000" }),
      {
        target: { value: "Brand" },
      }
    );
    expect(lines(box)[0]?.[2]).toBe("Updates Brand");
  });

  it("starts Put new colors in: on the group last opened, offering the kit's groups and New group…", async () => {
    render(<Host lastGroup="Yellow" />);
    const box = await openBox();
    const menu = within(box).getByRole("combobox", {
      name: "Put new colors in:",
    });
    expect(menu.textContent).toBe("Yellow");
    fireEvent.pointerDown(menu, {
      button: 0,
      ctrlKey: false,
      pointerType: "mouse",
    });
    const options = await screen.findAllByRole("option");
    expect(options.map(option => option.textContent)).toEqual([
      "Brand",
      "Yellow",
      "New group…",
    ]);
  });

  it("adds them in one change, in the pasted order, into a new group once it is named", async () => {
    const onChange = vi.fn();
    render(<Host onChange={onChange} />);
    const box = await openBox();
    type(box, "A #000001\nbad\nB #000002\nC #000003");
    await pick(box, "New group…");
    const add = within(box).getByRole("button", { name: "Add 3 colors" });
    // A new group waits for its name.
    expect(add).toHaveProperty("disabled", true);
    fireEvent.change(within(box).getByRole("textbox", { name: "Group name" }), {
      target: { value: "Fresh" },
    });
    expect(add).toHaveProperty("disabled", false);
    fireEvent.click(add);
    expect(onChange).toHaveBeenCalledTimes(1);
    const stored = onChange.mock.calls[0]?.[0] as SiteTokenSet;
    const fresh = colourGroups(stored).find(group => group.name === "Fresh");
    expect(
      fresh?.identities.map(
        identity => stored.tokens.find(token => token.name === identity)?.label
      )
    ).toEqual(["A", "B", "C"]);
    // The box closes, and the group is now the one last added to.
    expect(screen.queryByRole("dialog", { name: "Paste colors" })).toBeNull();
    expect(screen.getByTestId("last").textContent).toBe("Fresh");
  });

  it("has nothing to add for lines it can't read: Add colors, disabled", async () => {
    render(<Host />);
    const box = await openBox();
    type(box, "nothing here");
    expect(
      within(box).getByRole("button", { name: "Add colors" })
    ).toHaveProperty("disabled", true);
    expect(within(box).queryByRole("button", { name: /Add 0/ })).toBeNull();
  });

  it("with nothing pasted, reads Add colors, disabled, beside a Cancel of its height and the outline style", async () => {
    render(<Host />);
    const box = await openBox();
    const add = within(box).getByRole("button", { name: "Add colors" });
    expect(add).toHaveProperty("disabled", true);
    const cancel = within(box).getByRole("button", { name: "Cancel" });
    expect(variantOf(cancel)).toBe("outline");
    expect(variantOf(add)).toBe("default");
    expect(heightClass(add)).not.toBe("");
    expect(heightClass(cancel)).toBe(heightClass(add));
    // Once there is something to add, it counts it.
    type(box, "A #000001");
    expect(
      within(box).getByRole("button", { name: "Add 1 color" })
    ).toHaveProperty("disabled", false);
  });

  it("closes on Cancel, adding nothing", async () => {
    const onChange = vi.fn();
    render(<Host onChange={onChange} />);
    const box = await openBox();
    type(box, "A #000001");
    fireEvent.click(within(box).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Paste colors" })).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("says what it did in a toast whose Undo takes the paste back on the variables as they are", async () => {
    const said = vi.spyOn(toast, "success");
    const onChange = vi.fn();
    render(<Host onChange={onChange} />);
    const box = await openBox();
    type(box, "New one #123456\nYellow 50 #000000");
    fireEvent.click(within(box).getByRole("button", { name: "Add 2 colors" }));
    expect(said).toHaveBeenCalledTimes(1);
    const [words, options] = said.mock.calls[0] ?? [];
    expect(words).toBe("Added 1 color and updated 1.");
    const action = (
      options as { action: { label: string; onClick: () => void } }
    ).action;
    expect(action.label).toBe("Undo");
    // Brand is changed after the paste: Undo keeps that change.
    fireEvent.click(screen.getByRole("button", { name: "Edit Brand" }));
    action.onClick();
    expect(onChange).toHaveBeenCalledTimes(3);
    const undone = onChange.mock.calls[2]?.[0] as SiteTokenSet;
    expect(undone.tokens.map(token => token.name)).toEqual([
      "color.brand",
      "color.yellow-50",
    ]);
    expect(undone.tokens[0]?.values.light).toBe("#ff0000");
    expect(undone.tokens[1]).toEqual(KIT.tokens[1]);
  });

  it("adds nothing before the site's variables are read, and says so", async () => {
    const onChange = vi.fn();
    render(<Host unread onChange={onChange} />);
    const box = await openBox();
    type(box, "A #000001");
    // With no groups read, it starts on New group…: named, it could add.
    fireEvent.change(within(box).getByRole("textbox", { name: "Group name" }), {
      target: { value: "Fresh" },
    });
    expect(
      within(box).getByText(
        "This site's variables are not loaded, so nothing can be added."
      )
    ).toBeDefined();
    const add = within(box).getByRole("button", { name: "Add 1 color" });
    expect(add).toHaveProperty("disabled", true);
    fireEvent.click(add);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("keeps names typed in the list while their lines read the same", async () => {
    render(<Host />);
    const box = await openBox();
    type(box, "#111111\n#222222");
    fireEvent.change(
      within(box).getByRole("textbox", { name: "Name for #111111" }),
      { target: { value: "Ink" } }
    );
    // Another line fixed: the typed name stays.
    type(box, "#111111\n#333333");
    expect(lines(box).map(line => line[0])).toEqual(["Ink", "Color 1"]);
    // Its own line changed: the name goes back to the line's.
    type(box, "#121212\n#333333");
    expect(lines(box).map(line => line[0])).toEqual(["Color 1", "Color 2"]);
  });

  it("asks a new group for a name the site can store", async () => {
    render(<Host />);
    const box = await openBox();
    type(box, "A #000001");
    await pick(box, "New group…");
    const add = within(box).getByRole("button", { name: "Add 1 color" });
    fireEvent.change(within(box).getByRole("textbox", { name: "Group name" }), {
      target: { value: "x".repeat(200) },
    });
    expect(add).toHaveProperty("disabled", true);
    fireEvent.change(within(box).getByRole("textbox", { name: "Group name" }), {
      target: { value: "Accents" },
    });
    expect(add).toHaveProperty("disabled", false);
  });

  it("updates without a group: a paste of updates alone needs no new group's name", async () => {
    render(<Host />);
    const box = await openBox();
    type(box, "Brand #000000");
    await pick(box, "New group…");
    expect(
      within(box).getByRole("button", { name: "Add 1 color" })
    ).toHaveProperty("disabled", false);
  });
});
