// @vitest-environment jsdom
/**
 * The focused select item's label colour.
 *
 * jsdom applies no stylesheet, so this pins the CLASSES the item carries, and
 * the light and dark axe scans in the e2e suite check what they draw. The
 * label is the foreground colour: the primary is a fill colour, and on a site
 * whose brand primary is a mid-tone it falls short of AA as small text on the
 * tint that marks the focus. The primary's tint stays as the highlight.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { Select, SelectContent, SelectItem, SelectTrigger } from "../select";

afterEach(cleanup);

describe("the focused select item's label", () => {
  it("is drawn in the foreground colour on the primary's tint", () => {
    // jsdom draws no layout: the list observes its size and scrolls its
    // highlighted item into view, and neither exists there.
    Element.prototype.scrollIntoView ??= () => {};
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    render(
      <Select open>
        <SelectTrigger aria-label="Status" />
        <SelectContent>
          <SelectItem value="open">Open</SelectItem>
        </SelectContent>
      </Select>
    );

    const classes = (
      screen.getByRole("option").getAttribute("class") ?? ""
    ).split(/\s+/);
    expect(classes).toContain("focus:bg-primary/5");
    expect(classes).toContain("focus:text-foreground");
    expect(classes).not.toContain("focus:text-primary");
  });
});
