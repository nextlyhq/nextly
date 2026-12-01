// @vitest-environment jsdom

/**
 * Moving a type size, a spacing, a radius or a shadow in Design, as a colour
 * moves: "Move up" and "Move down" in its ⋯ menu, Alt+Up and Alt+Down on its
 * row, and dragging it onto another row or its list's heading. Every move
 * writes only the site's stored order, and a role that may not change the
 * design is offered none.
 */
import type { SiteToken, SiteTokenSet } from "@nextlyhq/blocks-engine";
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

import { TokensPanel } from "./tokens-panel";
import { DESIGN_TAB_GROUPS, variableGroups } from "./tokens-studio";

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

const dim = (name: string, light: string, label: string): SiteToken => ({
  name,
  label,
  kind: "dimension",
  values: { light },
});

const SITE: SiteTokenSet = {
  tokens: [
    { name: "color.brand", kind: "color", values: { light: "#123456" } },
    dim("radius.small", "4px", "Small"),
    dim("radius.medium", "8px", "Medium"),
    dim("radius.large", "16px", "Large"),
    {
      name: "shadow.soft",
      label: "Soft",
      kind: "shadow",
      values: { light: "0 1px 2px rgb(0 0 0 / 0.1)" },
    },
    {
      name: "shadow.deep",
      label: "Deep",
      kind: "shadow",
      values: { light: "0 8px 24px rgb(0 0 0 / 0.2)" },
    },
    dim("font-size.body", "16px", "Body"),
    dim("font-size.h1", "40px", "Heading 1"),
  ],
  order: ["color.brand"],
};

/** The latest set the panel wrote. */
let saved: SiteTokenSet = SITE;

/** What the panel told its host, in order: each change and each settle. */
let told: string[] = [];

function Host({
  readOnly = false,
  tab = "spacing",
}: {
  readOnly?: boolean;
  tab?: "spacing" | "type";
}): React.JSX.Element {
  const [set, setSet] = React.useState(SITE);
  const latest = React.useRef(set);
  return (
    <TokensPanel
      tokens={set}
      currentTokens={() => latest.current}
      readOnly={readOnly}
      groups={DESIGN_TAB_GROUPS[tab]}
      onChange={next => {
        latest.current = next;
        saved = next;
        told.push("change");
        setSet(next);
      }}
      onSettle={() => told.push("settle")}
    />
  );
}

afterEach(() => {
  saved = SITE;
  told = [];
});

/** The names one group lists, in order, as the panel lists them. */
const namesIn = (heading: string): string[] =>
  [
    ...screen
      .getByRole("region", { name: heading })
      .querySelectorAll(".nx-vars__row .nx-vars__name"),
  ].map(name => name.textContent ?? "");

/** The identities a group of the written set lists, in order. */
const savedIn = (group: string): string[] =>
  variableGroups(saved)
    .find(candidate => candidate.group === group)
    ?.entries.map(entry => entry.row.identity) ?? [];

/** Opens a row's ⋯ menu from the keyboard, as Radix menus open in jsdom. */
async function openMenu(row: string): Promise<HTMLElement> {
  fireEvent.keyDown(
    screen.getByRole("button", { name: `More actions for ${row}` }),
    { key: "Enter" }
  );
  return screen.findByRole("menu");
}

const rowButton = (name: string): HTMLElement =>
  screen.getByRole("button", { name: new RegExp(`^${name},`) });

describe("moving a value by its ⋯ menu", () => {
  it("moves a radius down and a shadow up", async () => {
    render(<Host />);
    fireEvent.click(
      within(await openMenu("Small")).getByRole("menuitem", {
        name: "Move down",
      })
    );
    expect(namesIn("Radius")).toEqual(["Medium", "Small", "Large"]);
    expect(savedIn("radius")).toEqual([
      "radius.medium",
      "radius.small",
      "radius.large",
    ]);
    fireEvent.click(
      within(await openMenu("Deep")).getByRole("menuitem", { name: "Move up" })
    );
    expect(namesIn("Shadows")).toEqual(["Deep", "Soft"]);
    // The colours' order is kept as it was.
    expect(saved.order).toContain("color.brand");
  });

  it("moves a type size", async () => {
    render(<Host tab="type" />);
    fireEvent.click(
      within(await openMenu("Heading 1")).getByRole("menuitem", {
        name: "Move up",
      })
    );
    expect(savedIn("type")).toEqual(["font-size.h1", "font-size.body"]);
  });

  it("grays Move up at the top and Move down at the end, saying why", async () => {
    render(<Host />);
    const top = within(await openMenu("Small")).getByRole("menuitem", {
      name: /^Move up/,
    });
    expect(top.getAttribute("aria-disabled")).toBe("true");
    expect(top.textContent).toContain("Already at the top");
    cleanup();
    render(<Host />);
    const end = within(await openMenu("Large")).getByRole("menuitem", {
      name: /^Move down/,
    });
    expect(end.getAttribute("aria-disabled")).toBe("true");
    expect(end.textContent).toContain("Already at the bottom");
  });

  it("draws Move up and Move down with their icons, after a line", async () => {
    render(<Host />);
    const menu = await openMenu("Medium");
    const up = within(menu).getByRole("menuitem", { name: "Move up" });
    expect(up.querySelector("svg.nx-vars__menu-icon")).not.toBeNull();
    expect(up.previousElementSibling?.getAttribute("role")).toBe("separator");
  });

  it("keeps focus on the row it moved", async () => {
    render(<Host />);
    fireEvent.click(
      within(await openMenu("Small")).getByRole("menuitem", {
        name: "Move down",
      })
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(rowButton("Small"))
    );
  });
});

describe("moving a value from the keyboard", () => {
  it("moves with Alt+Down and Alt+Up on its row, and nowhere past an end", async () => {
    render(<Host />);
    fireEvent.keyDown(rowButton("Small"), { key: "ArrowDown", altKey: true });
    expect(namesIn("Radius")).toEqual(["Medium", "Small", "Large"]);
    await waitFor(() =>
      expect(document.activeElement).toBe(rowButton("Small"))
    );
    fireEvent.keyDown(rowButton("Small"), { key: "ArrowDown", altKey: true });
    expect(namesIn("Radius")).toEqual(["Medium", "Large", "Small"]);
    const before = saved;
    fireEvent.keyDown(rowButton("Small"), { key: "ArrowDown", altKey: true });
    expect(saved).toBe(before);
    fireEvent.keyDown(rowButton("Small"), { key: "ArrowUp", altKey: true });
    expect(namesIn("Radius")).toEqual(["Medium", "Small", "Large"]);
  });
});

/** For each change told, whether a settle came straight after it. */
const settledAfterEach = (events: readonly string[]): boolean[] =>
  events.flatMap((event, at) =>
    event === "change" ? [events[at + 1] === "settle"] : []
  );

describe("a long list, drawn a page at a time", () => {
  it("keeps a value moved past the page's end drawn and focused, so the next key moves it on", async () => {
    const many: SiteTokenSet = {
      tokens: Array.from({ length: 52 }, (_, at) =>
        dim(
          `radius.r${String(at + 1)}`,
          `${String(at + 1)}px`,
          `R${String(at + 1)}`
        )
      ),
    };
    function Long(): React.JSX.Element {
      const [set, setSet] = React.useState(many);
      const latest = React.useRef(set);
      return (
        <TokensPanel
          tokens={set}
          currentTokens={() => latest.current}
          groups={["radius"]}
          onChange={next => {
            latest.current = next;
            setSet(next);
          }}
        />
      );
    }
    render(<Long />);
    // The first page draws 50: R50 is its last row, R51 and R52 wait.
    expect(screen.queryByRole("button", { name: /^R51,/ })).toBeNull();
    fireEvent.keyDown(rowButton("R50"), { key: "ArrowDown", altKey: true });
    await waitFor(() => expect(document.activeElement).toBe(rowButton("R50")));
    fireEvent.keyDown(rowButton("R50"), { key: "ArrowDown", altKey: true });
    await waitFor(() => expect(document.activeElement).toBe(rowButton("R50")));
    const names = [
      ...document.querySelectorAll(
        '[data-group="radius"] .nx-vars__row .nx-vars__name'
      ),
    ].map(name => name.textContent);
    expect(names.indexOf("R50")).toBeGreaterThan(names.indexOf("R49"));
  });
});

describe("a long list after a move, then an add", () => {
  it("draws the new variable's row past the page, though a row moved on the first page is kept too", async () => {
    const many: SiteTokenSet = {
      tokens: Array.from({ length: 52 }, (_, at) =>
        dim(
          `radius.r${String(at + 1)}`,
          `${String(at + 1)}px`,
          `R${String(at + 1)}`
        )
      ),
    };
    function Long(): React.JSX.Element {
      const [set, setSet] = React.useState(many);
      const latest = React.useRef(set);
      return (
        <TokensPanel
          tokens={set}
          currentTokens={() => latest.current}
          groups={["radius"]}
          onChange={next => {
            latest.current = next;
            setSet(next);
          }}
        />
      );
    }
    render(<Long />);
    // A move on the first page, which stays there.
    fireEvent.keyDown(rowButton("R1"), { key: "ArrowDown", altKey: true });
    await waitFor(() => expect(document.activeElement).toBe(rowButton("R1")));
    fireEvent.click(screen.getByRole("button", { name: "Add radius" }));
    await screen.findByRole("dialog", { name: "Edit New radius" });
    expect(
      document.querySelector('[data-variable-key="radius.new-radius"]')
    ).not.toBeNull();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  });
});

describe("undoing moves", () => {
  it("ends the author's work after each move, so two quick moves are two steps to undo", () => {
    // As each move of a block in Layers and each move of a menu link is its
    // own step: the host stores a change at the author's pause, joining the
    // changes before it, unless told the work has ended.
    render(<Host />);
    fireEvent.keyDown(rowButton("Small"), { key: "ArrowDown", altKey: true });
    fireEvent.keyDown(rowButton("Small"), { key: "ArrowDown", altKey: true });
    expect(namesIn("Radius")).toEqual(["Medium", "Large", "Small"]);
    expect(settledAfterEach(told)).toEqual([true, true]);
  });

  it("ends the author's work after a move from the menu and after a drop", async () => {
    render(<Host />);
    fireEvent.click(
      within(await openMenu("Small")).getByRole("menuitem", {
        name: "Move down",
      })
    );
    expect(settledAfterEach(told)).toEqual([true]);
  });
});

describe("dragging a value", () => {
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
  const item = (name: string): HTMLElement => {
    const li = rowButton(name).closest("li");
    if (li === null) throw new Error(`no row for ${name}`);
    return li;
  };

  it("drops before the row it is dropped on", () => {
    render(<Host />);
    const drag = dataTransfer();
    fireEvent.dragStart(item("Large"), { dataTransfer: drag });
    fireEvent.dragOver(item("Small"), { dataTransfer: drag });
    fireEvent.drop(item("Small"), { dataTransfer: drag });
    expect(namesIn("Radius")).toEqual(["Large", "Small", "Medium"]);
  });

  it("drops at the end when dropped on its list's heading", () => {
    render(<Host />);
    const drag = dataTransfer();
    const heading = screen
      .getByRole("region", { name: "Radius" })
      .querySelector(".nx-vars__group-head");
    if (!(heading instanceof HTMLElement)) throw new Error("no heading");
    fireEvent.dragStart(item("Small"), { dataTransfer: drag });
    fireEvent.dragOver(heading, { dataTransfer: drag });
    fireEvent.drop(heading, { dataTransfer: drag });
    expect(namesIn("Radius")).toEqual(["Medium", "Large", "Small"]);
  });

  it("does nothing when dropped on another kind's row", () => {
    render(<Host />);
    const drag = dataTransfer();
    fireEvent.dragStart(item("Large"), { dataTransfer: drag });
    fireEvent.drop(item("Soft"), { dataTransfer: drag });
    expect(saved).toBe(SITE);
  });
});

describe("where the design is read-only", () => {
  it("offers no ⋯ menu, no key move and no drag", () => {
    render(<Host readOnly />);
    expect(
      screen.queryByRole("button", { name: /^More actions for Small/ })
    ).toBeNull();
    fireEvent.keyDown(rowButton("Small"), { key: "ArrowDown", altKey: true });
    expect(saved).toBe(SITE);
    expect(rowButton("Small").closest("li")?.getAttribute("draggable")).toBe(
      null
    );
  });
});
