// @vitest-environment jsdom
/**
 * A Menu with no links, on the canvas: "No links yet · Add link" over the
 * empty box the Menu draws there, where "Add link" asks for the Menu's
 * "Add link" in Content › Links. Not over a Menu with links, and not over
 * the one asking its first question.
 */
import type { BlockDocument } from "@nextlyhq/blocks-engine";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { EditorState } from "../store/editor-state";
import { ADD_LINK_ITEM } from "../inspector/content/menu-links-control";
import { CANVAS_ROOT_CLASS } from "../shell-state";

import { MENU_EMPTY_WORDS, MenuEmptyStates } from "./menu-empty-states";

afterEach(() => cleanup());

/** The page's own Menus, which the canvas draws plates over. */
const DOCUMENT: BlockDocument = {
  formatVersion: 1,
  kind: "page",
  nodes: ["empty", "hidden", "full"].map(id => ({
    id,
    type: "core/menu",
    version: 1,
    props: {},
  })),
};

function editor() {
  return {
    document: DOCUMENT,
    select: vi.fn(),
    askSetting: vi.fn(),
  } satisfies Pick<EditorState, "document" | "select" | "askSetting">;
}

/** The canvas: an empty Menu's box, and a Menu that has links. */
function Host({
  host,
  asking,
}: {
  host: ReturnType<typeof editor>;
  asking?: string;
}): React.JSX.Element {
  return (
    <div className={CANVAS_ROOT_CLASS}>
      <nav data-nx-node="empty" data-nx-menu-empty="none" />
      <nav data-nx-node="hidden" data-nx-menu-empty="hidden" />
      {/* A Menu a placed component draws, its node not the page's. */}
      <nav
        data-nx-node="drawn-by-component"
        data-nx-instance="placement"
        data-nx-menu-empty="none"
      />
      {/* A box for a node the page doesn't hold. */}
      <nav data-nx-node="elsewhere" data-nx-menu-empty="none" />
      <nav data-nx-node="full">
        <a href="/a">A</a>
      </nav>
      <MenuEmptyStates editor={host} asking={asking} />
    </div>
  );
}

/**
 * The plate's "Add link". Found by its words: the plate stays hidden until
 * the canvas lays it out, which jsdom never does.
 */
const addButton = (): HTMLElement => {
  const button = screen.getByText(MENU_EMPTY_WORDS.addLink).closest("button");
  if (button === null) throw new Error("no Add link button");
  return button;
};

const plates = () => [
  ...document.querySelectorAll<HTMLElement>("[data-menu-empty]"),
];

describe("an empty Menu on the canvas", () => {
  it("says No links yet, with Add link, over the empty Menu only", async () => {
    render(<Host host={editor()} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(plates().map(plate => plate.dataset.menuEmpty)).toEqual([
      "empty",
      "hidden",
    ]);
    expect(plates()[0]?.textContent).toContain(MENU_EMPTY_WORDS.empty);
    expect(addButton()).toBeTruthy();
  });

  it("Add link asks for the Menu's own Add link in Content › Links", async () => {
    const host = editor();
    render(<Host host={host} />);
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(addButton());
    expect(host.askSetting).toHaveBeenCalledWith("empty", {
      tab: "content",
      id: "links",
      item: ADD_LINK_ITEM,
    });
  });

  it("says a Menu whose links are all hidden on the site is not empty, and opens its Links", async () => {
    const host = editor();
    render(<Host host={host} />);
    await act(async () => {
      await Promise.resolve();
    });
    const plate = plates()[1];
    expect(plate?.textContent).toContain(MENU_EMPTY_WORDS.hidden);
    expect(plate?.textContent).not.toContain(MENU_EMPTY_WORDS.empty);
    const edit = plate?.querySelector("button");
    expect(edit?.textContent).toBe(MENU_EMPTY_WORDS.editLinks);
    if (edit !== null && edit !== undefined) fireEvent.click(edit);
    expect(host.askSetting).toHaveBeenCalledWith("hidden", {
      tab: "content",
      id: "links",
    });
  });

  it("leaves the Menu asking its first question to the question", async () => {
    render(<Host host={editor()} asking="empty" />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(plates().map(plate => plate.dataset.menuEmpty)).toEqual(["hidden"]);
  });
});
