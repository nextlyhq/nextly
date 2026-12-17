// @vitest-environment jsdom
/**
 * A menu with pictures opens in a popover. Its rows and the "+" tile read the
 * builder's tokens (`--nx-builder-border` and the component list's colours),
 * which resolve only under `.nx-builder-tokens`. In the editor the shell's
 * overlay host gives that scope; the same menu also opens in the content
 * editor's form, outside any, so the popover's root carries it itself.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { PictureMenuPopover } from "./header-footer-menu";

afterEach(cleanup);

function renderMenu(open: boolean) {
  const listRoot = createRef<HTMLDivElement>();
  render(
    <PictureMenuPopover
      open={open}
      onOpenChange={() => {}}
      listRoot={listRoot}
      trigger={{ id: "picker", disabled: false }}
      face={<span>Site default</span>}
    >
      <div ref={listRoot} data-testid="menu-list">
        A list
      </div>
    </PictureMenuPopover>
  );
}

describe("PictureMenuPopover", () => {
  it("draws its open list inside the builder's token scope", () => {
    renderMenu(true);
    const list = screen.getByTestId("menu-list");
    // The scope sits on the popover's own root, not on the trigger's
    // ancestors: the popover is portalled out of the editor.
    expect(list.closest(".nx-builder-tokens")).not.toBeNull();
    expect(
      screen.getByRole("combobox").closest(".nx-builder-tokens")
    ).toBeNull();
  });

  it("CONTROL: renders no list while closed", () => {
    renderMenu(false);
    expect(screen.queryByTestId("menu-list")).toBeNull();
  });
});
