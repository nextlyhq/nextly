// @vitest-environment jsdom

/**
 * Several colours chosen on the Colours tab: the bar that takes the foot's
 * place at two chosen, "Move to group ▸" (one write, in the listed order,
 * with Undo), "New group…", "Remove…" through the host's clean-up (a used
 * colour and a built-in one stay, each named with why) and "Clear".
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

const toasts = vi.hoisted(() => ({
  success: vi.fn((..._args: unknown[]) => "notice"),
  error: vi.fn(),
  dismiss: vi.fn(),
}));

vi.mock("@nextlyhq/ui", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/ui")>()),
  toast: toasts,
}));

import { heightClass, variantOf } from "../../shared/button-pair.fixture";

import type { CleanUpColours } from "./colour-cleanup";
import { colourGroups } from "./colour-groups";
import { TokensPanel, type TokensPanelProps } from "./tokens-panel";

afterEach(() => {
  cleanup();
  toasts.success.mockClear();
  toasts.dismiss.mockClear();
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

const colour = (name: string, group: string, light = "#123456") => ({
  name,
  kind: "color" as const,
  group,
  values: { light },
});

const SITE: SiteTokenSet = {
  tokens: [
    colour("color.a1", "Alpha"),
    colour("color.a2", "Alpha"),
    colour("color.a3", "Alpha"),
    colour("color.b1", "Beta"),
    colour("color.b2", "Beta"),
    colour("color.c1", "Gamma"),
  ],
};

/** Every write the panel made, in turn. */
let writes: SiteTokenSet[] = [];

function Host({
  readOnly = false,
  supplied,
  onCleanUp,
  usedOnPage,
}: Pick<TokensPanelProps, "supplied" | "onCleanUp" | "usedOnPage"> & {
  readOnly?: boolean;
}): React.JSX.Element {
  const [set, setSet] = React.useState(SITE);
  const latest = React.useRef(set);
  return (
    <TokensPanel
      tokens={set}
      currentTokens={() => latest.current}
      readOnly={readOnly}
      groups={["colours"]}
      {...(supplied === undefined ? {} : { supplied })}
      {...(usedOnPage === undefined ? {} : { usedOnPage })}
      {...(onCleanUp === undefined
        ? {}
        : {
            // As the host does: the site's answer is shown before it returns.
            onCleanUp: async ids => {
              const result = await onCleanUp(ids);
              if (result.kind === "done") {
                const next = {
                  ...latest.current,
                  tokens: latest.current.tokens.filter(
                    token => !result.removed.includes(token.name)
                  ),
                };
                latest.current = next;
                setSet(next);
              }
              return result;
            },
          })}
      onChange={next => {
        latest.current = next;
        writes.push(next);
        setSet(next);
      }}
    />
  );
}

function row(identity: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(
    `[data-colour-identity="${identity}"]`
  );
  if (found === null) throw new Error(`no row for ${identity}`);
  return found;
}

/** The colours chosen now, by identity, as their rows say. */
function chosen(): string[] {
  return [
    ...document.querySelectorAll<HTMLElement>(".nx-vars__item[data-chosen]"),
  ].map(item => {
    const button = item.querySelector("[data-colour-identity]");
    return button?.getAttribute("data-colour-identity") ?? "";
  });
}

const bar = () => screen.queryByRole("region", { name: "Selected colors" });

/** The groups as `name: identities`, the shape the panel draws. */
const shape = (set: SiteTokenSet | undefined) =>
  colourGroups(set).map(
    group => `${group.name}: ${group.identities.join(" ")}`
  );

/** Opens a menu from the keyboard, as Radix menus open in jsdom. */
async function openMenu(trigger: HTMLElement): Promise<HTMLElement> {
  fireEvent.keyDown(trigger, { key: "Enter" });
  return screen.findByRole("menu");
}

describe("choosing several colours", () => {
  it("chooses a range with Shift-click from the colour clicked first, across groups", () => {
    writes = [];
    render(<Host />);
    fireEvent.click(row("color.a2"));
    fireEvent.click(row("color.b1"), { shiftKey: true });
    expect(chosen()).toEqual(["color.a2", "color.a3", "color.b1"]);
    // The editor the first click opened is still up in jsdom, which has no
    // press outside to close it, so the bar is read by its class here.
    expect(
      document.querySelector(".nx-colour-selection__count")?.textContent
    ).toBe("3 selected");
  });

  it("adds one with Cmd-click or Ctrl-click, and drops it when clicked again", () => {
    render(<Host />);
    fireEvent.click(row("color.a1"), { metaKey: true });
    fireEvent.click(row("color.c1"), { ctrlKey: true });
    expect(chosen()).toEqual(["color.a1", "color.c1"]);
    fireEvent.click(row("color.a1"), { metaKey: true });
    expect(chosen()).toEqual(["color.c1"]);
  });

  it("chooses without opening the colour's editor", () => {
    render(<Host />);
    fireEvent.click(row("color.a1"), { metaKey: true });
    fireEvent.click(row("color.b2"), { shiftKey: true });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("chooses four with Shift+Down three times, the focus going with it", () => {
    render(<Host />);
    const first = row("color.a1");
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown", shiftKey: true });
    fireEvent.keyDown(row("color.a2"), { key: "ArrowDown", shiftKey: true });
    fireEvent.keyDown(row("color.a3"), { key: "ArrowDown", shiftKey: true });
    expect(chosen()).toEqual(["color.a1", "color.a2", "color.a3", "color.b1"]);
    expect(document.activeElement).toBe(row("color.b1"));
    fireEvent.keyDown(row("color.b1"), { key: "ArrowUp", shiftKey: true });
    expect(chosen()).toEqual(["color.a1", "color.a2", "color.a3"]);
  });

  it("shows the bar at two chosen and not at one, in the foot's place", () => {
    render(<Host />);
    fireEvent.click(row("color.a1"), { metaKey: true });
    expect(bar()).toBeNull();
    expect(screen.getByRole("button", { name: "Add color" })).toBeTruthy();
    fireEvent.click(row("color.a2"), { metaKey: true });
    const shown = bar();
    expect(shown).not.toBeNull();
    const words = within(shown ?? document.body);
    expect(words.getByText("2 selected")).toBeTruthy();
    // Said to a screen reader from a live region drawn before the bar.
    expect(
      screen
        .getAllByRole("status")
        .some(each => each.textContent === "2 selected")
    ).toBe(true);
    expect(words.getByRole("button", { name: "Move to group ▸" })).toBeTruthy();
    expect(words.getByRole("button", { name: "Clear" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add color" })).toBeNull();
  });

  it("draws a tick in place of a chosen row's ⋯, and says it is selected", () => {
    render(<Host />);
    fireEvent.click(row("color.a1"), { metaKey: true });
    expect(
      screen.queryByRole("button", { name: /^More actions for A1/ })
    ).toBeNull();
    expect(row("color.a1").textContent).toContain(", selected");
  });

  it("lets the selection go with Escape on a row, or with Clear", async () => {
    render(<Host />);
    fireEvent.click(row("color.a1"), { metaKey: true });
    fireEvent.click(row("color.a2"), { metaKey: true });
    fireEvent.keyDown(row("color.a2"), { key: "Escape" });
    expect(chosen()).toEqual([]);
    expect(bar()).toBeNull();
    fireEvent.click(row("color.a1"), { metaKey: true });
    fireEvent.click(row("color.a2"), { metaKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(chosen()).toEqual([]);
    // The bar went with the selection: the focus is on a chosen row now.
    await waitFor(() => expect(document.activeElement).toBe(row("color.a1")));
  });

  it("lets a plain click open the colour as before, and end the selection", () => {
    render(<Host />);
    fireEvent.click(row("color.a1"), { metaKey: true });
    fireEvent.click(row("color.a2"), { metaKey: true });
    fireEvent.click(row("color.b1"));
    expect(chosen()).toEqual([]);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("chooses nothing where the panel is read-only", () => {
    render(<Host readOnly />);
    expect(document.querySelectorAll("[data-colour-identity]")).toHaveLength(0);
    const first = screen.getAllByRole("button", { name: /^A1/ })[0];
    if (first === undefined) throw new Error("no row");
    fireEvent.click(first, { metaKey: true });
    expect(bar()).toBeNull();
  });
});

describe("moving the chosen colours", () => {
  it("moves them to a group in their listed order in one write, then offers Undo", async () => {
    writes = [];
    render(<Host />);
    fireEvent.click(row("color.b2"), { metaKey: true });
    fireEvent.click(row("color.a1"), { metaKey: true });
    fireEvent.click(row("color.a3"), { metaKey: true });
    const menu = await openMenu(
      screen.getByRole("button", { name: "Move to group ▸" })
    );
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Gamma" }));
    expect(writes).toHaveLength(1);
    expect(shape(writes[0])).toEqual([
      "Alpha: color.a2",
      "Beta: color.b1",
      "Gamma: color.c1 color.a1 color.a3 color.b2",
    ]);
    expect(bar()).toBeNull();
    expect(toasts.success).toHaveBeenCalledTimes(1);
    const [words, options] = toasts.success.mock.calls[0] ?? [];
    expect(words).toBe("Moved 3 colors to Gamma.");
    const action = (
      options as { action: { label: string; onClick: () => void } }
    ).action;
    expect(action.label).toBe("Undo");
    action.onClick();
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(shape(writes[1])).toEqual(shape(SITE));
  });

  it("grays the group they are all in already, saying so", async () => {
    render(<Host />);
    fireEvent.click(row("color.a1"), { metaKey: true });
    fireEvent.click(row("color.a2"), { metaKey: true });
    const menu = await openMenu(
      screen.getByRole("button", { name: "Move to group ▸" })
    );
    const alpha = within(menu).getByRole("menuitem", { name: /^Alpha/ });
    expect(alpha.getAttribute("aria-disabled")).toBe("true");
    expect(alpha.textContent).toContain("They're all in Alpha already");
    expect(
      within(menu)
        .getByRole("menuitem", { name: "Beta" })
        .getAttribute("aria-disabled")
    ).toBeNull();
  });

  it("moves them into a new group named in the menu", async () => {
    writes = [];
    render(<Host />);
    fireEvent.click(row("color.a1"), { metaKey: true });
    fireEvent.click(row("color.b1"), { metaKey: true });
    const menu = await openMenu(
      screen.getByRole("button", { name: "Move to group ▸" })
    );
    fireEvent.click(within(menu).getByRole("menuitem", { name: "New group…" }));
    const field = await screen.findByRole("textbox", { name: "Group name" });
    const move = screen.getByRole("button", { name: "Move" });
    expect((move as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(field, { target: { value: "Delta" } });
    fireEvent.click(screen.getByRole("button", { name: "Move" }));
    expect(writes).toHaveLength(1);
    expect(shape(writes[0])).toContain("Delta: color.a1 color.b1");
  });
});

describe("naming a new group to move into", () => {
  it("refuses a name the site could not store, says why, and moves nothing", async () => {
    writes = [];
    render(<Host />);
    fireEvent.click(row("color.a1"), { metaKey: true });
    fireEvent.click(row("color.b1"), { metaKey: true });
    const menu = await openMenu(
      screen.getByRole("button", { name: "Move to group ▸" })
    );
    fireEvent.click(within(menu).getByRole("menuitem", { name: "New group…" }));
    const field = await screen.findByRole("textbox", { name: "Group name" });
    fireEvent.change(field, { target: { value: "Brand\tColors" } });
    expect(
      (screen.getByRole("button", { name: "Move" }) as HTMLButtonElement)
        .disabled
    ).toBe(true);
    expect(field.getAttribute("aria-invalid")).toBe("true");
    const said = document.getElementById(
      field.getAttribute("aria-describedby") ?? ""
    );
    expect(said?.textContent ?? "").not.toBe("");
    fireEvent.submit(field.closest("form") ?? field);
    expect(writes).toHaveLength(0);
  });
});

describe("removing the chosen colours", () => {
  it("names what stays before asking, sends only the rest, and says what the site kept", async () => {
    const onCleanUp = vi.fn<CleanUpColours>(async ids => ({
      kind: "done" as const,
      removed: ids.filter(id => id !== "color.a2"),
      kept: [
        {
          id: "color.a2",
          name: "A2",
          reason: "A2 is used on Home.",
        },
      ],
    }));
    const supplied: SiteTokenSet = { tokens: [colour("color.a1", "Alpha")] };
    render(<Host supplied={supplied} onCleanUp={onCleanUp} />);
    fireEvent.click(row("color.a1"), { metaKey: true });
    fireEvent.click(row("color.a2"), { metaKey: true });
    fireEvent.click(row("color.a3"), { metaKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Remove…" }));
    const confirm = await screen.findByRole("alertdialog", {
      name: "Remove 3 colors?",
    });
    expect(confirm.textContent).toContain("A1 is built in, so it stays.");
    fireEvent.click(
      within(confirm).getByRole("button", { name: "Remove 2 colors" })
    );
    await waitFor(() => expect(onCleanUp).toHaveBeenCalledTimes(1));
    expect(onCleanUp.mock.calls[0]?.[0]).toEqual(["color.a2", "color.a3"]);
    const settled = await screen.findByText("Removed 1 color.");
    expect(settled.closest("[role=alertdialog]")?.textContent).toContain(
      "A2 is used on Home."
    );
  });

  it("keeps the bar and the answer up when the removal leaves fewer than two chosen", async () => {
    const onCleanUp = vi.fn<CleanUpColours>(async ids => ({
      kind: "done" as const,
      removed: [...ids],
      kept: [],
    }));
    const supplied: SiteTokenSet = { tokens: [colour("color.a1", "Alpha")] };
    render(<Host supplied={supplied} onCleanUp={onCleanUp} />);
    fireEvent.click(row("color.a1"), { metaKey: true });
    fireEvent.click(row("color.a2"), { metaKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Remove…" }));
    const confirm = await screen.findByRole("alertdialog");
    fireEvent.click(
      within(confirm).getByRole("button", { name: "Remove 1 color" })
    );
    await screen.findByText("Removed 1 color.");
    expect(
      document.querySelector('[data-colour-identity="color.a2"]')
    ).toBeNull();
    expect(screen.getByRole("alertdialog").textContent).toContain(
      "A1 is built in, so it stays."
    );
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(bar()).toBeNull());
  });

  it("says the colors could not be removed when the clean-up fails, and lets it be closed", async () => {
    const onCleanUp = vi.fn<CleanUpColours>(async () => {
      throw new Error("offline");
    });
    render(<Host onCleanUp={onCleanUp} />);
    fireEvent.click(row("color.a1"), { metaKey: true });
    fireEvent.click(row("color.a2"), { metaKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Remove…" }));
    const confirm = await screen.findByRole("alertdialog");
    fireEvent.click(
      within(confirm).getByRole("button", { name: "Remove 2 colors" })
    );
    expect(
      await screen.findByText("The colors could not be removed. Try again.")
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(bar()).toBeNull());
  });

  it("never sends a colour the open page uses, unsaved edits included, and says why it stays", async () => {
    const onCleanUp = vi.fn<CleanUpColours>(async ids => ({
      kind: "done" as const,
      removed: [...ids],
      kept: [],
    }));
    render(<Host onCleanUp={onCleanUp} usedOnPage={new Set(["color.a2"])} />);
    fireEvent.click(row("color.a1"), { metaKey: true });
    fireEvent.click(row("color.a2"), { metaKey: true });
    fireEvent.click(row("color.a3"), { metaKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Remove…" }));
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm.textContent).toContain(
      "A2 is used on this page, so it stays."
    );
    fireEvent.click(
      within(confirm).getByRole("button", { name: "Remove 2 colors" })
    );
    await waitFor(() => expect(onCleanUp).toHaveBeenCalledTimes(1));
    expect(onCleanUp.mock.calls[0]?.[0]).toEqual(["color.a1", "color.a3"]);
    expect(await screen.findByText("Removed 2 colors.")).toBeTruthy();
  });

  it("reads Remove colors, disabled, when every chosen colour stays; Cancel matches it", async () => {
    const onCleanUp = vi.fn<CleanUpColours>();
    const supplied: SiteTokenSet = {
      tokens: [colour("color.a1", "Alpha"), colour("color.a2", "Alpha")],
    };
    render(<Host supplied={supplied} onCleanUp={onCleanUp} />);
    fireEvent.click(row("color.a1"), { metaKey: true });
    fireEvent.click(row("color.a2"), { metaKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Remove…" }));
    const confirm = await screen.findByRole("alertdialog");
    // Nothing to remove: the button says what it does, never "Remove 0".
    const go = within(confirm).getByRole("button", { name: "Remove colors" });
    expect((go as HTMLButtonElement).disabled).toBe(true);
    const cancel = within(confirm).getByRole("button", { name: "Cancel" });
    expect(variantOf(cancel)).toBe("outline");
    expect(heightClass(go)).not.toBe("");
    expect(heightClass(cancel)).toBe(heightClass(go));
    expect(onCleanUp).not.toHaveBeenCalled();
  });

  it("draws a new group's Cancel as the outline button at Move's height", async () => {
    render(<Host />);
    fireEvent.click(row("color.a1"), { metaKey: true });
    fireEvent.click(row("color.a2"), { metaKey: true });
    const menu = await openMenu(
      screen.getByRole("button", { name: "Move to group ▸" })
    );
    fireEvent.click(within(menu).getByRole("menuitem", { name: "New group…" }));
    await screen.findByRole("textbox", { name: "Group name" });
    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(variantOf(cancel)).toBe("outline");
    const move = screen.getByRole("button", { name: "Move" });
    expect(heightClass(move)).not.toBe("");
    expect(heightClass(cancel)).toBe(heightClass(move));
  });

  it("is not offered where the host cannot clean up", () => {
    render(<Host />);
    fireEvent.click(row("color.a1"), { metaKey: true });
    fireEvent.click(row("color.a2"), { metaKey: true });
    expect(screen.queryByRole("button", { name: "Remove…" })).toBeNull();
  });
});
