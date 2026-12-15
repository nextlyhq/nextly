// @vitest-environment jsdom

/**
 * The Styles tab's Block styles section, driven as an author meets it: its
 * heading and line, one folding group per block type with its cards and
 * "+ New <block> style", "★ <default>" on a folded group, the "★ Default for Button" and
 * Hidden badges, each card's use line in its tooltip and atop its ⋯ menu,
 * the menu offering what the style may do, "Start from:" when making one,
 * and the keys that reach each action.
 *
 * @module block-looks-group.test
 */
import type { NamedClass } from "@nextlyhq/blocks-engine";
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
import { afterEach, describe, expect, it, vi } from "vitest";

import { blockLookGroups } from "./block-look-rows";
import { BlockLooksGroup } from "./block-looks-group";
import type { BlockStyleActions } from "../../styles/block-style-actions";
import type { SharedStyleReach } from "../../styles/shared-style-library";
import { labelNotInName } from "../../shared/label-in-name.fixture";

afterEach(cleanup);

/** Each style after the one made before it, as a library orders them. */
let order = 0;
const look = (
  type: string,
  name: string,
  extra: Partial<NamedClass> = {}
): NamedClass => ({
  id: `look:core/${type}:${name.toLowerCase()}`,
  slug: `${type}-${name.toLowerCase()}`,
  label: name,
  orderIndex: order++,
  blockType: `core/${type}`,
  styles: {},
  ...extra,
});

const PRIMARY = look("button", "Primary", { isDefault: true });
const TEXT = look("button", "Text");
const GHOST: NamedClass = { ...look("button", "Ghost"), id: "ghost-id" };
const SQUARE = look("image", "Square", { isDefault: true });
const CIRCLE = look("image", "Circle");
const PLAIN = look("section", "Plain", { isDefault: true });
const HERO = look("section", "Hero");

/** The code's styles: every one but Ghost, which the site made. */
const BUILT_IN = new Set(
  [PRIMARY, TEXT, SQUARE, CIRCLE, PLAIN, HERO].map(entry => entry.id)
);

const LIBRARY = [PRIMARY, TEXT, GHOST, SQUARE, CIRCLE, PLAIN, HERO];

function actionsOf(
  overrides: Partial<BlockStyleActions> = {}
): BlockStyleActions {
  return {
    create: vi.fn(async () => ({ ok: true as const, id: "new-id" })),
    duplicate: vi.fn(async () => ({ ok: true as const, id: "copy-id" })),
    rename: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
    setHidden: vi.fn(async () => undefined),
    setDefault: vi.fn(async () => undefined),
    ...overrides,
  };
}

function draw(
  library: readonly NamedClass[],
  props: Partial<React.ComponentProps<typeof BlockLooksGroup>> = {}
) {
  const onEdit = vi.fn();
  const view = render(
    <BlockLooksGroup
      groups={blockLookGroups(library, BUILT_IN)}
      library={library}
      tokens={undefined}
      mode="light"
      editing={null}
      onEdit={onEdit}
      reachOf={() => undefined}
      blocksOf={() => undefined}
      chip={() => null}
      {...props}
    />
  );
  return {
    onEdit,
    view,
    section: screen.getByRole("region", { name: "Block styles" }),
  };
}

/** A row by the start of its name. */
/**
 * A row's accessible name, as a screen reader hears it: read through the role
 * query, which computes the name the same way for every button it finds.
 */
function accessibleNameOf(element: HTMLElement): string | undefined {
  let heard: string | undefined;
  screen.queryAllByRole("button", {
    name: (name, each) => {
      if (each === element) heard = name;
      return false;
    },
  });
  return heard;
}

const rowOf = (section: HTMLElement, name: string) =>
  within(section).getByRole("button", { name: new RegExp(`^${name}\\b`) });

/** A worn style's reach on pages only, as the tab's usage read gives it. */
const onPages = (
  pages: number,
  blocks: number,
  complete = true
): SharedStyleReach => ({
  documents: pages,
  byKind: { pages, components: 0, patterns: 0, layouts: 0 },
  blocks,
  complete,
});

/** What the tab's usage read has: Ghost on 2 pages, Text on none, the rest unread. */
const reachOf = (row: { id: string }): SharedStyleReach | undefined =>
  row.id === GHOST.id
    ? onPages(2, 6)
    : row.id === TEXT.id
      ? onPages(0, 0)
      : undefined;

/** Open a row's ⋯ menu and answer its items' names. */
async function menuOf(section: HTMLElement, name: string): Promise<string[]> {
  const more = within(section).getByRole("button", {
    name: `More actions for ${name}`,
  });
  fireEvent.pointerDown(more, { button: 0, pointerType: "mouse" });
  const menu = await screen.findByRole("menu");
  return within(menu)
    .getAllByRole("menuitem")
    .map(item => item.textContent ?? "");
}

describe("the Block styles section", () => {
  it("is named Block styles and says what block styles are in one line, with what ★ means behind its ⓘ", async () => {
    const { section } = draw(LIBRARY);
    expect(
      within(section).getByRole("heading", { name: "Block styles" })
    ).toBeTruthy();
    const line = "Saved styles for each kind of block.";
    expect(within(section).getByText(line)).toBeTruthy();
    // The line describes the section to a screen reader too.
    const describedBy = section.getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(describedBy)?.textContent).toBe(line);
    // What ★ means is one click away, not on the panel.
    expect(screen.queryByText(/★ marks the default/)).toBeNull();
    fireEvent.click(
      within(section).getByRole("button", { name: "About Block styles" })
    );
    expect(await screen.findByText(/★ marks the default/)).toBeTruthy();
  });

  it("groups the styles by block type, each a card, each type ending with its New card", () => {
    const { section } = draw(LIBRARY, { actions: actionsOf() });
    const lists = ["Button", "Image", "Section"].map(title =>
      within(section).getByRole("list", { name: `${title} styles` })
    );
    expect(
      lists.map(list =>
        within(list)
          .getAllByRole("button", { pressed: false })
          .map(row => row.querySelector(".nx-block-styles__name")?.textContent)
      )
    ).toEqual([
      ["Primary", "Text", "Ghost"],
      ["Square", "Circle"],
      ["Plain", "Hero"],
    ]);
    // Each card draws the style on a sample of its block, in its preview.
    expect(
      lists.map(
        list =>
          list.querySelectorAll(
            ".nx-block-styles__preview .nx-look-tile__specimen"
          ).length
      )
    ).toEqual([3, 2, 2]);
    // Each type's last card makes a new style of it.
    expect(
      lists.map(list => {
        const cells = within(list).getAllByRole("listitem");
        return within(cells.at(-1) as HTMLElement).getByRole("button")
          .textContent;
      })
    ).toEqual(["New button style", "New image style", "New section style"]);
    // Each type's heading folds it, counting its styles.
    expect(
      within(section)
        .getAllByRole("button", { expanded: true })
        .map(toggle => toggle.getAttribute("aria-label"))
    ).toEqual(["Button, 3", "Image, 2", "Section, 2"]);
  });

  it("folds a type, kept by the host, and opens every type while a search is on", () => {
    const onFold = vi.fn();
    const { section, view } = draw(LIBRARY, {
      folds: { folded: new Set(["block-styles:core/image"]), onFold },
    });
    expect(
      within(section).queryByRole("list", { name: "Image styles" })
    ).toBeNull();
    // Folded, the type shows its default style; open, the cards say it.
    const summaryOf = (type: string) =>
      section.querySelector(
        `[data-group="block-styles:core/${type}"] .nx-vars__group-summary`
      )?.textContent;
    expect(summaryOf("image")).toBe("★ Square");
    expect(summaryOf("button")).toBeUndefined();
    fireEvent.click(within(section).getByRole("button", { name: "Image, 2" }));
    expect(onFold).toHaveBeenCalledWith("block-styles:core/image", false);
    fireEvent.click(within(section).getByRole("button", { name: "Button, 3" }));
    expect(onFold).toHaveBeenCalledWith("block-styles:core/button", true);
    view.rerender(
      <BlockLooksGroup
        groups={blockLookGroups(LIBRARY, BUILT_IN)}
        library={LIBRARY}
        tokens={undefined}
        mode="light"
        editing={null}
        folds={{ folded: new Set(["block-styles:core/image"]), onFold }}
        searching
        reachOf={() => undefined}
        blocksOf={() => undefined}
        chip={() => null}
      />
    );
    expect(
      within(screen.getByRole("region", { name: "Block styles" })).getByRole(
        "list",
        { name: "Image styles" }
      )
    ).toBeTruthy();
  });

  it("names the block's own style the default for its block until another style carries it", () => {
    const { section } = draw(LIBRARY);
    // Each type's default is named with its block, so none reads as the
    // default of every block.
    expect(
      [...section.querySelectorAll(".nx-block-styles__badge")].map(
        badge => badge.textContent
      )
    ).toEqual([
      "★ Default for Button",
      "★ Default for Image",
      "★ Default for Section",
    ]);
    expect(accessibleNameOf(rowOf(section, "Primary"))).toBe(
      "Primary, Default for Button, Every button starts from this style"
    );
    cleanup();
    const moved = draw(
      LIBRARY.map(entry =>
        entry === GHOST ? { ...GHOST, starred: true as const } : entry
      ),
      { folds: { folded: new Set(["block-styles:core/button"]), onFold() {} } }
    ).section;
    // Folded, the type names the style that now carries it.
    expect(
      moved.querySelector(
        '[data-group="block-styles:core/button"] .nx-vars__group-summary'
      )?.textContent
    ).toBe("★ Ghost");
    cleanup();
    const open = draw(
      LIBRARY.map(entry =>
        entry === GHOST ? { ...GHOST, starred: true as const } : entry
      )
    ).section;
    const button = within(open).getByRole("list", { name: "Button styles" });
    expect(accessibleNameOf(rowOf(button, "Ghost"))).toBe(
      "Ghost, Default for Button, Still checking"
    );
    expect(accessibleNameOf(rowOf(button, "Primary"))).toBe(
      "Primary, Every button starts from this style"
    );
    expect(within(button).getAllByText("★ Default for Button")).toHaveLength(1);
  });

  it("draws a card's name in full, never cut, beside nothing that hides it", () => {
    const long = {
      ...look("button", "QA Primary outline for the summer sale"),
      id: "long-id",
      slug: "button-qa-primary-outline",
    };
    const { section } = draw([...LIBRARY, long]);
    const card = rowOf(section, "QA Primary outline");
    expect(card.querySelector(".nx-block-styles__name")?.textContent).toBe(
      "QA Primary outline for the summer sale"
    );
    // No shortened copy of the name in a title: the name itself is whole.
    expect(card.querySelector("[title]")).toBeNull();
  });

  it("names each row by its own text, with no label laid over the specimen it draws", () => {
    const { section } = draw(LIBRARY);
    const rows = [
      ...section.querySelectorAll<HTMLElement>("[data-block-look]"),
    ];
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      // A label over the row would have to hold its drawn specimen and chips
      // too, so the row is named by text inside it, heard as it was before.
      expect(row.getAttribute("aria-label")).toBeNull();
      expect(labelNotInName(row)).toBeNull();
    }
    expect(accessibleNameOf(rowOf(section, "Primary"))).toBe(
      "Primary, Default for Button, Every button starts from this style"
    );
  });

  it("shows a hidden built-in style, saying Hidden", () => {
    const { section } = draw(
      LIBRARY.map(entry =>
        entry === TEXT ? { ...TEXT, hidden: true as const } : entry
      )
    );
    expect(accessibleNameOf(rowOf(section, "Text"))).toBe(
      "Text, hidden, built-in, Still checking"
    );
    expect(within(section).getByText("Hidden")).toBeTruthy();
  });

  it("uses no word for the code underneath", () => {
    const { section } = draw(LIBRARY, { actions: actionsOf() });
    expect(section.textContent).not.toMatch(/\bclass(es)?\b/i);
    expect(section.textContent).not.toMatch(/\.nx-/);
  });

  it("offers no action while the author may not change the site's design", () => {
    const { section, onEdit } = draw(LIBRARY, {
      actions: actionsOf(),
      readOnly: true,
    });
    expect(
      within(section).queryByRole("button", { name: /^New .* style$/ })
    ).toBeNull();
    expect(
      within(section).queryByRole("button", { name: /^More actions/ })
    ).toBeNull();
    // Shown all the same, and opened in the style editor to look at.
    fireEvent.click(rowOf(section, "Ghost"));
    expect(onEdit).toHaveBeenCalledWith({
      id: GHOST.id,
      blockType: "core/button",
    });
  });
});

describe("a block style's use line", () => {
  it("is the card's tooltip, on focus, with the style's whole name", async () => {
    const { section } = draw(LIBRARY, { reachOf });
    const cases: [string, string][] = [
      ["Ghost", "Used on 6 blocks on 2 pages"],
      ["Text", "Not used"],
      ["Circle", "Still checking"],
    ];
    for (const [name, line] of cases) {
      const card = rowOf(section, name);
      await act(async () => {
        card.focus();
      });
      const tip = await screen.findByRole("tooltip");
      expect(tip.textContent).toBe(`${name}${line}`);
      await act(async () => {
        card.blur();
      });
      await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
    }
    // Said to a screen reader in the card's name too.
    expect(accessibleNameOf(rowOf(section, "Ghost"))).toBe(
      "Ghost, Used on 6 blocks on 2 pages"
    );
  });

  it("opens the card's ⋯ menu, before every action", async () => {
    const { section } = draw(LIBRARY, { actions: actionsOf(), reachOf });
    const cases: [string, string][] = [
      ["Ghost", "Used on 6 blocks on 2 pages"],
      ["Text", "Not used"],
      ["Circle", "Still checking"],
      ["Primary", "Every button starts from this style"],
    ];
    for (const [name, line] of cases) {
      await menuOf(section, name);
      const menu = screen.getByRole("menu");
      expect(menu.firstElementChild?.textContent).toBe(line);
      // A line to read, not an action.
      expect(menu.firstElementChild?.getAttribute("role")).not.toBe("menuitem");
      fireEvent.keyDown(menu, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    }
  });
});

describe("a block style's ⋯ menu", () => {
  it("offers a style the site made Edit, ★, Rename, Duplicate and Remove, Hide grayed saying why", async () => {
    const { section } = draw(LIBRARY, { actions: actionsOf() });
    expect(await menuOf(section, "Ghost")).toEqual([
      "Edit",
      "Set as default",
      "Rename",
      "Duplicate",
      "Hide. Your own styles can be removed instead",
      "Remove",
    ]);
  });

  it("offers a built-in style Edit, ★, Duplicate and Hide, with Rename and Remove grayed and saying why", async () => {
    const { section } = draw(LIBRARY, { actions: actionsOf() });
    expect(await menuOf(section, "Text")).toEqual([
      "Edit",
      "Set as default",
      "Rename. Built-in styles keep their name",
      "Duplicate",
      "Hide",
      "Remove. Built-in styles can be hidden, not removed",
    ]);
    const menu = screen.getByRole("menu");
    for (const name of [/^Rename/, /^Remove/]) {
      const item = within(menu).getByRole("menuitem", { name });
      expect(item.getAttribute("aria-disabled")).toBe("true");
      // Grayed, not drawn as a danger it cannot be.
      expect(item.hasAttribute("data-danger")).toBe(false);
    }
  });

  it("offers the default, the block's own style, Edit alone, every other action grayed saying why", async () => {
    const { section } = draw(LIBRARY, { actions: actionsOf() });
    expect(await menuOf(section, "Primary")).toEqual([
      "Edit",
      "Set as default. Already the default",
      "Rename. The block's own style keeps its name",
      "Duplicate. Start a new style from it with + New button style",
      "Hide. The block's own style can't be hidden",
      "Remove. The block's own style can't be removed",
    ]);
    const menu = screen.getByRole("menu");
    const grayed = within(menu)
      .getAllByRole("menuitem")
      .filter(item => item.getAttribute("aria-disabled") === "true")
      .map(item => item.textContent?.split(".")[0]);
    expect(grayed).toEqual([
      "Set as default",
      "Rename",
      "Duplicate",
      "Hide",
      "Remove",
    ]);
  });

  it("is drawn as every Design menu is: its use line, an icon each, lines between kinds, Remove last in the danger color", async () => {
    const { section } = draw(LIBRARY, { actions: actionsOf(), reachOf });
    await menuOf(section, "Ghost");
    const menu = screen.getByRole("menu");
    const drawn = [...menu.children].map(child =>
      child.getAttribute("role") === "separator" ? "—" : child.textContent
    );
    expect(drawn).toEqual([
      "Used on 6 blocks on 2 pages",
      "—",
      "Edit",
      "Set as default",
      "—",
      "Rename",
      "Duplicate",
      "Hide. Your own styles can be removed instead",
      "—",
      "Remove",
    ]);
    const entries = within(menu).getAllByRole("menuitem");
    for (const entry of entries) {
      expect(entry.querySelector("svg.nx-vars__menu-icon")).not.toBeNull();
    }
    expect(entries.at(-1)?.hasAttribute("data-danger")).toBe(true);
  });

  it("grays Set as default on the style that is already the default, saying so", async () => {
    const starred = LIBRARY.map(entry =>
      entry === GHOST ? { ...GHOST, starred: true as const } : entry
    );
    const { section } = draw(starred, { actions: actionsOf() });
    await menuOf(section, "Ghost");
    const item = within(screen.getByRole("menu")).getByRole("menuitem", {
      name: /^Set as default/,
    });
    expect(item.textContent).toBe("Set as default. Already the default");
    expect(item.getAttribute("aria-disabled")).toBe("true");
  });

  it("moves ★, and gives it back to the block's own style", async () => {
    const actions = actionsOf();
    const starred = LIBRARY.map(entry =>
      entry === GHOST ? { ...GHOST, starred: true as const } : entry
    );
    const { section } = draw(starred, { actions });
    await menuOf(section, "Text");
    fireEvent.click(screen.getByRole("menuitem", { name: "Set as default" }));
    expect(actions.setDefault).toHaveBeenCalledWith("core/button", TEXT.id);
    await menuOf(section, "Primary");
    fireEvent.click(screen.getByRole("menuitem", { name: "Set as default" }));
    expect(actions.setDefault).toHaveBeenCalledWith("core/button", null);
  });

  it("hides a built-in style, and shows a hidden one again", async () => {
    const actions = actionsOf();
    const hidden = LIBRARY.map(entry =>
      entry === CIRCLE ? { ...CIRCLE, hidden: true as const } : entry
    );
    const { section } = draw(hidden, { actions });
    await menuOf(section, "Text");
    fireEvent.click(screen.getByRole("menuitem", { name: "Hide" }));
    expect(actions.setHidden).toHaveBeenCalledWith(TEXT.id, true);
    await menuOf(section, "Circle");
    fireEvent.click(screen.getByRole("menuitem", { name: "Show" }));
    expect(actions.setHidden).toHaveBeenCalledWith(CIRCLE.id, false);
  });

  it("duplicates a style and opens the copy in the style editor", async () => {
    const actions = actionsOf();
    const { section, onEdit } = draw(LIBRARY, { actions });
    await menuOf(section, "Text");
    fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));
    await waitFor(() =>
      expect(onEdit).toHaveBeenCalledWith({
        id: "copy-id",
        blockType: "core/button",
      })
    );
    expect(actions.duplicate).toHaveBeenCalledWith(TEXT.id);
  });

  it("says a removal's refusal under the row, naming where the style is used", async () => {
    const refusal =
      "Nothing was removed. Ghost is used on 2 documents: Home and About.";
    const actions = actionsOf({ remove: vi.fn(async () => refusal) });
    const { section } = draw(LIBRARY, {
      actions,
      // Nothing on the open page wears it, so the route is asked.
      blocksOf: () => ({ count: 0, complete: true }),
    });
    await menuOf(section, "Ghost");
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    expect((await within(section).findByRole("alert")).textContent).toBe(
      refusal
    );
    expect(actions.remove).toHaveBeenCalledWith(GHOST.id);
  });
});

describe("removing a block style the open page uses", () => {
  it("is refused before the route is asked, the page's unsaved blocks counted", async () => {
    const actions = actionsOf();
    const { section } = draw(LIBRARY, {
      actions,
      blocksOf: row =>
        row.id === GHOST.id ? { count: 2, complete: true } : undefined,
    });
    await menuOf(section, "Ghost");
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    expect((await within(section).findByRole("alert")).textContent).toBe(
      "Ghost is used on 2 blocks on this page. Take it off them first."
    );
    expect(actions.remove).not.toHaveBeenCalled();
  });

  it("is refused while the page couldn't be read in full", async () => {
    const actions = actionsOf();
    const { section } = draw(LIBRARY, {
      actions,
      blocksOf: () => ({ count: 0, complete: false }),
    });
    await menuOf(section, "Ghost");
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    expect((await within(section).findByRole("alert")).textContent).toBe(
      "Ghost can't be removed: this page has more blocks than could be read to check it isn't used."
    );
    expect(actions.remove).not.toHaveBeenCalled();
  });
});

/** Open a type's "New … style" editor, answering it and its parts. */
function openNew(section: HTMLElement, title: string) {
  fireEvent.click(
    within(section).getByRole("button", { name: `New ${title} style` })
  );
  const dialog = screen.getByRole("dialog", { name: `New ${title} style` });
  const starts = within(dialog).getByRole("group", { name: "Start from:" });
  return {
    dialog,
    name: within(dialog).getByRole("textbox", { name: "Name" }),
    starts,
    radios: () => within(starts).getAllByRole("radio") as HTMLInputElement[],
    choose: (start: string) =>
      fireEvent.click(
        within(starts).getByRole("radio", { name: new RegExp(`^${start}\\b`) })
      ),
    create: within(dialog).getByRole("button", { name: "Create style" }),
  };
}

/** Each start's name as drawn, and whether it is chosen. */
const startsOf = (radios: readonly HTMLInputElement[]) =>
  radios.map(radio => {
    const option = radio.closest("label");
    return [
      option?.querySelector(".nx-block-styles__start-name")?.firstChild
        ?.textContent,
      option?.querySelector(".nx-block-styles__start-kind")?.textContent,
      radio.checked,
    ];
  });

describe("making a block style", () => {
  it("asks for a name and what to start from: every style of the type, each drawn as itself, and Blank, the default chosen", () => {
    const { section } = draw(LIBRARY, { actions: actionsOf() });
    const editor = openNew(section, "button");
    expect(document.activeElement).toBe(editor.name);
    expect(editor.name.getAttribute("placeholder")).toBe("e.g. Ghost");
    expect(startsOf(editor.radios())).toEqual([
      ["Primary", "Built in", true],
      ["Text", "Built in", false],
      ["Ghost", "Your own", false],
      ["Blank", "No values of its own. The button’s base style shows.", false],
    ]);
    // Each start is drawn on its block; the default says so.
    expect(
      editor.starts.querySelectorAll(
        ".nx-block-styles__preview .nx-look-tile__specimen"
      ).length
    ).toBe(4);
    expect(
      within(editor.starts).getAllByText("★ Default for Button")
    ).toHaveLength(1);
    // Each start is named by its name alone; its badge and kind describe it.
    const primary = within(editor.starts).getByRole("radio", {
      name: "Primary",
    });
    expect(primary.getAttribute("aria-describedby")?.split(" ")).toHaveLength(
      2
    );
    expect(
      within(editor.starts).getByRole("radio", { name: "Blank" })
    ).toBeTruthy();
    // Nothing is made until it has a name.
    expect((editor.create as HTMLButtonElement).disabled).toBe(true);
  });

  it("chooses a type's ★ style first once one carries it", () => {
    const starred = LIBRARY.map(entry =>
      entry === GHOST ? { ...GHOST, starred: true as const } : entry
    );
    const { section } = draw(starred, { actions: actionsOf() });
    const editor = openNew(section, "button");
    expect(
      editor
        .radios()
        .find(radio => radio.checked)
        ?.closest("label")
        ?.querySelector(".nx-block-styles__start-name")?.firstChild?.textContent
    ).toBe("Ghost");
  });

  it("makes the style from the start chosen and opens it in the style editor", async () => {
    const actions = actionsOf();
    const { section, onEdit } = draw(LIBRARY, { actions });
    const cases = [
      ["Text", { from: "style", id: TEXT.id }],
      ["Blank", { from: "blank" }],
      ["Primary", { from: "own" }],
    ] as const;
    for (const [start, sent] of cases) {
      const editor = openNew(section, "button");
      fireEvent.change(editor.name, { target: { value: "Ghost two" } });
      editor.choose(start);
      fireEvent.click(editor.create);
      await waitFor(() =>
        expect(actions.create).toHaveBeenLastCalledWith(
          "core/button",
          "Ghost two",
          sent
        )
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }
    expect(onEdit).toHaveBeenCalledWith({
      id: "new-id",
      blockType: "core/button",
    });
    expect(actions.create).toHaveBeenCalledTimes(3);
  });

  it("refuses, as it is typed, a name the type already has", () => {
    const actions = actionsOf();
    const { section } = draw(LIBRARY, { actions });
    const editor = openNew(section, "button");
    fireEvent.change(editor.name, { target: { value: "text" } });
    expect(within(editor.dialog).getByRole("alert").textContent).toBe(
      "Button already has a style named “text”. Choose another name."
    );
    expect(editor.name.getAttribute("aria-invalid")).toBe("true");
    expect((editor.create as HTMLButtonElement).disabled).toBe(true);
    // Another type's name is free here.
    fireEvent.change(editor.name, { target: { value: "Circle" } });
    expect(within(editor.dialog).queryByRole("alert")).toBeNull();
    expect((editor.create as HTMLButtonElement).disabled).toBe(false);
  });

  it("keeps the editor open with the write's refusal", async () => {
    const reason = "This block style is no longer on the site.";
    const actions = actionsOf({
      create: vi.fn(async () => ({ ok: false as const, reason })),
    });
    const { section, onEdit } = draw(LIBRARY, { actions });
    const editor = openNew(section, "button");
    fireEvent.change(editor.name, { target: { value: "Ghost two" } });
    fireEvent.click(editor.create);
    expect((await within(editor.dialog).findByRole("alert")).textContent).toBe(
      reason
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(onEdit).not.toHaveBeenCalled();
    // The refusal was for that start: choosing another may be tried.
    editor.choose("Blank");
    expect(within(editor.dialog).queryByRole("alert")).toBeNull();
    expect((editor.create as HTMLButtonElement).disabled).toBe(false);
  });

  it("says a write that failed, keeping the editor open", async () => {
    const actions = actionsOf({
      create: vi.fn(async () => {
        throw new Error("network");
      }),
    });
    const { section } = draw(LIBRARY, { actions });
    const editor = openNew(section, "button");
    fireEvent.change(editor.name, { target: { value: "Ghost two" } });
    fireEvent.click(editor.create);
    expect((await within(editor.dialog).findByRole("alert")).textContent).toBe(
      "This block style could not be saved."
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("chooses the default again when the chosen start leaves the site while the editor is open", async () => {
    const actions = actionsOf();
    const { section, view, onEdit } = draw(LIBRARY, { actions });
    const editor = openNew(section, "button");
    editor.choose("Ghost");
    const without = LIBRARY.filter(entry => entry !== GHOST);
    view.rerender(
      <BlockLooksGroup
        groups={blockLookGroups(without, BUILT_IN)}
        library={without}
        tokens={undefined}
        mode="light"
        editing={null}
        onEdit={onEdit}
        actions={actions}
        reachOf={() => undefined}
        blocksOf={() => undefined}
        chip={() => null}
      />
    );
    expect(
      (
        within(editor.starts).getByRole("radio", {
          name: "Primary",
        }) as HTMLInputElement
      ).checked
    ).toBe(true);
    fireEvent.change(editor.name, { target: { value: "Ghost two" } });
    fireEvent.click(editor.create);
    await waitFor(() =>
      expect(actions.create).toHaveBeenCalledWith("core/button", "Ghost two", {
        from: "own",
      })
    );
  });

  it("closes on Escape, back on its New card, having made nothing", async () => {
    const actions = actionsOf();
    const { section } = draw(LIBRARY, { actions });
    const editor = openNew(section, "image");
    fireEvent.keyDown(editor.name, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const add = within(section).getByRole("button", {
      name: "New image style",
    });
    await waitFor(() => expect(document.activeElement).toBe(add));
    expect(actions.create).not.toHaveBeenCalled();
  });

  it("lists every style of the type while a search narrows the cards", () => {
    const groups = blockLookGroups(LIBRARY, BUILT_IN).map(group =>
      group.blockType === "core/button"
        ? { ...group, rows: group.rows.filter(row => row.id === GHOST.id) }
        : group
    );
    const { section } = draw(LIBRARY, {
      actions: actionsOf(),
      groups,
      searching: true,
    });
    const editor = openNew(section, "button");
    expect(startsOf(editor.radios())).toEqual([
      // The search left these out, so which are built in isn't said.
      ["Primary", undefined, true],
      ["Text", undefined, false],
      ["Ghost", "Your own", false],
      ["Blank", "No values of its own. The button’s base style shows.", false],
    ]);
  });
});

describe("the keys on a block style's row", () => {
  it("renames a style the site made with F2, keeping the row's place", async () => {
    const actions = actionsOf();
    const { section } = draw(LIBRARY, { actions });
    fireEvent.keyDown(rowOf(section, "Ghost"), { key: "F2" });
    const field = within(section).getByRole("textbox", {
      name: "Rename Ghost",
    });
    fireEvent.change(field, { target: { value: "Soft ghost" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() =>
      expect(actions.rename).toHaveBeenCalledWith(GHOST.id, "Soft ghost")
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(rowOf(section, "Ghost"))
    );
  });

  it("puts focus back on the card after a rename even when a frame comes before the card is drawn again", async () => {
    // A browser may run the next frame before React has drawn the card in
    // the field's place: modelled by a frame that runs at once.
    const frame = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation(callback => {
        callback(0);
        return 0;
      });
    try {
      const actions = actionsOf();
      const { section } = draw(LIBRARY, { actions });
      fireEvent.keyDown(rowOf(section, "Ghost"), { key: "F2" });
      const field = within(section).getByRole("textbox", {
        name: "Rename Ghost",
      });
      fireEvent.change(field, { target: { value: "Soft ghost" } });
      fireEvent.keyDown(field, { key: "Enter" });
      await waitFor(() =>
        expect(actions.rename).toHaveBeenCalledWith(GHOST.id, "Soft ghost")
      );
      await waitFor(() =>
        expect(document.activeElement).toBe(rowOf(section, "Ghost"))
      );

      // Put down with Escape: focus goes back to the card the same way.
      fireEvent.keyDown(rowOf(section, "Ghost"), { key: "F2" });
      fireEvent.keyDown(
        within(section).getByRole("textbox", { name: "Rename Ghost" }),
        { key: "Escape" }
      );
      await waitFor(() =>
        expect(document.activeElement).toBe(rowOf(section, "Ghost"))
      );
    } finally {
      frame.mockRestore();
    }
  });

  it("puts a rename down, sending nothing, once the section may no longer write", async () => {
    const actions = actionsOf();
    const props = {
      groups: blockLookGroups(LIBRARY, BUILT_IN),
      library: LIBRARY,
      tokens: undefined,
      mode: "light" as const,
      editing: null,
      actions,
      reachOf: () => undefined,
      blocksOf: () => undefined,
      chip: () => null,
    };
    const view = render(<BlockLooksGroup {...props} />);
    const section = screen.getByRole("region", { name: "Block styles" });
    fireEvent.keyDown(rowOf(section, "Ghost"), { key: "F2" });
    expect(
      within(section).getByRole("textbox", { name: "Rename Ghost" })
    ).toBeTruthy();
    view.rerender(<BlockLooksGroup {...props} readOnly />);
    expect(within(section).queryByRole("textbox")).toBeNull();
    expect(actions.rename).not.toHaveBeenCalled();
  });

  it("never renames a built-in style with F2", () => {
    const { section } = draw(LIBRARY, { actions: actionsOf() });
    fireEvent.keyDown(rowOf(section, "Text"), { key: "F2" });
    expect(within(section).queryByRole("textbox")).toBeNull();
  });

  it("closes a menu opened from the row back onto the row, on Escape", async () => {
    const { section } = draw(LIBRARY, { actions: actionsOf() });
    const row = rowOf(section, "Ghost");
    row.focus();
    fireEvent.keyDown(row, { key: "F10", shiftKey: true });
    const menu = await screen.findByRole("menu");
    fireEvent.keyDown(menu, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(row));
  });

  it("opens the ⋯ menu with Shift+F10 and with the menu key", async () => {
    const { section } = draw(LIBRARY, { actions: actionsOf() });
    fireEvent.keyDown(rowOf(section, "Ghost"), { key: "F10", shiftKey: true });
    expect(await screen.findByRole("menu")).toBeTruthy();
    cleanup();
    const again = draw(LIBRARY, { actions: actionsOf() }).section;
    fireEvent.keyDown(rowOf(again, "Hero"), { key: "ContextMenu" });
    expect(await screen.findByRole("menu")).toBeTruthy();
  });
});
